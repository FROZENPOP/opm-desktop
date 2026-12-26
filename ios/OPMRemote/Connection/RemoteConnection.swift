import Foundation

/// What a request can end in besides its reply.
enum RemoteError: Error, Equatable, Sendable {
    /// The computer's `error` reply: `message` is a sentence to show as it is.
    case server(code: RemoteErrorCode, message: String)
    /// The connection ended before the reply.
    case disconnected
    case timeout
    /// The reply didn't have the shape this version expects.
    case badReply

    var message: String {
        switch self {
        case .server(_, let message): message
        case .disconnected: String(localized: "The connection to your computer was lost.")
        case .timeout: String(localized: "Your computer didn’t answer in time.")
        case .badReply: String(localized: "Your computer sent something this app doesn’t understand. Update OPM Remote.")
        }
    }
}

/// One live WebSocket to the computer: numbers requests, matches replies, and hands pushes to `onPush`.
@MainActor
final class RemoteConnection {
    private let transport: RemoteTransport
    private var pending: [String: CheckedContinuation<Data, Error>] = [:]
    private var counter = 0
    private var reader: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    private(set) var isClosed = false
    /// Requests with photos on their way. A ping waits behind them, so on a slow line it says nothing about the network.
    private var uploads = 0
    /// When anything last came from the computer.
    private(set) var lastHeard: Date?

    /// Pushes, in the order they came.
    var onPush: (Incoming) -> Void = { _ in }
    /// Called once, when the connection ends for any reason other than `close()`.
    var onEnd: (TransportError) -> Void = { _ in }

    init(transport: RemoteTransport) {
        self.transport = transport
    }

    func open() async throws {
        try await transport.open()
        reader = Task { [weak self] in await self?.readLoop() }
    }

    /// Pings now and then, so a network that went away without a word counts as lost.
    func startHeartbeat(every interval: Duration = .seconds(15), timeout: Duration = .seconds(10)) {
        heartbeat?.cancel()
        heartbeat = Task { [weak self, transport] in
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                if Task.isCancelled { return }
                guard self?.uploads == 0 else { continue }
                do {
                    try await transport.ping(timeout: timeout)
                    self?.lastHeard = Date()
                } catch {
                    self?.end(.closed(code: nil))
                    return
                }
            }
        }
    }

    func request<R: RemoteRequest>(_ body: R, timeout: Duration = .seconds(30)) async throws -> R.Reply {
        guard !isClosed else { throw RemoteError.disconnected }
        counter += 1
        let id = "p\(counter)"
        let envelope = Envelope(id: id, body: body)
        if body.isLarge { uploads += 1 }
        defer { if body.isLarge { uploads -= 1 } }
        let text = body.isLarge ? try await Self.json(envelope) : try envelope.json()
        guard !isClosed else { throw RemoteError.disconnected }
        let frame: Data = try await withCheckedThrowingContinuation { cont in
            pending[id] = cont
            Task { [weak self, transport] in
                do {
                    try await transport.send(text)
                } catch {
                    self?.fail(id, RemoteError.disconnected)
                }
            }
            Task { [weak self] in
                try? await Task.sleep(for: timeout)
                self?.fail(id, RemoteError.timeout)
            }
        }
        do {
            return try JSONDecoder().decode(OkReply<R.Reply>.self, from: frame).data
        } catch {
            throw RemoteError.badReply
        }
    }

    @concurrent
    private static func json<R: RemoteRequest>(_ envelope: Envelope<R>) async throws -> String { try envelope.json() }

    /// Ends the connection on purpose; `onEnd` isn't called.
    func close(code: Int = 1000) {
        guard !isClosed else { return }
        isClosed = true
        reader?.cancel()
        heartbeat?.cancel()
        transport.close(code: code)
        failAll()
    }

    private func readLoop() async {
        while !Task.isCancelled {
            do {
                let text = try await transport.receive()
                guard !isClosed else { return }
                lastHeard = Date()
                handle(Data(text.utf8))
            } catch let error as TransportError {
                end(error)
                return
            } catch {
                end(.closed(code: nil))
                return
            }
        }
    }

    private func handle(_ frame: Data) {
        guard let message = Incoming.decode(frame) else { return }
        switch message {
        case .ok(let id, _):
            pending.removeValue(forKey: id)?.resume(returning: frame)
        case let .error(id, code, text):
            pending.removeValue(forKey: id)?.resume(throwing: RemoteError.server(code: code, message: text))
        case .unknown:
            break
        default:
            onPush(message)
        }
    }

    private func fail(_ id: String, _ error: RemoteError) {
        pending.removeValue(forKey: id)?.resume(throwing: error)
    }

    private func failAll() {
        let waiting = pending
        pending = [:]
        for cont in waiting.values { cont.resume(throwing: RemoteError.disconnected) }
    }

    private func end(_ error: TransportError) {
        guard !isClosed else { return }
        isClosed = true
        reader?.cancel()
        heartbeat?.cancel()
        transport.close(code: 1000)
        failAll()
        onEnd(error)
    }
}
