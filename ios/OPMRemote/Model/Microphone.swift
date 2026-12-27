import AVFoundation
import Speech

/// The phone's microphone and its own recognition, for one dictation.
@MainActor
final class LiveSpeech: SpeechSource {
    private var task: Task<Void, Never>?
    private var out: AsyncThrowingStream<Heard, any Error>.Continuation?
    private let microphone = Microphone()

    func listen() -> AsyncThrowingStream<Heard, any Error> {
        let (stream, out) = AsyncThrowingStream<Heard, any Error>.makeStream()
        self.out = out
        task = Task {
            do {
                try await run(out)
                out.finish()
            } catch {
                await microphone.stop()
                out.finish(throwing: error)
            }
        }
        return stream
    }

    func finish() { Task { await microphone.stop() } }

    func cancel() {
        task?.cancel()
        Task { await microphone.stop() }
        out?.finish()
    }

    private func run(_ out: AsyncThrowingStream<Heard, any Error>.Continuation) async throws {
        // The phone's own first language: the app's is English whatever the phone speaks.
        let wanted = Locale(identifier: Locale.preferredLanguages.first ?? "en-US")
        let name = Self.name(wanted)
        // Whether it can work at all comes first: no question about the microphone, and no touch of it, for nothing.
        guard let recogniser = await Recogniser(for: wanted) else { throw DictationProblem.language(name) }
        guard await AVAudioApplication.requestRecordPermission() else { throw DictationProblem.refused }
        do {
            try await recogniser.getReady { out.yield(.preparing(name, $0)) }
        } catch {
            Log.info("the language's model didn't come")
            throw DictationProblem.download(name)
        }
        guard let format = await recogniser.format() else { throw DictationProblem.language(name) }
        try Task.checkCancellation()
        let sound = try await microphone.start(as: format) { out.yield(.level($0)) }
        out.yield(.listening)
        try await recogniser.read(sound) { out.yield(.words($0, isFinal: $1)) }
        if await microphone.wasTaken { throw DictationProblem.taken }
    }

    static func name(_ locale: Locale) -> String {
        guard let code = locale.language.languageCode?.identifier else { return locale.identifier }
        return Locale.current.localizedString(forLanguageCode: code) ?? code
    }
}

/// Off the main actor: opening it can wait on iOS's sound service.
private actor Microphone {
    private var engine: AVAudioEngine?
    private var sound: AsyncStream<AnalyzerInput>.Continuation?
    private var hear: (@Sendable (AVAudioPCMBuffer) -> Void)?
    private var watching: [any NSObjectProtocol] = []
    private var stopped = false
    /// A call or another app has it now.
    private(set) var wasTaken = false

    func start(as format: AVAudioFormat, level: @escaping @Sendable (Double) -> Void) async throws -> AsyncStream<AnalyzerInput> {
        do { try await AudioSession.shared.take() } catch { throw DictationProblem.microphone }
        guard !stopped else { // while it was opening
            await AudioSession.shared.giveBack()
            throw CancellationError()
        }
        let engine = AVAudioEngine()
        self.engine = engine
        let (stream, sound) = AsyncStream<AnalyzerInput>.makeStream()
        self.sound = sound
        let converter = SoundConverter(to: format)
        hear = { buffer in
            level(SoundConverter.level(buffer))
            if let converted = converter.convert(buffer) { sound.yield(AnalyzerInput(buffer: converted)) }
        }
        do { try listen(engine) } catch {
            stop()
            throw DictationProblem.microphone
        }
        watch(engine)
        return stream
    }

    func stop() {
        stopped = true
        watching.forEach(NotificationCenter.default.removeObserver)
        watching = []
        sound?.finish()
        sound = nil
        guard let engine else { return }
        self.engine = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        Task { await AudioSession.shared.giveBack() }
    }

    private func listen(_ engine: AVAudioEngine) throws {
        let format = engine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0, let hear else { throw DictationProblem.microphone }
        engine.inputNode.removeTap(onBus: 0)
        engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: nil) { buffer, _ in hear(buffer) }
        engine.prepare()
        try engine.start()
    }

    private func taken() {
        guard !stopped else { return }
        wasTaken = true
        stop()
    }

    /// A headset came or went, and iOS stopped the sound: go on with the microphone there is now.
    private func changed() {
        guard !stopped, let engine, !engine.isRunning else { return }
        do { try listen(engine) } catch { taken() }
    }

    private func watch(_ engine: AVAudioEngine) {
        let center = NotificationCenter.default
        watching = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] note in
                let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
                if type != .ended { Task { await self?.taken() } }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil) { [weak self] _ in
                Task { await self?.taken() }
            },
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
                Task { await self?.changed() }
            }
        ]
    }
}

/// Taking and giving back the phone's sound can wait on other apps, so it happens in order, for all dictations.
private actor AudioSession {
    static let shared = AudioSession()
    private var users = 0

    func take() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .default)
        try session.setActive(true)
        users += 1
    }

    func giveBack() {
        guard users > 0 else { return }
        users -= 1
        // So that music that was playing goes on.
        if users == 0 { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    }
}
