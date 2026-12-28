import CryptoKit
import Foundation
import Network
import Synchronization
import Testing
@testable import OPMRemote

/// Which addresses and interfaces count as Tailscale (ARCHITECTURE.md v16).
@Suite struct TailscaleRuleTests {
    private static let phone = "100.101.102.103", v6 = "fd7a:115c:a1e0::6a01:6667"

    private func on(_ name: String, _ addresses: String..., up: Bool = true) -> [InterfaceAddress] {
        addresses.map { text in
            var bytes = [UInt8](repeating: 0, count: text.contains(":") ? 16 : 4)
            #expect(inet_pton(text.contains(":") ? AF_INET6 : AF_INET, text, &bytes) == 1, "\(text)")
            return InterfaceAddress(name: name, isUp: up, address: bytes)
        }
    }

    private var lan: [InterfaceAddress] { on("lo0", "127.0.0.1", "::1") + on("en0", "192.168.1.20", "fe80::1c2b:3a4d:5e6f:7081") }

    @Test func bothAddressesOnOneTunnelThatIsUpAreTailscale() {
        #expect(Tailscale.phoneAddress(in: lan + on("utun4", Self.phone, Self.v6)) == [100, 101, 102, 103])
        #expect(Tailscale.phoneAddress(in: on("utun0", "fe80::1") + on("utun4", Self.v6, "10.0.0.2", Self.phone) + lan) == [100, 101, 102, 103])
        // Two of them: always the same one, in whatever order they are listed.
        let two = on("utun5", "100.64.0.5", "fd7a:115c:a1e0::5") + on("utun4", "100.64.0.4", "fd7a:115c:a1e0::4")
        #expect(Tailscale.phoneAddress(in: two) == [100, 64, 0, 4] && Tailscale.phoneAddress(in: two.reversed()) == [100, 64, 0, 4])
    }

    @Test func theyCountOnNoOtherKindOfInterface() {
        for name in ["en0", "pdp_ip0", "ipsec0", "bridge100", "lo0", "xutun4", "ut"] {
            #expect(Tailscale.phoneAddress(in: on(name, Self.phone, Self.v6)) == nil, "\(name)")
        }
    }

    @Test func oneAddressAloneOrSpreadOverTwoIsNot() {
        #expect(Tailscale.phoneAddress(in: []) == nil && Tailscale.phoneAddress(in: lan) == nil)
        #expect(Tailscale.phoneAddress(in: on("utun4", Self.phone)) == nil)
        #expect(Tailscale.phoneAddress(in: on("utun4", Self.v6)) == nil)
        #expect(Tailscale.phoneAddress(in: on("utun4", Self.phone) + on("utun5", Self.v6)) == nil)
        #expect(Tailscale.phoneAddress(in: on("pdp_ip0", Self.phone) + on("utun5", Self.v6)) == nil)
        #expect(Tailscale.phoneAddress(in: on("utun4", Self.phone, "fd7a:115c:a1e1::1", "fd7a:115c::1")) == nil)
        #expect(Tailscale.phoneAddress(in: on("utun4", "10.8.0.2", Self.v6)) == nil)
    }

    @Test func aTunnelThatIsDownIsNot() {
        #expect(Tailscale.phoneAddress(in: on("utun4", Self.phone, Self.v6, up: false)) == nil)
        #expect(Tailscale.phoneAddress(in: on("utun4", Self.phone) + on("utun4", Self.v6, up: false)) == nil)
    }

    @Test func theRangeEndsWhereItEnds() {
        for (address, counts) in [("100.63.255.255", false), ("100.64.0.0", true), ("100.127.255.255", true), ("100.128.0.0", false)] {
            #expect((Tailscale.peer(address) != nil) == counts, "\(address)")
            #expect((Tailscale.phoneAddress(in: on("utun4", address, Self.v6)) != nil) == counts, "\(address)")
        }
        #expect(Tailscale.peer("100.101.102.103") == [100, 101, 102, 103])
    }

    @Test(arguments: ["", "studio-mac", "studio-mac.tail1234.ts.net", "localhost", "192.168.1.20", "10.0.0.1", "101.64.0.1", "0.0.0.0",
                      "100.64.0.1.evil.com", "evil.com/100.64.0.1", "100.64.0.1@evil.com", "100.64.0.1/", "100.64.0.1:80", "100.64.0.1#", "100.64.0.1%en0",
                      "0x64.64.0.1", "0x64400001", "1681915905", "0144.0100.0.1", "100.064.0.1", "100.64.1", "100.64.0.1.", "100.64.0.256", "100.64.0",
                      " 100.64.0.1", "100.64.0.1 ", "100.64.0.1\n", "100.64.0.1\0", "100.64.0.1\0.evil.com", "１００.64.0.1", "100。64。0。1",
                      "fd7a:115c:a1e0::1", "[fd7a:115c:a1e0::1]", "::ffff:100.64.0.1", "::1", "127.0.0.2", "127.1"])
    func anythingElseIsNoAddressToConnectTo(_ host: String) {
        #expect(Tailscale.peer(host) == nil)
        #expect(throws: TransportError.notTailscale) { _ = try NetworkTransportFactory().make(host: host, port: 47615) }
    }

    /// The exception these tests live on; ios/README.md says how to check that a build for an iPhone hasn't got it.
    @Test func aSimulatorMayAlsoUseItsOwnComputer() {
        #expect(Tailscale.peer("127.0.0.1") == [127, 0, 0, 1] && Tailscale.phoneAddress(for: [127, 0, 0, 1]) == [127, 0, 0, 1])
    }

    @Test func theRealInterfacesAreRead() {
        let list = Tailscale.interfaces()
        #expect(list.contains(InterfaceAddress(name: "lo0", isUp: true, address: [127, 0, 0, 1])), "\(list)")
        #expect(list.contains(InterfaceAddress(name: "lo0", isUp: true, address: [UInt8](repeating: 0, count: 15) + [1])), "\(list)")
        #expect(list.allSatisfy { [4, 16].contains($0.address.count) })
    }
}

/// What leaves the phone, byte by byte, seen by whatever answers at the computer's address.
@MainActor @Suite struct TailscaleWireTests {
    private static let token = "wire-token-not-a-secret", secret = "wire-code"
    private static let off = "Tailscale is off on this phone. Open the Tailscale app and connect it."
    nonisolated private static let own: [UInt8] = [127, 0, 0, 1], elsewhere: [UInt8] = [100, 101, 102, 103]

    /// Saved computers, the first in use, as after pairing.
    private func model(host: String = "127.0.0.1", port: Int, _ phoneAddress: @escaping NWWebSocket.PhoneAddress) throws -> AppModel {
        let defaults = UserDefaults(suiteName: "opm-test-\(UUID().uuidString)")!
        let tokens = MemoryTokens()
        try tokens.save(Self.token, for: "c-1")
        PairedComputers(defaults: defaults).save([PairedComputer(id: "c-1", name: "Studio Mac", host: host, port: port, platform: "darwin")])
        var settings = AppModel.Settings()
        settings.backoff = Backoff(base: 0.05, max: 0.1, jitter: 0)
        settings.offlineAfter = 0.5
        settings.pairTimeout = .seconds(3)
        return AppModel(factory: NetworkTransportFactory(phoneAddress: phoneAddress), tokens: tokens, defaults: defaults, settings: settings)
    }

    private func code(host: String = "127.0.0.1", port: Int) -> String {
        #"{"v":1,"host":"\#(host)","port":\#(port),"name":"Studio Mac","code":"\#(Self.secret)"}"#
    }

    /// The listener does record a key and a code: with Tailscale on, they are what it gets.
    @Test func withTailscaleOnTheKeyAndTheCodeArrive() async throws {
        let wire = try await Wiretap()
        let m = try model(port: wire.port) { _ in Self.own }
        m.connect()
        try await AppModelTests.eventually(5, "the key") { wire.calls.contains { $0.texts.contains { $0.contains(Self.token) } } }
        m.suspend()
        let pairing = Task { await m.pair(with: code(port: wire.port)) }
        try await AppModelTests.eventually(5, "the code") { wire.calls.contains { $0.texts.contains { $0.contains(Self.secret) } } }
        m.cancelPairing()
        await pairing.value
    }

    /// The connection opens, but from an address that isn't Tailscale's: whoever answered gets the greeting and no more.
    @Test func theKeyStaysHereWhenTheConnectionIsNotThroughTailscale() async throws {
        let wire = try await Wiretap()
        let m = try model(port: wire.port) { _ in Self.elsewhere }
        m.connect()
        // Again and again, up to the Offline screen and after it.
        try await AppModelTests.eventually(10, "offline") { m.link == .offline && wire.calls.count >= 3 }
        #expect(m.linkNote == Self.off)
        m.suspend()
        try await wire.settled()
        for call in wire.calls {
            #expect(call.greeted && call.after.isEmpty, "\(call.after)")
            #expect(!call.all.contains(Data(Self.token.utf8)))
        }
    }

    @Test func theCodeStaysHereWhenTheConnectionIsNotThroughTailscale() async throws {
        let wire = try await Wiretap()
        let m = try model(port: wire.port) { _ in Self.elsewhere }
        await m.pair(with: code(port: wire.port))
        expectOff(m)
        try await wire.settled()
        #expect(wire.calls.count == 1)
        for call in wire.calls {
            #expect(call.greeted && call.after.isEmpty, "\(call.after)")
            #expect(!call.all.contains(Data(Self.secret.utf8)))
        }
    }

    /// Tailscale goes off between the two looks: the second one counts.
    @Test func tailscaleGoingOffWhileConnectingCountsToo() async throws {
        let wire = try await Wiretap()
        let looks = Mutex(0)
        let m = try model(port: wire.port) { _ in looks.withLock { $0 += 1; return $0 % 2 == 1 ? Self.own : nil } }
        await m.pair(with: code(port: wire.port))
        expectOff(m)
        try await wire.settled()
        #expect(wire.calls.count == 1 && wire.calls.allSatisfy { $0.greeted && $0.after.isEmpty })
    }

    @Test func nothingIsOpenedWhileTailscaleIsOffAndTheNextTrySucceeds() async throws {
        let wire = try await Wiretap()
        let on = Mutex(false)
        let m = try model(port: wire.port) { _ in on.withLock { $0 } ? Self.own : nil }
        await m.pair(with: code(port: wire.port))
        expectOff(m)
        m.connect()
        try await AppModelTests.eventually(5, "a few tries") { if case .reconnecting(let n) = m.link { n >= 3 } else { m.link == .offline } }
        #expect(m.linkNote == Self.off)
        try await Task.sleep(for: .milliseconds(200))
        #expect(wire.calls.isEmpty)
        on.withLock { $0 = true }
        try await AppModelTests.eventually(5, "the key") { wire.calls.contains { $0.texts.contains { $0.contains(Self.token) } } }
        m.suspend()
    }

    /// Any address but Tailscale's, though it would answer: `localhost` is the listener itself.
    @Test func anotherAddressIsNeverContacted() async throws {
        let wire = try await Wiretap()
        for host in ["localhost", "::1", "127.1", "0x7f.0.0.1"] {
            let m = try model(host: host, port: wire.port) { _ in Self.own }
            await m.pair(with: code(host: host, port: wire.port))
            guard case .failed(let failure) = m.pairing else { Issue.record("\(host): \(m.pairing)"); return }
            #expect(failure.kind == .invalidCode && failure.title == "That isn’t a Tailscale address", "\(host)")
            #expect(failure.message.contains("only through Tailscale"))
            m.connect()
            try await AppModelTests.eventually(5, "a few tries") { m.link == .offline }
            #expect(m.linkNote == "The address of Studio Mac isn’t a Tailscale address, so this app doesn’t connect to it. Pair with it again.")
            #expect(m.computers.count == 1)
            m.suspend()
        }
        #expect(wire.calls.isEmpty)
    }

    private func expectOff(_ m: AppModel) {
        guard case .failed(let failure) = m.pairing else { Issue.record("\(m.pairing)"); return }
        #expect(failure.kind == .unreachable && failure.title == "Tailscale is off on this phone")
        #expect(failure.message == "Open the Tailscale app and connect it, then try again.")
    }
}

extension AppModelTests {
    /// Against the fake server: off, then on again, and at once when the app comes back to the front.
    @Test func whenTailscaleIsOnAgainTheAppConnects() async throws {
        let on = Mutex(true)
        let h = try await Self.harness(factory: NetworkTransportFactory { on.withLock { $0 } ? Tailscale.phoneAddress(for: $0) : nil })
        let m = h.model
        await m.pair(with: Self.code())
        try await Self.eventually(5, "sessions") { m.sessions != nil }
        on.withLock { $0 = false }
        m.suspend()
        m.reconnectNow()
        try await Self.eventually(5, "the sentence") { m.linkNote?.hasPrefix("Tailscale is off on this phone.") == true }
        try await Self.eventually(5, "more tries") { if case .reconnecting(let n) = m.link { n >= 3 } else { false } }
        on.withLock { $0 = true }
        try await Self.eventually(5, "back by itself") { m.link == .connected }
        #expect(m.linkNote == nil)

        // To the Tailscale app and back.
        on.withLock { $0 = false }
        m.suspend()
        m.reconnectNow()
        try await Self.eventually(5, "off again") { m.linkNote != nil }
        m.suspend()
        on.withLock { $0 = true }
        try await Task.sleep(for: .milliseconds(600))
        #expect(m.link != .connected, "nothing goes on in the background")
        m.reconnectNow()
        try await Self.eventually(1, "at once") { m.link == .connected }
        #expect(m.linkNote == nil)
        m.suspend()
    }
}

/// A WebSocket server on 127.0.0.1 that greets, says nothing else, and keeps every byte it gets.
private final class Wiretap: Sendable {
    struct Call: Sendable {
        var all = Data()
        var closed = false
        private var end: Range<Data.Index>? { all.range(of: Data("\r\n\r\n".utf8)) }
        /// The upgrade request came whole.
        var greeted: Bool { end != nil }
        var head: String { String(decoding: all[..<(end?.lowerBound ?? all.endIndex)], as: UTF8.self) }
        /// Everything after it.
        var after: [UInt8] { end.map { [UInt8](all[$0.upperBound...]) } ?? [] }

        /// The text frames, unmasked.
        var texts: [String] {
            var bytes = after[...], out: [String] = []
            while bytes.count >= 6 {
                let start = bytes.startIndex, opcode = bytes[start] & 0x0f
                var length = Int(bytes[start + 1] & 0x7f), next = start + 2
                if length == 126 { length = Int(bytes[next]) << 8 | Int(bytes[next + 1]); next += 2 }
                guard length < 126 << 8, bytes.endIndex >= next + 4 + length else { break }
                let mask = Array(bytes[next..<next + 4]), body = bytes[(next + 4)..<(next + 4 + length)]
                if opcode == 1 { out.append(String(decoding: zip(body, 0...).map { $0 ^ mask[$1 % 4] }, as: UTF8.self)) }
                bytes = bytes[(next + 4 + length)...]
            }
            return out
        }
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "wiretap")
    private let kept = Mutex<[Call]>([])
    var calls: [Call] { kept.withLock { $0 } }
    var port: Int { Int(listener.port?.rawValue ?? 0) }

    init() async throws {
        listener = try NWListener(using: .tcp)
        listener.newConnectionHandler = { [weak self] in self?.take($0) }
        let once = Once()
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready: once.run { cont.resume() }
                case .failed(let error): once.run { cont.resume(throwing: error) }
                default: break
                }
            }
            listener.start(queue: queue)
        }
    }

    deinit { listener.cancel() }

    /// Every caller has hung up, so nothing more can come.
    @MainActor func settled() async throws {
        try await AppModelTests.eventually(5, "the callers to hang up") { self.calls.allSatisfy(\.closed) }
    }

    private func take(_ connection: NWConnection) {
        let n = kept.withLock { $0.append(Call()); return $0.count - 1 }
        connection.start(queue: queue)
        read(connection, n)
    }

    private func read(_ connection: NWConnection, _ n: Int) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            let (before, now) = kept.withLock { calls in
                let before = calls[n].greeted
                calls[n].all.append(data ?? Data())
                calls[n].closed = isComplete || error != nil
                return (before, calls[n])
            }
            if !before, now.greeted { connection.send(content: Self.greeting(now.head), completion: .idempotent) }
            if now.closed { connection.cancel() } else { read(connection, n) }
        }
    }

    private static func greeting(_ head: String) -> Data {
        let key = head.split(separator: "\r\n").first { $0.lowercased().hasPrefix("sec-websocket-key:") }?
            .split(separator: ":", maxSplits: 1).last?.trimmingCharacters(in: .whitespaces) ?? ""
        let accept = Data(Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8))).base64EncodedString()
        return Data("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n".utf8)
    }
}
