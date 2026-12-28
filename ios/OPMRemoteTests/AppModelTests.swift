import Foundation
import OSLog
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
    static func control(_ path: String, _ ops: [[String: Any]]? = nil) async throws -> Data {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port + 1)\(path)")!)
        request.httpMethod = path == "/requests" ? "GET" : "POST"
        request.httpBody = try ops.map { try JSONSerialization.data(withJSONObject: $0) }
        return try await URLSession.shared.data(for: request).0
    }

    struct Harness {
        let model: AppModel
        let tokens: TokenStore
        let defaults: UserDefaults
    }

    static func harness(offlineAfter: Double = 30, repeats: Bool = true, tokens: TokenStore = MemoryTokens(), defaults: UserDefaults? = nil,
                        factory: TransportFactory = NetworkTransportFactory(), speech: (@MainActor @Sendable () -> any SpeechSource)? = nil) async throws -> Harness {
        try await control("/reset")
        var settings = AppModel.Settings()
        settings.backoff = Backoff(base: 0.1, max: 0.4, jitter: 0)
        settings.offlineAfter = offlineAfter
        if !repeats { settings.repeatWithin = .zero }
        settings.pairTimeout = .seconds(10)
        settings.phoneName = "Test iPhone"
        if let speech { settings.speech = speech }
        let defaults = defaults ?? UserDefaults(suiteName: "opm-test-\(UUID().uuidString)")!
        return Harness(model: AppModel(factory: factory, tokens: tokens, defaults: defaults, settings: settings), tokens: tokens, defaults: defaults)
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

    static func paired(_ offlineAfter: Double = 30, repeats: Bool = true, speech: (@MainActor @Sendable () -> any SpeechSource)? = nil) async throws -> Harness {
        let h = try await harness(offlineAfter: offlineAfter, repeats: repeats, speech: speech)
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
        #expect(try keychain.token(for: "c-1") == Self.token)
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
        #expect(expired.kind == .expired && expired.title == "This code has expired" && expired.message == "Get a new one in OPM Desktop, Settings, Remote control.")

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

    /// One that can't say what became of a message isn't used: nothing is kept from pairing with it.
    @Test func anOlderComputerIsNotPairedWith() async throws {
        let h = try await Self.harness()
        try await Self.control("/old")
        await h.model.pair(with: Self.code())
        guard case .failed(let older) = h.model.pairing else { Issue.record("paired"); return }
        #expect(older.kind == .updateComputer && older.title == "Update OPM Desktop")
        #expect(older.message == "OPM Desktop on Studio Mac is older than this app. Update OPM Desktop there, then show a new code.")
        #expect(h.model.computers.isEmpty && h.model.current == nil && !h.model.isConnected)
        #expect(try h.tokens.token(for: "c-1") == nil)
    }

    /// A paired one that is older now: said, nothing is sent, the pairing stays, and after an update it works again.
    @Test func aPairedComputerThatIsOlderSaysToUpdate() async throws {
        let m = try await Self.paired().model
        try await Self.control("/old")
        let said = Link.blocked("OPM Desktop on Studio Mac is older than this app. Update OPM Desktop there.")
        try await Self.eventually(8, "said") { m.link == said }
        await m.tryAgain()
        #expect(m.link == said && !m.isConnected && m.computers.count == 1)
        try await Self.control("/reset")
        await m.tryAgain()
        try await Self.eventually(5, "updated") { m.isConnected }
        m.suspend()
    }

    @Test func aRemovedPhoneGoesBackToPairingAndSaysWhy() async throws {
        let h = try await Self.paired()
        try await Self.control("/close?code=4002")
        try await Self.eventually(5, "forgotten") { h.model.current == nil }
        #expect(h.model.notice?.contains("removed this phone") == true)
        #expect(try h.tokens.token(for: "c-1") == nil)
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
        // What was queued is back in the box; Send takes no taps for a moment after.
        #expect(m.drafts["s-1"] == "Use metric\n\nThen update the README")
        try await Self.eventually(3, "Send works again") { m.returning.isEmpty }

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

    /// Older messages never go above a conversation they aren't of, and that one gets its own.
    @Test func olderHistoryOfAnotherConversation() async throws {
        let h = try await Self.paired()
        let m = h.model
        try await Self.control("/put?session=s-3", (1...260).map { ["op": "put", "item": ["id": "t\($0)", "kind": "text", "markdown": "Row \($0)"]] })
        m.open("s-big")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        try await Self.control("/slow?t=history&ms=1000")
        let late = Task { await m.loadOlder() }
        try await Task.sleep(for: .milliseconds(200))
        m.open("s-3")
        try await Self.eventually(5, "the other one") { m.conversation?.session == "s-3" && m.conversation?.isLoaded == true }
        #expect(m.conversation?.more == true)
        let count = m.conversation?.rows.count ?? 0
        await m.loadOlder()
        #expect(m.conversation?.rows.count == count, "one at a time")
        await late.value
        #expect((m.conversation?.rows.count ?? 0) > count)
        #expect(m.conversation?.rows.contains { $0.id.hasPrefix("b-") } == false)

        // The same session in another conversation, over the same connection.
        m.open("s-big")
        try await Self.eventually(5, "back") { m.conversation?.session == "s-big" && m.conversation?.isLoaded == true }
        let old = Task { await m.loadOlder() }
        try await Task.sleep(for: .milliseconds(200))
        try await Self.control("/goon?session=s-big")
        await old.value
        #expect(m.conversation?.rows.contains { $0.id.hasPrefix("b-") } == false)
        #expect(m.conversation?.olderProblem == nil)
        #expect(!m.loadingOlder)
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

    // MARK: When the computer or the phone says no

    private static let refusal = "Pi stopped responding. Try again in a moment."

    @Test func aSessionTheComputerCantOpenSaysWhyAndCanBeTriedAgain() async throws {
        let h = try await Self.paired()
        let m = h.model
        try await Self.control("/fail?t=watch")
        m.open("s-3")
        try await Self.eventually(5, "the computer's sentence") { m.conversation?.problem == Self.refusal }
        #expect(m.conversation?.isLoaded == false)
        m.watchAgain()
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        #expect(m.conversation?.problem == nil)

        // The same when an open conversation can't be picked up again.
        try await Self.control("/fail?t=watch")
        try await Self.control("/drop")
        try await Self.eventually(5, "the computer's sentence, loaded") { m.conversation?.problem == Self.refusal }
        #expect(m.conversation?.isLoaded == true)
        m.watchAgain()
        try await Self.eventually(5, "watching again") { m.conversation?.problem == nil }
        m.suspend()
    }

    @Test func olderHistoryThatFailsSaysWhyAndCanBeTriedAgain() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-big")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        try await Self.control("/fail?t=history")
        await m.loadOlder()
        #expect(m.conversation?.olderProblem == Self.refusal && m.conversation?.more == true)
        await m.loadOlder()
        #expect(m.conversation?.olderProblem == nil)
        #expect(m.conversation?.rows.first?.id == "b-100")
        m.suspend()
    }

    // MARK: not-found: the session is gone, or only something it needs

    /// The next request of this type gets `not-found` with this sentence, as src/main/remote/host.ts gives it.
    private static func notFound(_ type: String, _ sentence: String) async throws {
        var q = URLComponents()
        q.queryItems = [.init(name: "t", value: type), .init(name: "code", value: "not-found"), .init(name: "message", value: sentence)]
        try await control("/fail?\(q.percentEncodedQuery!)")
    }

    nonisolated private static let noFolder = "That folder is no longer on the computer."

    @Test(arguments: [noFolder, "This session has ended."])
    func aListedSessionThatWontOpenShowsTheComputersSentence(_ sentence: String) async throws {
        let h = try await Self.paired()
        let m = h.model
        m.drafts["s-3"] = "Half a mess"
        try await Self.notFound("watch", sentence)
        m.open("s-3")
        try await Self.eventually(5, "the sentence") { m.conversation?.problem == sentence || !m.closed.isEmpty }
        #expect(m.closed.isEmpty && m.conversation?.problem == sentence && m.drafts["s-3"] == "Half a mess")
        // Put back, it opens on Try again.
        m.watchAgain()
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        m.suspend()
    }

    @Test(arguments: ["That part of the conversation is no longer there.", "This session isn't open on the computer."])
    func olderHistoryThatIsGoneLeavesTheSessionOpen(_ sentence: String) async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-big")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        m.drafts["s-big"] = "Half a mess"
        try await Self.notFound("history", sentence)
        await m.loadOlder()
        #expect(m.conversation?.session == "s-big" && m.conversation?.olderProblem == sentence)
        #expect(m.closed.isEmpty && m.drafts["s-big"] == "Half a mess")
        m.suspend()
    }

    @Test func sendAndStopInASessionWithoutItsFolderSayWhyAndLeaveItOpen() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-3")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        m.drafts["s-3"] = "Add an install section"
        try await Self.notFound("send", Self.noFolder)
        await m.send()
        #expect(m.composerError == Self.noFolder && m.drafts["s-3"] == "Add an install section")
        #expect(m.conversation?.session == "s-3" && m.closed.isEmpty)
        m.composerError = nil
        try await Self.notFound("stop", Self.noFolder)
        await m.stop()
        #expect(m.composerError == Self.noFolder && m.conversation?.session == "s-3" && m.closed.isEmpty)
        m.suspend()
    }

    @Test(arguments: ["watch", "send", "stop"])
    func aSessionThatIsNoLongerListedIsClosedByAnyRequest(_ request: String) async throws {
        let h = try await Self.paired()
        let m = h.model
        m.drafts["s-3"] = "Add an install section"
        if request != "watch" {
            m.open("s-3")
            try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        }
        try await Self.control("/remove?session=s-3")
        switch request {
        case "send": await m.send()
        case "stop": await m.stop()
        default: m.open("s-3")
        }
        try await Self.eventually(5, "closed") { !m.closed.isEmpty }
        #expect(m.conversation == nil && m.composerError == nil)
        #expect(m.closed.first?.title == "Write the README" && m.closed.first?.unsent == "Add an install section")
        #expect(m.closed.first?.maybeSent == false)
        m.suspend()
    }

    // MARK: A message whose answer got lost

    private static func sends() async throws -> [[String: Any]] {
        (try JSONSerialization.jsonObject(with: try await control("/requests")) as? [[String: Any]] ?? []).filter { $0["t"] as? String == "send" }
    }

    private static func said(_ text: String, _ m: AppModel) -> Int {
        m.conversation?.items.filter { if case .user(_, text, _) = $0 { true } else { false } }.count ?? 0
    }

    @Test func aMessageThatArrivedLeavesTheBoxThoughItsAnswerWasLost() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-3")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        try await Self.control("/lose?t=send&done=1")
        m.drafts["s-3"] = "Add an install section"
        await m.send()
        #expect(m.confirming || m.drafts["s-3"] == "")
        // Pressing Send while it isn't known does nothing.
        await m.send()
        // The computer's word on it and the page's news of it come in no fixed order.
        try await Self.eventually(10, "found in the conversation") { m.drafts["s-3"] == "" && Self.said("Add an install section", m) == 1 }
        #expect(m.composerError == nil && !m.confirming)
        #expect(Self.said("Add an install section", m) == 1)
        #expect(try await Self.sends().count == 1)
        m.suspend()
    }

    @Test func aSteeringMessageThatArrivedIsFoundInTheQueue() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-big")
        try await Self.eventually(5, "snapshot") { m.conversation?.state?.status == .running }
        try await Self.control("/lose?t=send&done=1")
        m.drafts["s-big"] = "Use metric"
        await m.send()
        try await Self.eventually(10, "found") { m.drafts["s-big"] == "" }
        #expect(m.composerError == nil)
        #expect(try await Self.sends().count == 1)
        m.suspend()
    }

    /// The computer never had it: it goes out once more by itself, as the same message.
    @Test func aMessageThatDidNotArriveIsSentOnceMore() async throws {
        let m = try await Self.paired().model
        m.open("s-3")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        try await Self.control("/lose?t=send&done=0")
        m.drafts["s-3"] = "Go on"
        await m.send()
        try await Self.eventually(10, "sent") { m.drafts["s-3"] == "" && Self.said("Go on", m) == 1 }
        #expect(m.composerError == nil && !m.sending)
        let keys = try await Self.sends().map { $0["key"] as? String }
        #expect(keys.count == 2 && keys[0] != nil && keys[0] == keys[1])
        try await Self.eventually(5, "and forgotten") { m.posted.isEmpty }
        m.suspend()
    }

    /// Changed meanwhile, or its page closed, it isn't what the person sent any more.
    @Test(arguments: ["changed", "closed"]) func aMessageThatIsNoLongerInItsBoxIsNotSentAgain(_ how: String) async throws {
        let m = try await Self.paired().model
        m.open("s-3")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        try await Self.control("/lose?t=send&done=0")
        m.drafts["s-3"] = "Go on"
        await m.send()
        if how == "changed" { m.drafts["s-3"] = "Go on, but slowly" } else { m.close("s-3") }
        try await Self.eventually(10, "asked") { m.isDoubtful("s-3") }
        if how == "closed" { m.open("s-3") }
        try await Self.eventually(5, "said so") { m.composerError == AppModel.doubt }
        #expect(m.drafts["s-3"]?.hasPrefix("Go on") == true && Self.said("Go on", m) == 0)
        #expect(try await Self.sends().count == 1)
        m.suspend()
    }

    /// Sent again by hand and refused: the refusal is said, and that it may have been sent before still is, too.
    @Test func aRefusalDoesNotCoverTheDoubt() async throws {
        let m = try await Self.paired(repeats: false).model
        m.open("s-3")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        try await Self.control("/lose?t=send&done=0")
        m.drafts["s-3"] = "Go on"
        await m.send()
        try await Self.eventually(8, "said") { m.composerError == AppModel.doubt && m.returning.isEmpty && m.conversation?.live == true }
        try await Self.control("/fail?t=send&message=Not%20now.")
        await m.send()
        #expect(m.composerError == "Not now. " + AppModel.doubt && m.drafts["s-3"] == "Go on")
        await m.send()
        #expect(m.composerError == nil && m.drafts["s-3"] == "" && m.doubts.isEmpty)
        m.suspend()
    }

    @Test func aMessageThatDidNotArriveStaysAfterAWhile() async throws {
        let h = try await Self.paired(repeats: false)
        let m = h.model
        m.open("s-3")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        // The same words were said before: that copy doesn't count.
        m.drafts["s-3"] = "Go on"
        await m.send()
        try await Self.eventually(15, "idle") { m.conversation?.state?.status == .idle && Self.said("Go on", m) == 1 }
        try await Self.control("/lose?t=send&done=0")
        m.drafts["s-3"] = "Go on"
        await m.send()
        try await Self.eventually(10, "said so") { m.composerError?.contains("may not have been sent") == true }
        #expect(m.drafts["s-3"] == "Go on")
        #expect(try await Self.sends().count == 2)
        // Sending it again is the person's choice, and works, but not with a tap from before this was said.
        #expect(!m.confirming && m.returning == ["s-3"])
        try await Self.eventually(3, "read") { m.returning.isEmpty }
        await m.send()
        #expect(m.drafts["s-3"] == "" && m.composerError == nil)
        try await Self.eventually(5, "there") { Self.said("Go on", m) == 2 }
        m.suspend()
    }

    // MARK: The Keychain

    @Test func aPairingThatCantBeSavedSaysSo() async throws {
        let h = try await Self.harness(tokens: TroubledTokens(failSaves: true))
        await h.model.pair(with: Self.code())
        guard case .failed(let failure) = h.model.pairing else { Issue.record("still \(h.model.pairing)"); return }
        #expect(failure.kind == .other && failure.message.contains("Keychain"))
        #expect(h.model.current == nil && h.model.computers.isEmpty)
    }

    @Test func aLockedPhoneKeepsItsPairing() async throws {
        let tokens = TroubledTokens()
        let h = try await Self.harness(tokens: tokens)
        let m = h.model
        await m.pair(with: Self.code())
        try await Self.eventually(5, "sessions") { m.sessions != nil }
        m.suspend()
        tokens.failReads = true
        m.reconnectNow()
        try await Self.eventually(5, "retrying") { if case .reconnecting = m.link { true } else { m.current == nil } }
        #expect(m.current?.id == "c-1" && m.computers.count == 1 && m.notice == nil)
        #expect(m.linkNote?.contains("Unlock") == true)
        // Unlocked: the same pairing works on.
        tokens.failReads = false
        try await Self.eventually(5, "back") { m.link == .connected }
        #expect(m.linkNote == nil)
        m.suspend()
    }

    // MARK: Away for a while

    @Test func oneFailedTryAfterALongTimeAwayIsNotOffline() async throws {
        let h = try await Self.paired(1)
        let m = h.model
        try await Self.control("/down")
        try await Self.eventually(3, "reconnecting") { if case .reconnecting = m.link { true } else { false } }
        m.suspend()
        try await Task.sleep(for: .milliseconds(1300))
        m.reconnectNow()
        try await Self.eventually(3, "the first failure") { m.link == .reconnecting(attempt: 1) || m.link == .offline }
        #expect(m.link == .reconnecting(attempt: 1))
        // Still unreachable: Offline after its usual time.
        try await Self.eventually(5, "offline") { m.link == .offline }
        m.suspend()
    }

    // MARK: OPM Desktop restarts: new ids

    @Test func afterARestartTheOldSessionIsClosedAndItsMessageKept() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.drafts["s-4"] = "By month, not by day"
        m.open("s-3")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        m.drafts["s-3"] = "Add an install section"
        try await Self.control("/restart")
        try await Self.eventually(10, "closed") { m.closed.contains { $0.session == "s-3" } }
        #expect(m.conversation == nil)
        #expect(m.closed.first?.title == "Write the README" && m.closed.first?.unsent == "Add an install section")
        #expect(m.closed.first?.maybeSent == false)
        // What was typed in a session that wasn't open isn't lost either.
        #expect(m.closed.contains { $0.title == "Group photos by month" && $0.unsent == "By month, not by day" })
        #expect(m.closed.count == 2 && m.drafts["s-3"] == nil && m.drafts["s-4"] == nil)
        // The list has the new ids, and they work.
        try await Self.eventually(5, "the new list") { m.sessions?.contains { $0.id == "s-3-r1" } == true }
        m.open("s-3-r1")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        for c in m.closed { m.dismissClosed(c.id) }
        #expect(m.closed.isEmpty)
        m.suspend()
    }

    @Test func aMessageLostInARestartMayHaveBeenSent() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.open("s-3")
        try await Self.eventually(5, "snapshot") { m.conversation?.isLoaded == true }
        try await Self.control("/lose?t=send&done=0")
        m.drafts["s-3"] = "Add an install section"
        await m.send()
        try await Self.control("/restart")
        try await Self.eventually(10, "closed") { m.closed.first?.session == "s-3" }
        #expect(m.closed.first?.unsent == "Add an install section" && m.closed.first?.maybeSent == true)
        m.suspend()
    }

    // MARK: Demo (criterion 7)

    @Test func pairingFromTheDemoLeavesNothingOfItBehind() async throws {
        let h = try await Self.harness()
        let m = h.model
        m.startDemo()
        try await Self.eventually(5, "demo sessions") { m.sessions?.count == DemoData.sessions.count }
        m.open(DemoData.liveID)
        m.drafts[DemoData.liveID] = "Typed in the demo"
        await m.pair(with: Self.code())
        try await Self.eventually(5, "real sessions") { m.sessions?.contains { $0.id == "s-1" } == true }
        #expect(!m.isDemo && m.drafts.isEmpty && m.conversation == nil)
        // After a drop, and after the background, it is still the real computer.
        for away in [false, true] {
            if away { m.suspend(); m.reconnectNow() } else { try await Self.control("/drop") }
            try await Self.eventually(5, "lost") { m.link != .connected }
            try await Self.eventually(5, "back") { m.link == .connected }
            await m.loadSessions()
            #expect(m.sessions?.contains { $0.id == "s-1" } == true)
            #expect(m.sessions?.contains { $0.id.hasPrefix("demo") } == false)
        }
        m.suspend()
    }

    @Test func switchingFromTheDemoToAPairedComputerConnectsToIt() async throws {
        let h = try await Self.paired()
        let m = h.model
        m.startDemo()
        try await Self.eventually(5, "demo sessions") { m.sessions?.contains { $0.id == DemoData.liveID } == true }
        m.drafts[DemoData.liveID] = "Typed in the demo"
        m.switchTo("c-1")
        #expect(!m.isDemo && m.sessions == nil && m.drafts.isEmpty)
        try await Self.eventually(5, "the real sessions") { m.sessions != nil && m.link == .connected }
        #expect(m.sessions?.contains { $0.id == "s-1" } == true)
        m.suspend()
    }

    @Test func theDemoRunsWithNoNetwork() async throws {
        let m = AppModel(factory: UnreachableFactory(), tokens: MemoryTokens(), defaults: UserDefaults(suiteName: "opm-demo-\(UUID())")!)
        m.startDemo()
        #expect(m.isDemo)
        try await Self.eventually(5, "demo sessions") { m.sessions?.count == DemoData.sessions.count && m.link == .connected }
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

/// A Keychain that refuses, as on a locked phone.
final class TroubledTokens: TokenStore, @unchecked Sendable {
    private let store = MemoryTokens()
    private let lock = NSLock()
    private let failSaves: Bool
    private var readsFail = false

    init(failSaves: Bool = false) { self.failSaves = failSaves }

    var failReads: Bool {
        get { lock.withLock { readsFail } }
        set { lock.withLock { readsFail = newValue } }
    }

    func token(for computer: String) throws -> String? {
        if failReads { throw KeychainError(status: errSecInteractionNotAllowed) }
        return store.token(for: computer)
    }

    func save(_ token: String, for computer: String) throws {
        if failSaves { throw KeychainError(status: errSecNotAvailable) }
        try store.save(token, for: computer)
    }

    func remove(for computer: String) { store.remove(for: computer) }
    func removeAll() { store.removeAll() }
}

@Suite struct KeychainTests {
    @Test func onlyNotFoundMeansNoToken() throws {
        #expect(try Keychain.token(status: errSecItemNotFound, data: nil) == nil)
        #expect(try Keychain.token(status: errSecSuccess, data: Data("t".utf8)) == "t")
        for status in [errSecInteractionNotAllowed, errSecNotAvailable, errSecAuthFailed] {
            #expect(throws: KeychainError(status: status)) { try Keychain.token(status: status, data: nil) }
        }
    }

    @Test func savingAgainReplacesTheToken() throws {
        let keychain = Keychain(service: "com.frozenpop.opmremote.test.\(UUID().uuidString)")
        defer { keychain.removeAll() }
        #expect(try keychain.token(for: "c") == nil)
        try keychain.save("one", for: "c")
        try keychain.save("two", for: "c")
        #expect(try keychain.token(for: "c") == "two")
        #expect(keychain.accessibility(for: "c") == (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String))
    }
}

@Suite struct LogTests {
    /// What the system log stores says which parts are private.
    @Test func aComputersAddressIsPrivateInTheSystemLog() throws {
        let host = "host-\(UUID().uuidString)"
        let start = Date()
        Log.info("connecting to", address: host)
        let entries = try OSLogStore(scope: .currentProcessIdentifier)
            .getEntries(at: OSLogStore(scope: .currentProcessIdentifier).position(date: start.addingTimeInterval(-1)))
            .compactMap { $0 as? OSLogEntryLog }
            .filter { $0.subsystem == "com.frozenpop.opmremote" && $0.composedMessage.hasPrefix("connecting to") }
        let entry = try #require(entries.last)
        #expect(entry.formatString.contains("private"), "\(entry.formatString)")
        #expect(!entries.contains { $0.formatString.contains(host) })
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
