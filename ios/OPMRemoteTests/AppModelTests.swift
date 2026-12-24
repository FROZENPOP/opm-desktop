import Foundation
import Security
import Synchronization
import Testing
@testable import OPMRemote

/// The app's model with the real WebSocket against test/fake-remote, which the scheme starts on 127.0.0.1:47625
/// (control: the next port). One at a time: they share that server.
@MainActor @Suite(.serialized) struct AppModelTests {
    static let port = ProcessInfo.processInfo.environment["FAKE_REMOTE_PORT"].flatMap(Int.init) ?? 47625
    static let token = "fixture-token-not-a-secret"

    static func code(_ secret: String = "fixture-code", v: Int = 1, port: Int = AppModelTests.port) -> String {
        #"{"v":\#(v),"host":"127.0.0.1","port":\#(port),"name":"Studio Mac","code":"\#(secret)"}"#
    }

    @discardableResult
    static func control(_ path: String) async throws -> Data {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port + 1)\(path)")!)
        request.httpMethod = path == "/requests" ? "GET" : "POST"
        return try await URLSession.shared.data(for: request).0
    }

    struct Harness {
        let model: AppModel
        let tokens: TokenStore
        let defaults: UserDefaults
    }

    static func harness(offlineAfter: Double = 30, tokens: TokenStore = MemoryTokens(), defaults: UserDefaults? = nil) async throws -> Harness {
        try await control("/reset")
        var settings = AppModel.Settings()
        settings.backoff = Backoff(base: 0.1, max: 0.4, jitter: 0)
        settings.offlineAfter = offlineAfter
        settings.pairTimeout = .seconds(10)
        settings.phoneName = "Test iPhone"
        let defaults = defaults ?? UserDefaults(suiteName: "opm-test-\(UUID().uuidString)")!
        return Harness(model: AppModel(tokens: tokens, defaults: defaults, settings: settings), tokens: tokens, defaults: defaults)
    }

    /// Waits until `condition` holds, or fails after `seconds`.
    static func eventually(_ seconds: Double = 10, _ what: String = "", _ condition: @MainActor () -> Bool) async throws {
        let end = Date().addingTimeInterval(seconds)
        while !condition() {
            if Date() > end {
                Issue.record("timed out waiting for \(what)")
                throw CancellationError()
            }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    static func paired(_ offlineAfter: Double = 30) async throws -> Harness {
        let h = try await harness(offlineAfter: offlineAfter)
        await h.model.pair(with: code())
        try await eventually(5, "sessions") { h.model.sessions != nil }
        return h
    }

    static func expectedLive() throws -> [RemoteItem] { try ConversationStoreTests.expected().items }

    // MARK: Pairing (criterion 3)

    @Test func aGoodCodeEndsOnTheSessionListWithTheTokenOnlyInTheKeychain() async throws {
        let keychain = Keychain(service: "com.frozenpop.opmremote.test.\(UUID().uuidString)")
        let logs = LogLines()
        Log.sink.withLock { $0 = { line in logs.add(line) } }
        defer { Log.sink.withLock { $0 = nil }; keychain.removeAll() }

        let h = try await Self.harness(tokens: keychain)
        await h.model.pair(with: Self.code())
        if case .failed(let f) = h.model.pairing { Issue.record("pairing: \(f.title) \(f.message)") }
        try await Self.eventually(5, "sessions") { h.model.sessions?.contains { $0.id == "s-1" } == true }
        #expect(h.model.link == .connected)
        #expect(h.model.current?.name == "Studio Mac" && h.model.current?.id == "c-1")
        #expect(h.model.pairing == .idle)

        // The Keychain, this device only, not synced.
        #expect(keychain.token(for: "c-1") == Self.token)
        #expect(keychain.accessibility(for: "c-1") == (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String))
        // Never in defaults (which go into backups) or the logs.
        let everything = h.defaults.dictionaryRepresentation().map { "\($0.key)=\(String(describing: $0.value))" }.joined()
        let stored = h.defaults.data(forKey: PairedComputers.listKey).map { String(decoding: $0, as: UTF8.self) } ?? ""
        #expect(!everything.contains(Self.token) && !stored.contains(Self.token) && stored.contains("Studio Mac"))
        #expect(!logs.all.isEmpty)
        #expect(!logs.all.joined(separator: "\n").contains(Self.token))
        #expect(!logs.all.joined(separator: "\n").contains("fixture-code"))

        // A second launch finds it and says hello with the token.
        let again = AppModel(tokens: keychain, defaults: h.defaults, settings: h.model.settings)
        #expect(again.current?.id == "c-1")
        again.connect()
        try await Self.eventually(5, "hello") { again.link == .connected && again.sessions != nil }
        again.suspend()
        h.model.suspend()
    }

    @Test func expiredDeniedUnreachableAndVersionsEachSayWhatHappened() async throws {
        let h = try await Self.harness()
        let m = h.model

        await m.pair(with: Self.code("expired-code"))
        guard case .failed(let expired) = m.pairing else { Issue.record("expired"); return }
        #expect(expired.kind == .expired && expired.message.contains("Show a new one"))

        await m.pair(with: Self.code("denied-code"))
        guard case .failed(let denied) = m.pairing else { Issue.record("denied"); return }
        #expect(denied.kind == .denied && denied.title == "Not allowed on Studio Mac")

        await m.pair(with: Self.code(port: 47699))
        guard case .failed(let unreachable) = m.pairing else { Issue.record("unreachable"); return }
        #expect(unreachable.kind == .unreachable && unreachable.title == "Can’t reach Studio Mac")

        // A code from a newer desktop: update this app. From an older one: update the desktop.
        await m.pair(with: Self.code(v: 2))
        guard case .failed(let newer) = m.pairing else { Issue.record("v2"); return }
        #expect(newer.kind == .updatePhone && newer.message.contains("Update OPM Remote"))
        await m.pair(with: Self.code(v: 0))
        guard case .failed(let older) = m.pairing else { Issue.record("v0"); return }
        #expect(older.kind == .updateComputer && older.message.contains("Update OPM Desktop"))

        // The computer speaks a newer protocol than the code said: its sentence says which app.
        try await Self.control("/protocol?v=2")
        await m.pair(with: Self.code())
        guard case .failed(let server) = m.pairing else { Issue.record("server version"); return }
        #expect(server.kind == .updatePhone && server.message.contains("Update OPM Remote"))

        await m.pair(with: "a shopping list")
        guard case .failed(let junk) = m.pairing else { Issue.record("junk"); return }
        #expect(junk.kind == .invalidCode)
        #expect(m.current == nil && m.computers.isEmpty)
    }

    @Test func aRemovedPhoneGoesBackToPairingAndSaysWhy() async throws {
        let h = try await Self.paired()
        try await Self.control("/close?code=4002")
        try await Self.eventually(5, "forgotten") { h.model.current == nil }
        #expect(h.model.notice?.contains("removed this phone") == true)
        #expect(h.tokens.token(for: "c-1") == nil)
        #expect(h.model.computers.isEmpty)
    }

    @Test func anUnknownTokenGoesBackToPairing() async throws {
        let h = try await Self.paired()
        try h.tokens.save("stale", for: "c-1")
        h.model.suspend()
        h.model.reconnectNow()
        try await Self.eventually(5, "forgotten") { h.model.current == nil }
        #expect(h.model.notice?.contains("no longer knows this phone") == true)
    }

    @Test func theComputerNeedingAnUpdateBlocksRetries() async throws {
        let h = try await Self.paired()
        try await Self.control("/protocol?v=2")
        h.model.suspend()
        h.model.reconnectNow()
        try await Self.eventually(5, "blocked") { if case .blocked = h.model.link { true } else { false } }
        guard case .blocked(let message) = h.model.link else { return }
        #expect(message.contains("Update OPM Remote"))
        h.model.suspend()
    }

    // MARK: The connection (criterion 4)

    @Test func aLostConnectionRetriesAndCatchesUpWithoutLosingOrDoublingText() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-1")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        // Mid-stream, the network goes.
        try await Self.eventually(5, "streaming") { (m.conversation?.seq ?? 0) >= 5 }
        try await Self.control("/down?ms=700")
        try await Self.eventually(3, "reconnecting") { if case .reconnecting = m.link { true } else { false } }
        try await Self.eventually(10, "back") { m.link == .connected }
        try await Self.eventually(10, "caught up") { m.conversation?.seq == 10 }
        #expect(m.conversation?.items == (try Self.expectedLive()))
        // Caught up by watching from where it left off, not from scratch.
        let watches = try JSONSerialization.jsonObject(with: try await Self.control("/requests")) as? [[String: Any]] ?? []
        let rewatch = watches.filter { $0["t"] as? String == "watch" }.last
        #expect(rewatch?["epoch"] as? String == "e-1" && (rewatch?["after"] as? Int ?? 0) >= 5)
        m.suspend()
    }

    @Test func unreachableForAWhileIsOfflineAndAnUnsentMessageStays() async throws {
        let h = try await Self.paired(1)
        let m = h.model
        m.open("s-1")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        try await Self.control("/down")
        try await Self.eventually(6, "offline") { m.link == .offline }
        m.drafts["s-1"] = "Keep this"
        await m.send()
        #expect(m.drafts["s-1"] == "Keep this")
        #expect(m.composerError?.contains("Not connected") == true)
        // Back up: it reconnects by itself and leaves Offline.
        try await Self.control("/up")
        m.reconnectNow()
        try await Self.eventually(10, "back") { m.link == .connected }
        #expect(m.drafts["s-1"] == "Keep this")
        m.suspend()
    }

    @Test func comingBackFromTheBackgroundReconnectsAtOnce() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-1")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        m.suspend()
        #expect(m.link == .idle)
        try await Task.sleep(for: .milliseconds(300))
        let started = Date()
        m.reconnectNow()
        try await Self.eventually(3, "connected") { m.link == .connected }
        #expect(Date().timeIntervalSince(started) < 1.5)
        try await Self.eventually(10, "caught up") { m.conversation?.seq == 10 }
        #expect(m.conversation?.items == (try Self.expectedLive()), "\(String(describing: m.conversation?.items))")
        m.suspend()
    }

    // MARK: Sending (criterion 6)

    @Test func sendSteerQueueStopAndTheComputersErrors() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-1")
        try await Self.eventually(10, "idle") { m.conversation?.state?.status == .idle && m.conversation?.seq == 10 }

        // Idle: a prompt. The box empties once the computer took it.
        m.drafts["s-1"] = "Write a long answer"
        await m.send()
        #expect(m.composerError == nil && m.drafts["s-1"] == "")
        try await Self.eventually(5, "running") { m.conversation?.state?.status == .running }

        // Running: steer by default, or queue.
        m.drafts["s-1"] = "Use metric"
        await m.send()
        m.drafts["s-1"] = "Then update the README"
        await m.send(.queue)
        try await Self.eventually(5, "queue") { m.conversation?.state?.queue == .init(steering: ["Use metric"], followUp: ["Then update the README"]) }

        await m.stop()
        try await Self.eventually(5, "stopped") { m.conversation?.state?.status == .idle }

        // A slash command: the computer's sentence, as it is, and the text stays.
        m.drafts["s-1"] = "/opm-permissions full"
        await m.send()
        #expect(m.composerError == "Commands can’t be run from the phone.")
        #expect(m.drafts["s-1"] == "/opm-permissions full")

        let sent = (try JSONSerialization.jsonObject(with: try await Self.control("/requests")) as? [[String: Any]] ?? [])
            .filter { $0["t"] as? String == "send" }.map { "\($0["mode"] ?? "")" }
        #expect(sent == ["prompt", "steer", "followUp", "prompt"])
        m.suspend()
    }

    @Test func olderHistoryLoads() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-big")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        #expect(m.conversation?.more == true)
        let before = m.conversation?.rows.count ?? 0
        await m.loadOlder()
        #expect((m.conversation?.rows.count ?? 0) == before + 100)
        #expect(m.conversation?.rows.first?.id == "b-100")
        m.suspend()
    }

    @Test func anEndedSessionSaysSo() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-3")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        try await Self.control("/end?session=s-3")
        try await Self.eventually(5, "ended") { m.conversation?.ended != nil }
        #expect(m.conversation?.ended == "The session was closed on the computer.")
        m.suspend()
    }

    // MARK: Demo (criterion 7)

    @Test func theDemoRunsWithNoNetwork() async throws {
        let m = AppModel(factory: UnreachableFactory(), tokens: MemoryTokens(), defaults: UserDefaults(suiteName: "opm-demo-\(UUID())")!)
        m.startDemo()
        #expect(m.isDemo)
        try await Self.eventually(5, "demo sessions") { m.sessions?.count == 5 && m.link == .connected }
        m.open(DemoData.liveID)
        try await Self.eventually(10, "demo stream") {
            m.conversation?.items.contains { if case .text(_, let md) = $0 { md.contains("all three pass") } else { false } } == true
        }
        try await Self.eventually(5, "idle") { m.conversation?.state?.status == .idle }
        m.drafts[DemoData.liveID] = "Hello"
        await m.send()
        try await Self.eventually(10, "demo answer") {
            m.conversation?.items.contains { if case .text(_, let md) = $0 { md.contains("This is the demo") } else { false } } == true
        }
        m.exitDemo()
        #expect(!m.isDemo && m.current == nil)
    }
}

/// A network that never connects: the demo mustn't need one.
struct UnreachableFactory: TransportFactory {
    func make(host: String, port: Int) -> RemoteTransport { Dead() }

    final class Dead: RemoteTransport {
        func open() async throws { throw TransportError.unreachable("no network") }
        func send(_ text: String) async throws { throw TransportError.closed(code: nil) }
        func receive() async throws -> String { throw TransportError.closed(code: nil) }
        func ping(timeout: Duration) async throws {}
        func close(code: Int) {}
    }
}

final class LogLines: Sendable {
    private let lines = Mutex<[String]>([])
    func add(_ line: String) { lines.withLock { $0.append(line) } }
    var all: [String] { lines.withLock { $0 } }
}
