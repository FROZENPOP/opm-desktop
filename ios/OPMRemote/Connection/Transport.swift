import Foundation
import Network
import Synchronization

/// How a connection ended or failed to start.
enum TransportError: Error, Equatable, Sendable {
    /// Never connected: nothing answered at that address, or the network refused.
    case unreachable(String)
    /// Closed by the computer with a WebSocket close code, or dropped without one (nil).
    case closed(code: Int?)
    /// Tailscale is off on this phone, or the connection didn't go through it: nothing of ours was sent.
    case tailscaleOff
    /// The computer's address isn't one of Tailscale's: it is never contacted.
    case notTailscale
}

/// A WebSocket carrying JSON text frames. One reader calls `receive` at a time.
protocol RemoteTransport: AnyObject, Sendable {
    func open() async throws
    func send(_ text: String) async throws
    /// The next text frame. Throws `TransportError.closed` when the connection ends.
    func receive() async throws -> String
    /// Answers within `timeout`, or the connection counts as lost.
    func ping(timeout: Duration) async throws
    func close(code: Int)
}

protocol TransportFactory: Sendable {
    /// Throws `TransportError.notTailscale` for an address the app doesn't talk to.
    func make(host: String, port: Int) throws -> RemoteTransport
}

// MARK: - Network.framework

struct NetworkTransportFactory: TransportFactory {
    /// Tests stand in for the phone's interfaces here.
    var phoneAddress: NWWebSocket.PhoneAddress = Tailscale.phoneAddress(for:)

    func make(host: String, port: Int) throws -> RemoteTransport { try NWWebSocket(host: host, port: port, phoneAddress: phoneAddress) }
}

/// A plain `ws://` WebSocket over Network.framework. Tailscale encrypts the traffic between the two devices, so there is
/// no TLS layer (ARCHITECTURE.md v13), and `open` lets nothing out that doesn't go through Tailscale (v16).
/// Network.framework is outside App Transport Security.
final class NWWebSocket: RemoteTransport, @unchecked Sendable {
    /// The phone's own address that a connection to a computer has to come from, right now; nil when Tailscale is off.
    typealias PhoneAddress = @Sendable (_ peer: [UInt8]) -> [UInt8]?

    private let peer: [UInt8]
    private let phoneAddress: PhoneAddress
    private let connection: NWConnection
    private let queue = DispatchQueue(label: "com.frozenpop.opmremote.socket")
    private let closedCode = Mutex<Int?>(nil)
    static let openTimeout: Duration = .seconds(8)

    init(host: String, port: Int, phoneAddress: @escaping PhoneAddress) throws {
        guard let peer = Tailscale.peer(host), let url = URL(string: "ws://\(host):\(port)/") else { throw TransportError.notTailscale }
        self.peer = peer
        self.phoneAddress = phoneAddress
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        ws.maximumMessageSize = 20 * 1024 * 1024
        let params = NWParameters.tcp
        params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        connection = NWConnection(to: .url(url), using: params)
    }

    /// Whether the open connection comes from the phone's Tailscale address. What can't be told counts as no.
    private var isThroughTailscale: Bool {
        guard case .hostPort(.ipv4(let own), _) = connection.currentPath?.localEndpoint else { return false }
        return Array(own.rawValue) == phoneAddress(peer)
    }

    /// Opens nothing while Tailscale is off, and returns only when the connection goes through it. Until then nothing but
    /// the WebSocket's own greeting is sent.
    func open() async throws {
        guard phoneAddress(peer) != nil else { throw TransportError.tailscaleOff }
        let once = Once()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                connection.stateUpdateHandler = { [weak self] state in
                    switch state {
                    case .ready:
                        if self?.isThroughTailscale == true {
                            once.run { cont.resume() }
                        } else {
                            once.run { cont.resume(throwing: TransportError.tailscaleOff) }
                            self?.connection.forceCancel() // not even a goodbye
                        }
                    case .waiting(let error), .failed(let error):
                        once.run { cont.resume(throwing: TransportError.unreachable(Self.describe(error))) }
                        if case .failed = state { self?.connection.cancel() }
                        if case .waiting = state { self?.connection.cancel() }
                    case .cancelled:
                        once.run { cont.resume(throwing: TransportError.unreachable("cancelled")) }
                    default:
                        break
                    }
                }
                connection.start(queue: queue)
                queue.asyncAfter(deadline: .now() + .seconds(Int(Self.openTimeout.components.seconds))) { [weak self] in
                    if once.run({ cont.resume(throwing: TransportError.unreachable("timed out")) }) { self?.connection.cancel() }
                }
            }
        } onCancel: {
            connection.cancel()
        }
    }

    func send(_ text: String) async throws {
        let meta = NWProtocolWebSocket.Metadata(opcode: .text)
        let context = NWConnection.ContentContext(identifier: "text", metadata: [meta])
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            connection.send(content: Data(text.utf8), contentContext: context, isComplete: true,
                            completion: .contentProcessed { error in
                if error != nil { cont.resume(throwing: TransportError.closed(code: nil)) } else { cont.resume() }
            })
        }
    }

    func receive() async throws -> String {
        while true {
            let (data, opcode, code) = try await receiveOne()
            switch opcode {
            case .text: return String(decoding: data ?? Data(), as: UTF8.self)
            case .close:
                connection.cancel()
                throw TransportError.closed(code: code)
            default: continue
            }
        }
    }

    private func receiveOne() async throws -> (Data?, NWProtocolWebSocket.Opcode, Int?) {
        try await withCheckedThrowingContinuation { cont in
            connection.receiveMessage { [weak self] data, context, _, error in
                if error != nil {
                    cont.resume(throwing: TransportError.closed(code: self?.closedCode.withLock { $0 }))
                    return
                }
                guard let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata else {
                    // The stream ended without a close frame.
                    cont.resume(throwing: TransportError.closed(code: nil))
                    return
                }
                var code: Int?
                if meta.opcode == .close {
                    switch meta.closeCode {
                    case .protocolCode(let c): code = Int(c.rawValue)
                    case .applicationCode(let c): code = Int(c)
                    case .privateCode(let c): code = Int(c)
                    @unknown default: code = nil
                    }
                    self?.closedCode.withLock { $0 = code }
                }
                cont.resume(returning: (data, meta.opcode, code))
            }
        }
    }

    func ping(timeout: Duration) async throws {
        let once = Once()
        let meta = NWProtocolWebSocket.Metadata(opcode: .ping)
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            meta.setPongHandler(queue) { error in
                once.run { if error != nil { cont.resume(throwing: TransportError.closed(code: nil)) } else { cont.resume() } }
            }
            let context = NWConnection.ContentContext(identifier: "ping", metadata: [meta])
            connection.send(content: Data(), contentContext: context, isComplete: true, completion: .contentProcessed { error in
                if error != nil { once.run { cont.resume(throwing: TransportError.closed(code: nil)) } }
            })
            queue.asyncAfter(deadline: .now() + .milliseconds(Int(timeout.components.seconds * 1000))) {
                once.run { cont.resume(throwing: TransportError.closed(code: nil)) }
            }
        }
    }

    func close(code: Int) {
        let meta = NWProtocolWebSocket.Metadata(opcode: .close)
        meta.closeCode = code == 1000 ? .protocolCode(.normalClosure) : .privateCode(UInt16(clamping: code))
        let context = NWConnection.ContentContext(identifier: "close", metadata: [meta])
        connection.send(content: nil, contentContext: context, isComplete: true, completion: .contentProcessed { [connection] _ in
            connection.cancel()
        })
        queue.asyncAfter(deadline: .now() + .seconds(1)) { [connection] in connection.cancel() }
    }

    private static func describe(_ error: NWError) -> String {
        switch error {
        case .posix(let code): String(describing: code)
        case .dns(let code): "dns \(code)"
        default: "\(error)"
        }
    }
}

/// Runs its first closure only, from any thread.
final class Once: Sendable {
    private let done = Mutex(false)

    /// True when this call ran its closure.
    @discardableResult
    func run(_ body: () -> Void) -> Bool {
        let first = done.withLock { d -> Bool in
            if d { return false }
            d = true
            return true
        }
        if first { body() }
        return first
    }
}
