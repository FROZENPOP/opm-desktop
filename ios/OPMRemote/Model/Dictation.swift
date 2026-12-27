import SwiftUI

/// What comes from the microphone and the recogniser, in order.
enum Heard: Sendable, Equatable {
    /// The language's model is on its way onto the phone: its name, and how much of it is here.
    case preparing(String, Double?)
    case listening
    /// How loud it is, 0 to 1.
    case level(Double)
    /// What the last few words sound like so far, replacing the last such guess, or for good.
    case words(String, isFinal: Bool)
}

enum DictationProblem: Error, Equatable {
    case refused
    /// The phone can't recognise this language by itself. Nothing is sent anywhere instead.
    case language(String)
    case download(String)
    /// A call or another app took the microphone.
    case taken
    case microphone

    var said: String {
        switch self {
        case .refused: String(localized: "OPM Remote can’t use the microphone. You can turn it on in the Settings app.")
        case .language(let name): String(localized: "This iPhone can’t turn \(name) into text by itself, so you can’t dictate here. Nothing was sent.")
        case .download(let name): String(localized: "Couldn’t get \(name) ready. The first time, your iPhone has to download it, which needs the internet.")
        case .taken: String(localized: "Listening stopped because something else needed the microphone. Your words are still here.")
        case .microphone: String(localized: "The microphone isn’t available right now. A call or another app may be using it.")
        }
    }
}

/// Listens and gives words. One for each time.
@MainActor
protocol SpeechSource: AnyObject {
    func listen() -> AsyncThrowingStream<Heard, any Error>
    /// No more sound: the stream ends once the last words are in.
    func finish()
    /// Lets go of the microphone at once and ends the stream.
    func cancel()
}

/// Speaking into a message box: the words go behind what is there already, as they come. It never sends anything.
@MainActor @Observable
final class Dictation: Identifiable {
    enum Phase: Equatable { case starting, preparing(String, Double?), listening, finishing }

    static let bars = 25
    /// How long the last words may take after Done.
    static let patience = Duration.seconds(4)

    let box: String
    private(set) var phase = Phase.starting
    /// The latest last.
    private(set) var levels = [Double](repeating: 0, count: bars)
    private(set) var began: Date?
    /// Why it ended, when nobody asked it to.
    private(set) var problem: DictationProblem?
    private(set) var ended = false

    @ObservationIgnored private let source: any SpeechSource
    @ObservationIgnored private let text: Binding<String>
    /// What this added to the box, and the part of it that is final.
    @ObservationIgnored private var spoken = ""
    @ObservationIgnored private var settled = ""
    @ObservationIgnored private var lastWords = Date.distantPast

    init(box: String, text: Binding<String>, source: any SpeechSource) {
        self.box = box
        self.text = text
        self.source = source
    }

    func run() async {
        do {
            for try await heard in source.listen() {
                if ended { break }
                take(heard)
            }
        } catch {
            if !ended { problem = error as? DictationProblem ?? .microphone }
        }
        end()
    }

    /// No more to say: the last words still come in.
    func done() {
        guard !ended, phase != .finishing else { return }
        guard phase == .listening else { return stop() }
        phase = .finishing
        source.finish()
        Task {
            try? await Task.sleep(for: Self.patience)
            stop()
        }
    }

    /// At once, with the words as they are.
    func stop() {
        guard !ended else { return }
        end()
        source.cancel()
    }

    private func end() {
        ended = true
        UIApplication.shared.isIdleTimerDisabled = false
    }

    private func take(_ heard: Heard) {
        switch heard {
        case .preparing(let language, let part):
            phase = .preparing(language, part)
        case .listening:
            phase = .listening
            began = .now
            lastWords = .now
        case .level(let level):
            levels = levels.dropFirst() + [level]
            // The phone doesn't lock on someone who speaks; it does on one who left.
            let awake = Date.now.timeIntervalSince(lastWords) < 30
            if UIApplication.shared.isIdleTimerDisabled != awake { UIApplication.shared.isIdleTimerDisabled = awake }
        case .words(let words, let isFinal):
            lastWords = .now
            write(words, isFinal: isFinal)
        }
    }

    private func write(_ words: String, isFinal: Bool) {
        var box = text.wrappedValue
        if box.hasSuffix(spoken) {
            box = String(box.dropLast(spoken.count))
        } else {
            // Something else changed the end of the box: what is there stays, and the next words follow it.
            settled = ""
        }
        let now = Self.joined(settled, words)
        let whole = Self.joined(box, now)
        spoken = String(whole.dropFirst(box.count))
        text.wrappedValue = whole
        if isFinal { settled = now }
    }

    /// With a space between, where the language has them.
    static func joined(_ a: String, _ b: String) -> String {
        guard let last = a.last, let first = b.first else { return a + b }
        if last.isWhitespace || first.isWhitespace { return last.isWhitespace && first.isWhitespace ? a + b.drop(while: \.isWhitespace) : a + b }
        if !first.isLetter && !first.isNumber && !"\"“‘(¿¡#@$€£".contains(first) { return a + b }
        return isDense(last) || isDense(first) ? a + b : a + " " + b
    }

    /// Chinese, Japanese and Thai have no spaces between words.
    private static func isDense(_ c: Character) -> Bool {
        guard let v = c.unicodeScalars.first?.value else { return false }
        return (0x0E00...0x0EFF).contains(v) || (0x3000...0x30FF).contains(v) || (0x3400...0x9FFF).contains(v) || (0xFF00...0xFFEF).contains(v)
    }
}

extension AppModel {
    /// Starts listening for a box; what comes goes into its text and nowhere else.
    func dictate(into box: String, _ text: Binding<String>) {
        dictation?.stop()
        dictationProblem = nil
        let new = Dictation(box: box, text: text, source: settings.speech())
        dictation = new
        Task {
            await new.run()
            guard dictation === new else { return }
            dictation = nil
            if let problem = new.problem {
                dictationProblem = BoxProblem(box: box, problem: problem)
                if problem != .refused { AccessibilityNotification.Announcement(problem.said).post() }
            }
        }
    }

    struct BoxProblem: Equatable {
        let box: String
        let problem: DictationProblem
    }
}
