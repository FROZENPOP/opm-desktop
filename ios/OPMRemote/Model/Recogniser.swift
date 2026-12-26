import AVFoundation
import Speech

/// Apple's recognition on the phone itself. Its transcribers don't send audio to Apple's servers and have no mode that
/// does; the older SFSpeechRecognizer has one, so it isn't used.
struct Recogniser: Sendable {
    private enum Module { case transcriber(SpeechTranscriber), dictation(DictationTranscriber) }

    private let module: Module
    private let locale: Locale

    private var modules: [any SpeechModule] {
        switch module {
        case .transcriber(let m): [m]
        case .dictation(let m): [m]
        }
    }

    /// Nil when the phone can't do this language. The newer transcriber where the phone has it, else the one of the keyboard.
    init?(for wanted: Locale) async {
        if SpeechTranscriber.isAvailable, let l = await SpeechTranscriber.supportedLocale(equivalentTo: wanted) {
            let m = SpeechTranscriber(locale: l, preset: .progressiveTranscription)
            if await Self.works([m]) {
                (module, locale) = (.transcriber(m), l)
                return
            }
        }
        guard let l = await DictationTranscriber.supportedLocale(equivalentTo: wanted) else { return nil }
        let m = DictationTranscriber(locale: l, preset: .progressiveLongDictation)
        guard await Self.works([m]) else { return nil }
        (module, locale) = (.dictation(m), l)
    }

    /// The simulator says a language is installed and then takes no sound at all.
    private static func works(_ modules: [any SpeechModule]) async -> Bool {
        switch await AssetInventory.status(forModules: modules) {
        case .unsupported: false
        case .installed: await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: modules) != nil
        default: true // still to come
        }
    }

    /// Has iOS fetch the language's model if it isn't on the phone yet: once, for all apps.
    func getReady(_ progress: @escaping @Sendable (Double) -> Void) async throws {
        let reserved = await AssetInventory.reservedLocales
        if !reserved.contains(where: { $0.identifier == locale.identifier }) {
            // An app may hold a few languages; this one needs only the phone's.
            for old in reserved { await AssetInventory.release(reservedLocale: old) }
            try await AssetInventory.reserve(locale: locale)
        }
        guard let request = try await AssetInventory.assetInstallationRequest(supporting: modules) else { return }
        let watching = Task {
            while !Task.isCancelled {
                progress(request.progress.fractionCompleted)
                try await Task.sleep(for: .milliseconds(250))
            }
        }
        defer { watching.cancel() }
        try await request.downloadAndInstall()
    }

    /// The sound it wants. Nil when it can't listen after all.
    func format() async -> AVAudioFormat? {
        await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: modules)
    }

    /// Reads until the sound ends and its last words are in.
    func read(_ sound: AsyncStream<AnalyzerInput>, _ heard: @escaping @Sendable (String, _ isFinal: Bool) -> Void) async throws {
        let analyzer = SpeechAnalyzer(modules: modules, options: .init(priority: .userInitiated, modelRetention: .lingering))
        try await withTaskCancellationHandler {
            async let words: Void = results(heard)
            if let last = try await analyzer.analyzeSequence(sound) {
                try await analyzer.finalizeAndFinish(through: last)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            try await words
        } onCancel: {
            Task { await analyzer.cancelAndFinishNow() }
        }
    }

    private func results(_ heard: @Sendable (String, Bool) -> Void) async throws {
        switch module {
        case .transcriber(let m): for try await r in m.results { heard(String(r.text.characters), r.isFinal) }
        case .dictation(let m): for try await r in m.results { heard(String(r.text.characters), r.isFinal) }
        }
    }
}

/// Turns the microphone's sound into the recogniser's kind. Used from one thread at a time, the one the sound comes on.
final class SoundConverter: @unchecked Sendable {
    /// For the sound as it comes now; a headset's is another than the phone's own.
    private var converter: AVAudioConverter?
    private let to: AVAudioFormat

    init(to: AVAudioFormat) { self.to = to }

    func convert(_ sound: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if sound.format == to { return sound.copy() as? AVAudioPCMBuffer }
        if converter?.inputFormat != sound.format {
            converter = AVAudioConverter(from: sound.format, to: to)
            converter?.primeMethod = .none // no silence in front that would shift the words' times
        }
        guard let converter else { return nil }
        let frames = AVAudioFrameCount((Double(sound.frameLength) * to.sampleRate / sound.format.sampleRate).rounded(.up)) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: frames) else { return nil }
        nonisolated(unsafe) var next: AVAudioPCMBuffer? = sound
        var failure: NSError?
        let status = converter.convert(to: out, error: &failure) { _, state in
            defer { next = nil }
            state.pointee = next == nil ? .noDataNow : .haveData
            return next
        }
        return status == .error || out.frameLength == 0 ? nil : out
    }

    /// 0 for a quiet room, 1 for a loud voice.
    static func level(_ sound: AVAudioPCMBuffer) -> Double {
        guard let samples = sound.floatChannelData?[0], sound.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<Int(sound.frameLength) { sum += samples[i] * samples[i] }
        let db = 10 * log10(Double(sum / Float(sound.frameLength)) + 1e-10)
        return min(1, max(0, (db + 50) / 38))
    }
}
