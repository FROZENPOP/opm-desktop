import Foundation
import Testing
@testable import OPMRemote

/// Criterion 2: live.jsonl applied to snapshot-live.json gives the expected conversation; a gap makes the app watch
/// again; a stale epoch replaces the conversation.
@MainActor @Suite struct ConversationStoreTests {
    static func snapshot(_ name: String = "snapshot-live.json") throws -> Snapshot {
        guard case .snapshot(let s) = Incoming.decode(try Fixtures.data(name)) else { throw ProtocolTests.Failure(name) }
        return s
    }

    static func liveUpdates() throws -> [Update] {
        try String(decoding: try Fixtures.data("live.jsonl"), as: UTF8.self).split(separator: "\n").map { line in
            let obj = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
            let msg = try JSONSerialization.data(withJSONObject: obj?["msg"] ?? [:])
            guard case .update(let u) = Incoming.decode(msg) else { throw ProtocolTests.Failure("update") }
            return u
        }
    }

    struct Expected: Decodable {
        var state: RemoteState
        var items: [RemoteItem]
    }

    static func expected() throws -> Expected {
        try JSONDecoder().decode(Expected.self, from: try Fixtures.data("expected-live.json"))
    }

    @Test func liveAppliedToTheSnapshotGivesTheExpectedConversation() throws {
        let store = ConversationStore(session: "s-1")
        store.apply(try Self.snapshot())
        for u in try Self.liveUpdates() { #expect(store.apply(u) == .applied) }
        let expected = try Self.expected()
        #expect(store.items == expected.items)
        #expect(store.state == expected.state)
        #expect(store.seq == 10)
    }

    @Test func repeatedUpdatesDontDoubleText() throws {
        let store = ConversationStore(session: "s-1")
        store.apply(try Self.snapshot())
        let updates = try Self.liveUpdates()
        for u in updates { store.apply(u) }
        // A reconnect replays some of them: nothing changes.
        for u in updates[3...] { #expect(store.apply(u) == .ignored) }
        #expect(store.items == (try Self.expected()).items)
    }

    @Test func aGapMakesTheAppWatchAgain() throws {
        let store = ConversationStore(session: "s-1")
        store.apply(try Self.snapshot())
        let updates = try Self.liveUpdates()
        for u in updates[0..<4] { store.apply(u) }
        // seq 6 arrives before 5.
        #expect(store.apply(updates[5]) == .rewatch(epoch: "e-1", after: 4))
        #expect(store.seq == 4)
        // The missed updates then come in order and the text is whole.
        for u in updates[4...] { store.apply(u) }
        #expect(store.items == (try Self.expected()).items)
    }

    @Test func aStaleEpochReplacesTheConversation() throws {
        let store = ConversationStore(session: "s-1")
        store.apply(try Self.snapshot())
        for u in try Self.liveUpdates() { store.apply(u) }
        // An update numbered under another epoch: start over.
        let other = Update(session: "s-1", epoch: "e-2", seq: 11, ops: [.drop(id: "i-1")])
        #expect(store.apply(other) == .rewatch(epoch: nil, after: nil))
        #expect(store.rows.count == 6)
        // The fresh snapshot replaces everything we had.
        let fresh = Snapshot(session: "s-1", epoch: "e-2", seq: 3,
                             state: RemoteState(title: "Fix the wind chill formula", folder: "weather-cli", status: .idle),
                             items: [.text(id: "x-1", markdown: "Fresh start")], more: true, dialogs: [])
        store.apply(fresh)
        #expect(store.items == [.text(id: "x-1", markdown: "Fresh start")])
        #expect(store.epoch == "e-2" && store.seq == 3 && store.more)
        #expect(store.apply(Update(session: "s-1", epoch: "e-2", seq: 4, ops: [.append(id: "x-1", text: "!")])) == .applied)
        #expect(store.items == [.text(id: "x-1", markdown: "Fresh start!")])
    }

    @Test func otherSessionsAndUpdatesBeforeTheSnapshotAreIgnored() throws {
        let store = ConversationStore(session: "s-1")
        #expect(store.apply(Update(session: "s-1", epoch: "e-1", seq: 1, ops: [])) == .ignored)
        store.apply(try Self.snapshot())
        #expect(store.apply(Update(session: "s-9", epoch: "e-1", seq: 1, ops: [])) == .ignored)
        store.apply(try Self.snapshot("snapshot-approval.json"))
        #expect(store.epoch == "e-1")
    }

    @Test func opsDropDialogsHistoryAndLongOutput() throws {
        let store = ConversationStore(session: "s-2")
        store.apply(try Self.snapshot("snapshot-approval.json"))
        #expect(store.dialogs.count == 1)
        store.apply(Update(session: "s-2", epoch: "e-2", seq: 1, ops: [
            .dialogGone(id: "d-1"),
            .drop(id: "j-2"),
            .put(.tool(.init(id: "t", name: "bash", title: "yes", state: "running"))),
            .append(id: "t", text: String(repeating: "y\n", count: 5_000)),
            .append(id: "nobody", text: "lost"),
            .dialog(.confirm(id: "d-2", title: "Sure?", message: "Yes"))
        ]))
        #expect(store.dialogs.map(\.id) == ["d-2"])
        #expect(store.rows.map(\.id) == ["j-1", "j-3", "t"])
        guard case .tool(let tool) = store.rows[2].item else { Issue.record("tool"); return }
        #expect(tool.output?.count == Remote.Limits.outputChars)
        store.prepend([.user(id: "old", text: "Earlier", images: []), .user(id: "j-1", text: "dup", images: [])], more: false)
        #expect(store.rows.map(\.id) == ["old", "j-1", "j-3", "t"])
        #expect(!store.more)
        // Indexes are right after a prepend.
        store.apply(Update(session: "s-2", epoch: "e-2", seq: 2, ops: [.append(id: "j-3", text: " Done.")]))
        #expect(store.rows[2].item == .text(id: "j-3", markdown: "The command and its tests are written. I’d like to run them. Done."))
    }

    @Test func endedMarksTheSession() throws {
        let store = ConversationStore(session: "s-1")
        store.apply(try Self.snapshot())
        store.markEnded(nil)
        #expect(store.ended != nil && store.state?.status == .exited)
    }
}
