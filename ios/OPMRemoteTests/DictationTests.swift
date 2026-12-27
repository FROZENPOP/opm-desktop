import SwiftUI
import Testing
@testable import OPMRemote

/// A recogniser that says what a test tells it.
@MainActor
final class ScriptedSpeech: SpeechSource {
    private var out: AsyncThrowingStream<Heard, any Error>.Continuation?
    private(set) var finished = false
    private(set) var cancelled = false

    func listen() -> AsyncThrowingStream<Heard, any Error> {
        let (stream, out) = AsyncThrowingStream<Heard, any Error>.makeStream()
        self.out = out
        return stream
    }

    func finish() { finished = true }
    func cancel() {
        cancelled = true
        out?.finish()
    }

    func say(_ heard: Heard) { out?.yield(heard) }
    func guess(_ s: String) { say(.words(s, isFinal: false)) }
    func settle(_ s: String) { say(.words(s, isFinal: true)) }
    func end(_ problem: DictationProblem? = nil) { out?.finish(throwing: problem) }
}

@MainActor @Suite struct DictationTests {
    private final class Box { var text = "" }

    private struct Setup {
        let model: AppModel
        let speech: ScriptedSpeech
        let box: Box
    }

    private static func dictating(_ before: String = "", listening: Bool = true) async throws -> Setup {
        let speech = ScriptedSpeech(), box = Box()
        box.text = before
        var settings = AppModel.Settings()
        settings.speech = { speech }
        let m = AppModel(tokens: MemoryTokens(), defaults: UserDefaults(suiteName: "opm-test-\(UUID().uuidString)")!, settings: settings)
        m.dictate(into: "s", Binding { box.text } set: { box.text = $0 })
        await Self.settle()
        if listening {
            speech.say(.listening)
            await Self.settle()
            #expect(m.dictation?.phase == .listening)
        }
        return Setup(model: m, speech: speech, box: box)
    }

    private static func settle() async { try? await Task.sleep(for: .milliseconds(60)) }

    @Test func wordsComeAsTheyAreSpokenAndGuessesAreReplaced() async throws {
        let s = try await Self.dictating("See this:")
        for (guess, box) in [("The", "See this: The"), ("The in line", "See this: The in line"), ("The inline code", "See this: The inline code")] {
            s.speech.guess(guess)
            await Self.settle()
            #expect(s.box.text == box)
        }
        s.speech.settle("The inline code.")
        s.speech.guess(" It’s")
        await Self.settle()
        #expect(s.box.text == "See this: The inline code. It’s")
        s.speech.settle(" It’s too light.")
        await Self.settle()
        #expect(s.box.text == "See this: The inline code. It’s too light.")
    }

    @Test func doneWaitsForTheLastWords() async throws {
        let s = try await Self.dictating()
        s.speech.guess("Match it to the")
        await Self.settle()
        s.model.dictation?.done()
        #expect(s.speech.finished && !s.speech.cancelled && s.model.dictation?.phase == .finishing)
        s.speech.settle("Match it to the page.")
        s.speech.end()
        await Self.settle()
        #expect(s.box.text == "Match it to the page." && s.model.dictation == nil && s.model.dictationProblem == nil)
    }

    /// Cancel, the background, a page that is left: at once, with the words so far, and nothing later changes them.
    @Test(arguments: ["cancel", "background", "another"]) func everyWayOutKeepsTheWords(_ way: String) async throws {
        let s = try await Self.dictating("Before.")
        s.speech.settle("One two")
        s.speech.guess("three")
        await Self.settle()
        switch way {
        case "cancel": s.model.dictation?.stop()
        case "background": s.model.suspend()
        default: s.model.dictate(into: "other", .constant(""))
        }
        #expect(s.speech.cancelled)
        s.speech.guess("three four")
        await Self.settle()
        #expect(s.box.text == "Before. One two three")
        #expect(s.model.dictation?.box == (way == "another" ? "other" : nil))
        #expect(!UIApplication.shared.isIdleTimerDisabled)
    }

    @Test func aCallKeepsTheWordsAndSaysWhy() async throws {
        let s = try await Self.dictating()
        s.speech.guess("The inline")
        s.speech.end(.taken)
        await Self.settle()
        #expect(s.box.text == "The inline" && s.model.dictation == nil)
        #expect(s.model.dictationProblem == .init(box: "s", problem: .taken))
        #expect(DictationProblem.taken.said.contains("Your words are still here"))
    }

    @Test(arguments: [DictationProblem.refused, .language("Welsh"), .download("English"), .microphone])
    func whatCantStartSaysWhy(_ problem: DictationProblem) async throws {
        let s = try await Self.dictating("Kept", listening: false)
        s.speech.end(problem)
        await Self.settle()
        #expect(s.model.dictationProblem?.problem == problem && !problem.said.isEmpty && s.box.text == "Kept" && s.model.dictation == nil)
    }

    /// While the language is on its way there is nothing to finish: Done and Cancel both just end it.
    @Test func gettingReadyCanBeStopped() async throws {
        let s = try await Self.dictating("Kept", listening: false)
        s.speech.say(.preparing("English", 0.4))
        await Self.settle()
        #expect(s.model.dictation?.phase == .preparing("English", 0.4))
        s.model.dictation?.done()
        await Self.settle()
        #expect(s.speech.cancelled && s.model.dictation == nil && s.box.text == "Kept")
    }

    /// A stop gives waiting messages back into the box while someone speaks: both stay, once.
    @Test func whatElseComesIntoTheBoxStays() async throws {
        let s = try await Self.dictating()
        s.speech.settle("One")
        s.speech.guess("two")
        await Self.settle()
        s.box.text = "Queued\n\n" + s.box.text
        s.speech.guess("two three")
        await Self.settle()
        #expect(s.box.text == "Queued\n\nOne two three")
        s.box.text += "\n\nMore"
        s.speech.guess("two three four")
        await Self.settle()
        #expect(s.box.text == "Queued\n\nOne two three\n\nMore two three four")
    }

    @Test func wordsAreJoinedAsTheirLanguageDoes() {
        #expect(Dictation.joined("", "a") == "a" && Dictation.joined("a", "") == "a")
        #expect(Dictation.joined("One.", "Two") == "One. Two" && Dictation.joined("One ", " two") == "One two" && Dictation.joined("One\n", "two") == "One\ntwo")
        #expect(Dictation.joined("One", ", two") == "One, two" && Dictation.joined("Say", "“yes”") == "Say “yes”")
        #expect(Dictation.joined("今日は", "晴れ") == "今日は晴れ" && Dictation.joined("今日は。", "晴れ") == "今日は。晴れ" && Dictation.joined("สวัสดี", "ครับ") == "สวัสดีครับ")
        #expect(Dictation.joined("안녕", "하세요") == "안녕 하세요")
    }

    @Test func barsShowTheLatestSound() async throws {
        let s = try await Self.dictating()
        for i in 0..<30 { s.speech.say(.level(Double(i) / 30)) }
        await Self.settle()
        #expect(s.model.dictation?.levels.count == Dictation.bars && s.model.dictation?.levels.last == 29.0 / 30)
        #expect(UIApplication.shared.isIdleTimerDisabled, "the phone doesn’t lock on someone who speaks")
        s.model.dictation?.stop()
        #expect(!UIApplication.shared.isIdleTimerDisabled)
    }
}

extension AppModelTests {
    /// While someone speaks nothing goes out, and no word lands in the box of another computer's session.
    @Test func speakingSendsNothingAndStaysWithItsComputer() async throws {
        let speech = ScriptedSpeech()
        let m = try await Self.paired(speech: { speech }).model
        m.open("s-3")
        try await Self.eventually(5, "open") { m.conversation?.live == true }
        m.dictate(into: "s-3", Binding { m.drafts["s-3"] ?? "" } set: { m.drafts["s-3"] = $0 })
        try await Task.sleep(for: .milliseconds(60))
        speech.say(.listening)
        speech.guess("Only a guess")
        try await Self.eventually(3, "words") { m.drafts["s-3"] == "Only a guess" }
        await m.send()
        #expect(try await Self.sent("send").isEmpty && m.drafts["s-3"] == "Only a guess")
        m.startDemo()
        #expect(speech.cancelled && m.dictation?.ended != false)
        speech.guess("Only a guess and more")
        try await Task.sleep(for: .milliseconds(60))
        #expect(m.drafts["s-3"] ?? "Only a guess" == "Only a guess")
    }
}
