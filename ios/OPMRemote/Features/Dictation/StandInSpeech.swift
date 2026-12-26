#if DEBUG
import Foundation

/// Speaks for the simulator, which has no recognition: `OPM_SPEECH` = works, slow (a language still to come), taken (a
/// call after four words), refused, language, offline.
@MainActor
final class StandInSpeech: SpeechSource {
    static let kind = ProcessInfo.processInfo.environment["OPM_SPEECH"]

    private let kind: String
    private var out: AsyncThrowingStream<Heard, any Error>.Continuation?
    private var task: Task<Void, Never>?
    private var ending = false

    init(_ kind: String) { self.kind = kind }

    func listen() -> AsyncThrowingStream<Heard, any Error> {
        let (stream, out) = AsyncThrowingStream<Heard, any Error>.makeStream()
        self.out = out
        task = Task {
            do {
                try await speak(out)
                out.finish()
            } catch { out.finish(throwing: error) }
        }
        return stream
    }

    func finish() { ending = true }

    func cancel() {
        task?.cancel()
        out?.finish()
    }

    private func speak(_ out: AsyncThrowingStream<Heard, any Error>.Continuation) async throws {
        switch kind {
        case "refused": throw DictationProblem.refused
        case "language": throw DictationProblem.language("Welsh")
        case "offline":
            out.yield(.preparing("English", 0))
            try await Task.sleep(for: .milliseconds(600))
            throw DictationProblem.download("English")
        case "slow":
            for i in 0..<30 {
                out.yield(.preparing("English", Double(i) / 30))
                try await Task.sleep(for: .milliseconds(100))
            }
        default: break
        }
        out.yield(.listening)
        let words = "The inline code in this screenshot is still too light, can you match it to the".split(separator: " ")
        for tick in 0... {
            out.yield(.level(0.5 + 0.45 * sin(Double(tick) * 1.9) * cos(Double(tick) * 0.7)))
            let said = min(tick / 2, words.count)
            if tick % 2 == 0, said > 0, tick / 2 <= words.count {
                if kind == "taken", said == 5 { throw DictationProblem.taken }
                out.yield(.words(words.prefix(said).joined(separator: " "), isFinal: false))
            }
            if ending {
                try await Task.sleep(for: .milliseconds(300))
                out.yield(.words((words.prefix(said) + ["page?"]).joined(separator: " "), isFinal: true))
                return
            }
            try await Task.sleep(for: .milliseconds(80))
        }
    }
}
#endif
