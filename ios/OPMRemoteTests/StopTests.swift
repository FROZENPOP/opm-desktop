import Foundation
import Testing
@testable import OPMRemote

/// A stop that is cut off: by leaving the computer, or by a link that drops before the answer, the only one to hold
/// what was still waiting.
extension AppModelTests {
    /// g-chain open, with two messages waiting that stay in the queue until it is stopped, and one half typed.
    private static func waiting() async throws -> AppModel {
        let h = try await harness()
        try await control("/scene?v=subagents")
        let m = h.model
        await m.pair(with: code())
        try await eventually(5, "sessions") { m.sessions != nil && m.isConnected }
        try await control("/hold?session=g-chain")
        try await open(m)
        for (text, mode) in [("Use metres", AppModel.BusyMode.steer), ("Then the docs", .queue)] {
            m.drafts["g-chain"] = text
            await m.send(mode)
            try await eventually(5, "it waits") { m.conversation.map { Baseline.queued(text, $0) } == 1 }
        }
        m.drafts["g-chain"] = "typed"
        return m
    }

    private static func open(_ m: AppModel) async throws {
        m.open("g-chain")
        try await eventually(8, "open") { m.conversation?.live == true && m.conversation?.isLoaded == true }
    }

    private static let both = "Use metres\n\nThen the docs\n\ntyped"

    // MARK: Leaving

    /// Every way to another computer and back, with the stop's answer still out: Send and Stop work again.
    @Test(arguments: ["pair again", "demo and back", "removed by the computer", "removed here"])
    func leavingWhileAStopIsOnItsWayBlocksNothing(_ way: String) async throws {
        let m = try await Self.waiting()
        try await Self.control("/slow?t=stop&ms=1500")
        let stop = Task { await m.stop() }
        try await Self.eventually(3, "on its way") { m.returning.contains("g-chain") }
        try await Task.sleep(for: .milliseconds(100))
        switch way {
        case "demo and back":
            m.startDemo()
            #expect(m.returning.isEmpty)
            try await Self.eventually(5, "the demo") { m.isConnected && m.sessions != nil }
            m.exitDemo()
        case "removed by the computer":
            try await Self.control("/close?code=4002")
            try await Self.eventually(5, "forgotten") { m.current == nil }
        case "removed here":
            m.remove("c-1")
        default: break
        }
        if way != "demo and back" { await m.pair(with: Self.code()) }
        try await Self.eventually(8, "back") { m.isConnected && m.sessions?.contains { $0.id == "g-chain" } == true }
        await stop.value
        #expect(m.returning.isEmpty)
        try await Self.open(m)
        // The stop did reach the computer: what it took comes back here too. Out of the demo, what was typed is gone.
        let back = way == "demo and back" ? "Use metres\n\nThen the docs" : Self.both
        try await Self.eventually(10, "given back") { m.drafts["g-chain"] == back }
        try await Self.eventually(3, "Send works") { m.returning.isEmpty }
        await m.send()
        #expect(m.drafts["g-chain"] == "")
        #expect(try await Self.sent("send").count == 3)
        await m.stop()
        #expect(try await Self.sent("stop").count == 2)
        m.suspend()
    }

    /// The other ways out keep the computer, and end the wait by themselves.
    @Test(arguments: ["deleted", "newer version"])
    func aStopThatCantBeAnsweredEndsByItself(_ way: String) async throws {
        let m = try await Self.waiting()
        try await Self.control("/slow?t=stop&ms=600")
        let stop = Task { await m.stop() }
        try await Task.sleep(for: .milliseconds(200))
        if way == "deleted" {
            try await Self.control("/remove?session=g-chain")
        } else {
            try await Self.control("/protocol?v=2")
            try await Self.control("/drop")
        }
        await stop.value
        try await Self.eventually(5, "free") { m.returning.isEmpty }
        if way == "deleted" {
            try await Self.eventually(5, "said on the list") { m.closed.first?.unsent == Self.both && m.closed.first?.maybeSent == true }
            #expect(m.closed.count == 1 && m.drafts["g-chain"] == nil)
        }
        m.suspend()
    }

    // MARK: A lost answer

    /// `late`: the phone is back before the computer gets to the stop, and sees the messages still waiting at first.
    @Test(arguments: ["background", "dropped", "late"])
    func aStopWhoseAnswerIsLostGivesBackWhatWaitedOnce(_ way: String) async throws {
        let m = try await Self.waiting()
        try await Self.control(way == "dropped" ? "/lose?t=stop&done=1" : "/slow?t=stop&ms=\(way == "late" ? 3000 : 300)")
        let stop = Task { await m.stop() }
        try await Task.sleep(for: .milliseconds(150))
        if way == "background" {
            m.suspend()
            try await Task.sleep(for: .milliseconds(500))
            m.reconnectNow()
        } else if way == "late" {
            try await Self.control("/drop")
        }
        await stop.value
        if way == "late" {
            try await Self.eventually(3, "back, and they still wait") { m.isConnected && m.conversation?.live == true }
            #expect(m.drafts["g-chain"] == "typed" && m.conversation.map { Baseline.queue($0).count } == 2)
        }
        try await Self.eventually(12, "given back") { m.drafts["g-chain"] == Self.both }
        #expect(m.composerError?.contains("is back in the message box") == true)
        // The tap that was meant for what was typed doesn't send them.
        await m.send()
        #expect(m.drafts["g-chain"] == Self.both)
        // Not a second time, however often the link drops.
        try await Self.control("/drop")
        try await Self.eventually(5, "lost") { !m.isConnected }
        try await Self.eventually(5, "back") { m.isConnected && m.conversation?.live == true }
        try await Task.sleep(for: .seconds(4))
        #expect(m.drafts["g-chain"] == Self.both)
        #expect(try await Self.sent("send").count == 2, "nothing went out by itself")
        #expect(try await Self.sent("stop").count == 1)
        m.suspend()
    }

    /// Failed, it can be tapped again at once, though Send still waits a moment.
    @Test func aFailedStopCanBeTriedAgainAtOnce() async throws {
        let m = try await Self.waiting()
        try await Self.control("/fail?t=stop")
        await m.stop()
        #expect(m.composerError == "Pi stopped responding. Try again in a moment.")
        #expect(m.stopping.isEmpty && m.returning == ["g-chain"])
        try await Self.control("/slow?t=stop&ms=1500")
        let again = Task { await m.stop() }
        try await Self.eventually(1, "on its way") { m.stopping == ["g-chain"] }
        // Longer than the first one's wait: that one doesn't let go of Send under the second.
        try await Task.sleep(for: .milliseconds(1200))
        #expect(m.stopping == ["g-chain"] && m.returning == ["g-chain"])
        await again.value
        #expect(m.stopping.isEmpty && m.drafts["g-chain"] == Self.both)
        #expect(try await Self.sent("stop").count == 2)
        try await Self.eventually(3, "Send works") { m.returning.isEmpty }
        m.suspend()
    }

    /// From the list, with the answer lost: said there, and what the phone saw waiting comes back when it is opened.
    @Test func aStopFromTheListWhoseAnswerIsLostUsesTheQueueThePhoneKnows() async throws {
        let m = try await Self.waiting()
        m.close("g-chain")
        let session = try #require(m.sessions?.first { $0.id == "g-chain" })
        try await Self.control("/lose?t=stop&done=1")
        await m.stop(session)
        #expect(m.listNote?.text == "Not sure that worked. The list will show it when you’re connected again. Messages that were waiting may be lost.")
        #expect(m.drafts["g-chain"] == "typed")
        try await Self.eventually(5, "back") { m.isConnected }
        try await Self.open(m)
        try await Self.eventually(8, "given back") { m.drafts["g-chain"] == Self.both }
        #expect(try await Self.sent("send").count == 2)
        #expect(try await Self.sent("stop").count == 1)
        m.suspend()
    }

    @Test func aStopThatNeverReachedTheComputerLeavesTheQueueThere() async throws {
        let m = try await Self.waiting()
        try await Self.control("/lose?t=stop&done=0")
        await m.stop()
        try await Self.eventually(5, "back") { m.isConnected && m.conversation?.live == true }
        try await Task.sleep(for: .seconds(4))
        #expect(m.drafts["g-chain"] == "typed" && m.conversation.map { Baseline.queue($0).count } == 2)
        // The next one brings them, once.
        await m.stop()
        #expect(m.drafts["g-chain"] == Self.both)
        try await Task.sleep(for: .seconds(4))
        #expect(m.drafts["g-chain"] == Self.both)
        m.suspend()
    }

    /// OPM Desktop started again: nobody can say where they went.
    @Test func whatWaitedInASessionThatIsGoneIsSaidOnTheList() async throws {
        let m = try await Self.waiting()
        try await Self.control("/slow?t=stop&ms=3000")
        let stop = Task { await m.stop() }
        try await Task.sleep(for: .milliseconds(150))
        m.close("g-chain")
        try await Self.control("/restart")
        await stop.value
        try await Self.eventually(8, "said on the list") { !m.closed.isEmpty }
        #expect(m.closed.map(\.unsent) == [Self.both] && m.closed.first?.maybeSent == true)
        #expect(m.closed.first?.title == "Plan the move to Node 24")
        m.suspend()
    }
}

/// What is missing after a stop, from what the conversation shows.
@MainActor @Suite struct HeldQueueTests {
    private func store(_ said: [(String, String)], steering: [String] = [], followUp: [String] = [], epoch: String = "e", more: Bool = false) -> ConversationStore {
        let s = ConversationStore(session: "s")
        s.apply(Snapshot(session: "s", epoch: epoch, seq: 0,
                         state: .init(title: "t", folder: "f", status: .running, queue: .init(steering: steering, followUp: followUp)),
                         items: said.map { .user(id: $0.0, text: $0.1, images: []) }, more: more, dialogs: []))
        return s
    }

    private func held(_ store: ConversationStore) -> HeldQueue {
        var h = HeldQueue(computer: "c", title: "t")
        h.note(store)
        return h
    }

    @Test func onlyWhatIsNowhereIsMissing() {
        let h = held(store([("1", "go on")], steering: ["go on", "a"], followUp: ["b", "a"]))
        #expect(h.texts == ["go on", "a", "b", "a"])
        #expect(h.missing(in: store([("1", "go on")])) == ["go on", "a", "b", "a"], "the old copy doesn't count")
        #expect(h.missing(in: store([("1", "go on"), ("2", "go on")], followUp: ["b"])) == ["a", "a"])
        #expect(h.missing(in: store([("1", "go on"), ("2", " a\n")])) == ["go on", "b", "a"], "one of two alike")
        #expect(h.isWaiting(in: store([], followUp: ["b"])) && !h.isWaiting(in: store([])))
    }

    @Test func oneThatGotInWhileTheStopWasOnItsWayIsHeldToo() {
        var h = held(store([], steering: ["a"]))
        h.note(store([("1", "a")], steering: ["b"]))
        #expect(h.texts == ["a", "b"])
        #expect(h.missing(in: store([("1", "a")])) == ["b"])
        h.remove(["b"])
        #expect(h.missing(in: store([("1", "a")])).isEmpty)
    }

    @Test func oneThatSteersIsHeldBeforeWhatWasQueuedEarlier() {
        var h = held(store([], followUp: ["later"]))
        h.note(store([], steering: ["now"], followUp: ["later"]))
        h.add("too", steers: true)
        #expect(h.texts == ["now", "too", "later"])
        h.remove(["now"])
        h.add("last", steers: true)
        #expect(h.texts == ["too", "last", "later"])
    }

    /// After a new start of the session, ids say nothing and copies are counted.
    @Test func aNewEpochAndACutConversation() {
        let h = held(store([("1", "a")], steering: ["a"]))
        #expect(h.missing(in: store([("9", "a")], epoch: "e2")) == ["a"])
        #expect(h.missing(in: store([("8", "a"), ("9", "a")], epoch: "e2")).isEmpty)
        #expect(h.isSure(in: store([("9", "a")], epoch: "e2")))
        #expect(h.isSure(in: store([("1", "a"), ("5", "x")], more: true)))
        // What came in between may not be loaded.
        #expect(!h.isSure(in: store([("5", "x")], more: true)))
        #expect(!h.isSure(in: store([("1", "a")], epoch: "e2", more: true)))
    }
}
