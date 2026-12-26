import Foundation
import Testing
@testable import OPMRemote

/// Archive, delete, rename and stop from the list, against test/fake-remote; and what may be offered.
@MainActor extension AppModelTests {
    /// Paired with one of test/fake-remote/scenes.mjs.
    private static func scene(_ name: String) async throws -> Harness {
        let h = try await harness()
        try await control("/scene?v=\(name)")
        await h.model.pair(with: code())
        try await eventually(5, "sessions") { h.model.sessions != nil && h.model.isConnected }
        return h
    }

    private static func one(_ h: Harness, _ id: String) throws -> RemoteSession { try #require(h.model.shownSessions?.first { $0.id == id }) }

    // MARK: What is offered

    @Test func everyKindOfRowOffersWhatItMay() {
        func row(_ status: RemoteStatus, waiting: Int = 0, archived: Bool? = nil) -> RemoteSession {
            RemoteSession(id: "s", title: "T", folder: "f", updatedAt: 0, open: true, status: status, waiting: waiting, archived: archived)
        }
        let all: Set<String> = ["manage", "subagents"]
        let quiet = SessionActions(row(.idle), features: all, connected: true)
        #expect(quiet.swipe == [.archive, .delete] && quiet.menu == [.rename, .archive, .delete] && quiet.fullSwipe)
        for busy in [row(.running), row(.compacting), row(.retrying), row(.idle, waiting: 1), row(.running, archived: true)] {
            let a = SessionActions(busy, features: all, connected: true)
            #expect(a.swipe == [.stop] && a.menu == [.stop, .rename] && !a.fullSwipe)
        }
        let put = SessionActions(row(.idle, archived: true), features: all, connected: true)
        #expect(put.swipe == [.unarchive, .delete] && put.menu == [.rename, .unarchive, .delete] && put.fullSwipe)
        // An older computer can only stop, and out of touch there is nothing.
        #expect(SessionActions(row(.idle), features: [], connected: true).menu.isEmpty)
        let old = SessionActions(row(.running), features: ["subagents"], connected: true)
        #expect(old.swipe == [.stop] && old.menu == [.stop])
        for r in [row(.idle), row(.running), row(.idle, archived: true)] {
            let none = SessionActions(r, features: all, connected: false)
            #expect(none.swipe.isEmpty && none.menu.isEmpty && !none.fullSwipe)
        }
    }

    @Test func theTrashIsCalledWhatItIsCalledThere() {
        #expect(Trash.explanation("windows", on: "DESKTOP-7F3K2Q") == "It moves to the Recycle Bin on DESKTOP-7F3K2Q.")
        #expect(Trash.explanation("mac", on: "Studio Mac") == "It moves to the Trash on Studio Mac.")
        #expect(Trash.explanation("linux", on: "box") == "It moves to the trash on box.")
        func said(_ code: String, _ message: String, _ action: SessionActions.Action = .delete, _ platform: String = "mac") -> String {
            AppModel.refusal(RemoteError.server(code: RemoteErrorCode(rawValue: code), message: message), action, "Write the README", platform: platform)
        }
        #expect(said("busy", "x", .archive) == "“Write the README” is working again. Stop it first.")
        #expect(said("not-found", "x") == "“Write the README” is no longer on the computer.")
        #expect(said("failed", "The session couldn't be moved to the Trash: no") == "Couldn’t move it to the Trash. Nothing was deleted.")
        #expect(said("failed", "The session couldn't be moved to the Recycle Bin: no", .delete, "windows") == "Couldn’t move it to the Recycle Bin. Nothing was deleted.")
        #expect(said("failed", "Send a message first.", .archive) == "Send a message first.")
        #expect(AppModel.refusal(RemoteError.disconnected, .delete, "T", platform: "mac").hasPrefix("Not sure that worked."))
    }

    // MARK: Archive

    @Test func archivingGoesAtOnceAndUndoBringsItBack() async throws {
        let h = try await Self.scene("managed")
        let m = h.model
        try await Self.control("/slow?t=archive&ms=600")
        m.archive(try Self.one(h, "s-3"))
        #expect(try Self.one(h, "s-3").isArchived, "before the computer has answered")
        #expect(m.sessions?.first { $0.id == "s-3" }?.isArchived == false)
        #expect(m.listNote?.text == "Archived “Write the README”" && m.listNote?.undo == "s-3")
        // Undo while the first one is still on its way: after it, not beside it.
        m.undoArchive("s-3")
        #expect(try Self.one(h, "s-3").isArchived == false && m.listNote == nil)
        try await Self.eventually(5, "unarchive") { m.moving.isEmpty && m.archiving.isEmpty }
        #expect(try await Self.sent("archive").count == 1)
        #expect(try await Self.sent("unarchive").count == 1)
        #expect(try Self.one(h, "s-3").isArchived == false)
        m.suspend()
    }

    @Test func aRefusedArchiveBringsTheRowBackAndSaysWhy() async throws {
        let h = try await Self.scene("managed")
        let m = h.model
        try await Self.control("/fail?t=archive&code=busy&message=x")
        m.archive(try Self.one(h, "s-3"))
        #expect(try Self.one(h, "s-3").isArchived)
        try await Self.eventually(5, "refusal") { m.listNote?.undo == nil && m.listNote != nil }
        #expect(m.listNote?.text == "“Write the README” is working again. Stop it first.")
        #expect(try Self.one(h, "s-3").isArchived == false)
        m.suspend()
    }

    /// Done there or not, an answer that got lost is said, the list decides, and nothing is asked twice.
    @Test(arguments: ["archive", "unarchive", "rename", "delete"], [true, false])
    func aLostAnswerSaysSoAndTheListDecides(_ what: String, _ done: Bool) async throws {
        let h = try await Self.scene("managed")
        let m = h.model
        let id = what == "unarchive" ? "a-1" : "s-3"
        let session = try Self.one(h, id)
        try await Self.control("/lose?t=\(what)&done=\(done ? 1 : 0)")
        switch what {
        case "archive": m.archive(session)
        case "unarchive": m.unarchive(session)
        case "rename": await m.rename(session, to: "New name")
        default: await m.delete(session)
        }
        try await Self.eventually(5, "the note") { m.listNote?.text.hasPrefix("Not sure that worked.") == true }
        try await Self.eventually(10, "connected again") { m.isConnected && m.moving.isEmpty && m.deleting.isEmpty }
        try await Self.eventually(5, "the computer's list") {
            let now = m.shownSessions?.first { $0.id == id }
            return switch what {
            case "archive": now?.isArchived == done
            case "unarchive": now?.isArchived == !done
            case "rename": now?.title == (done ? "New name" : session.title)
            default: (now == nil) == done
            }
        }
        #expect(try await Self.sent(what).count == 1)
        m.suspend()
    }

    // MARK: Delete, rename, stop

    @Test func aRowStaysUntilTheComputerHasDeletedIt() async throws {
        let h = try await Self.scene("managed")
        let m = h.model
        m.drafts["s-3"] = "half a thought"
        try await Self.control("/slow?t=delete&ms=500")
        let session = try Self.one(h, "s-3")
        let task = Task { await m.delete(session) }
        try await Self.eventually(2, "deleting") { m.deleting == ["s-3"] }
        #expect(m.shownSessions?.contains { $0.id == "s-3" } == true)
        #expect(m.actions(for: session).menu.isEmpty, "nothing more can be asked of it")
        await task.value
        #expect(m.shownSessions?.contains { $0.id == "s-3" } == false && m.deleting.isEmpty)
        #expect(m.listNote == nil && m.closed.isEmpty && m.drafts["s-3"] == nil)
        m.suspend()
    }

    @Test func aDeleteTheComputerCantDoChangesNothing() async throws {
        let h = try await Self.scene("shop")
        let m = h.model
        try await Self.control("/fail?t=delete&message=The%20session%20couldn't%20be%20moved%20to%20the%20Recycle%20Bin%3A%20no%20space")
        await m.delete(try Self.one(h, "w-2"))
        #expect(m.listNote?.text == "Couldn’t move it to the Recycle Bin. Nothing was deleted.")
        #expect(m.shownSessions?.contains { $0.id == "w-2" } == true && m.deleting.isEmpty)
        m.suspend()
    }

    @Test func aNameTooLongForTheComputerIsCutAsItIsSent() async throws {
        let h = try await Self.scene("managed")
        await h.model.rename(try Self.one(h, "s-3"), to: String(repeating: "long name ", count: 21))
        let sent = try #require(try await Self.sent("rename").first?["name"] as? String)
        #expect(sent == String(repeating: "long name ", count: 20).trimmingCharacters(in: .whitespaces))
        h.model.suspend()
    }

    @Test func renamingTrimsAndSkipsWhatChangesNothing() async throws {
        let h = try await Self.scene("managed")
        let m = h.model
        let s = try Self.one(h, "s-3")
        await m.rename(s, to: "   ")
        await m.rename(s, to: " Write the README ")
        #expect(try await Self.sent("rename").isEmpty)
        await m.rename(s, to: "  Rewrite the README ")
        #expect(try await Self.sent("rename").first?["name"] as? String == "Rewrite the README")
        // Too long a name is cut here too, never in the middle of a character, and doesn't end in a space.
        #expect(AppModel.cut(String(repeating: "a", count: 200)).count == 200)
        #expect(AppModel.cut(String(repeating: "a", count: 199) + "👩‍💻b") == String(repeating: "a", count: 199))
        try await Self.eventually(3, "the new name") { m.shownSessions?.first { $0.id == "s-3" }?.title == "Rewrite the README" }
        m.suspend()
    }

    /// F1: from the list and from the conversation, before what was typed, one blank line between.
    @Test(arguments: [false, true]) func aStopGivesBackWhatWasQueued(_ fromTheList: Bool) async throws {
        let h = try await Self.scene("managed")
        let m = h.model
        m.open("s-1")
        try await Self.eventually(5, "loaded") { m.conversation?.live == true && m.conversation?.isLoaded == true }
        for (text, mode) in [("Use metres", AppModel.BusyMode.steer), ("Then update the docs", .queue)] {
            m.drafts["s-1"] = text
            await m.send(mode)
        }
        m.drafts["s-1"] = "and a draft"
        if fromTheList {
            m.close("s-1")
            await m.stop(try Self.one(h, "s-1"))
        } else {
            await m.stop()
        }
        #expect(m.drafts["s-1"] == "Use metres\n\nThen update the docs\n\nand a draft")
        try await Self.eventually(3, "stopped") { m.sessions?.first { $0.id == "s-1" }?.ended == "stopped" }
        // Nothing more queued: the draft stays as it is.
        m.giveBack([], to: "s-1", all: true)
        #expect(m.drafts["s-1"]?.hasSuffix("and a draft") == true)
        m.suspend()
    }

    /// Send comes where Stop was: what a stop puts back is never sent by a tap that was already on its way.
    @Test func whatCameBackIsNotSentByTheNextTap() async throws {
        let h = try await Self.scene("subagents")
        let m = h.model
        _ = try await Self.control("/hold?session=g-chain")
        m.open("g-chain")
        try await Self.eventually(5, "loaded") { m.conversation?.live == true && m.conversation?.isLoaded == true }
        m.drafts["g-chain"] = "Use metres"
        await m.send(.steer)
        #expect(m.drafts["g-chain"] == "")
        _ = try await Self.control("/slow?t=stop&ms=300")
        m.drafts["g-chain"] = "typed"
        let stop = Task { await m.stop() }
        try await Task.sleep(for: .milliseconds(100))
        await m.send() // the stop is on its way
        await m.stop() // and a second one asks nothing
        await stop.value
        #expect(m.drafts["g-chain"] == "Use metres\n\ntyped")
        await m.send() // the second half of a double tap
        #expect(m.drafts["g-chain"] == "Use metres\n\ntyped")
        #expect(try await Self.sent("send").count == 1)
        #expect(try await Self.sent("stop").count == 1)
        // A moment later it sends what is in the box, all of it in sight.
        try await Self.eventually(3, "Send works again") { m.returning.isEmpty }
        await m.send()
        #expect(try await Self.sent("send").last?["text"] as? String == "Use metres\n\ntyped")
        #expect(m.drafts["g-chain"] == "")
        m.suspend()
    }

    /// Stopped while a message was being sent: the message leaves the box, what came back stays.
    @Test func aMessageBeingSentIsNotLeftBehindWhatCameBack() async throws {
        let h = try await Self.scene("subagents")
        let m = h.model
        _ = try await Self.control("/hold?session=g-chain")
        m.open("g-chain")
        try await Self.eventually(5, "loaded") { m.conversation?.live == true && m.conversation?.isLoaded == true }
        _ = try await Self.control("/slow?t=send&ms=400")
        m.drafts["g-chain"] = "on its way"
        let send = Task { await m.send(.steer) }
        try await Task.sleep(for: .milliseconds(100))
        m.giveBack(["Use metres"], to: "g-chain", all: true)
        await send.value
        #expect(m.drafts["g-chain"] == "Use metres")
        m.suspend()
    }

    // MARK: The way back in

    @Test func onlyTheSessionLastLeftIsThereToGoBackTo() async throws {
        let h = try await Self.scene("managed")
        let m = h.model
        #expect(m.backTo == nil && !m.shouldPeek(), "nothing yet")
        m.open("s-3")
        m.close("s-3")
        #expect(m.backTo?.id == "s-3")
        #expect([m.shouldPeek(), m.shouldPeek(), m.shouldPeek(), m.shouldPeek()] == [true, true, true, false])
        m.archive(try Self.one(h, "s-3"))
        #expect(m.backTo == nil, "it was put away")
        m.undoArchive("s-3")
        #expect(m.backTo?.id == "s-3")
        try await Self.eventually(5, "settled") { m.moving.isEmpty && m.archiving.isEmpty }
        await m.delete(try Self.one(h, "s-3"))
        #expect(m.backTo == nil, "it is gone")
        m.suspend()
    }

    // MARK: Ended, and the last word from the computer

    @Test func aSessionThatEndedOpensAgainOnlyWhenAsked() async throws {
        let h = try await Self.scene("managed")
        let m = h.model
        m.open("s-3")
        try await Self.eventually(5, "loaded") { m.conversation?.isLoaded == true }
        m.drafts["s-3"] = "Add an install section"
        try await Self.control("/end?session=s-3")
        try await Self.eventually(5, "ended") { m.conversation?.ended != nil }
        let before = try await Self.sent("watch").count
        try await Self.control("/drop")
        try await Self.eventually(10, "again") { m.link != .connected }
        try await Self.eventually(10, "again") { m.isConnected }
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await Self.sent("watch").count == before && m.conversation?.ended != nil)
        // It can't: the reason, and the way stays.
        try await Self.control("/fail?t=watch")
        m.openAgain()
        #expect(m.conversation?.reopening == true)
        try await Self.eventually(5, "why") { m.conversation?.problem != nil }
        #expect(m.conversation?.ended != nil && m.conversation?.reopening == false)
        m.openAgain()
        try await Self.eventually(5, "open") { m.conversation?.ended == nil && m.conversation?.live == true }
        #expect(m.drafts["s-3"] == "Add an install section")
        m.suspend()
    }

    /// F11: from when something last came, not from when the phone connected.
    @Test func lastConnectedCountsFromTheLastWord() async throws {
        let h = try await Self.scene("managed")
        let m = h.model
        let connected = try #require(m.lastConnected)
        try await Task.sleep(for: .milliseconds(1200))
        #expect(await m.loadSessions())
        try await Self.control("/down")
        try await Self.eventually(5, "lost") { !m.isConnected }
        let last = try #require(m.lastConnected)
        #expect(last.timeIntervalSince(connected) > 1)
        #expect(m.current?.lastConnected == last)
        try await Self.control("/up")
        m.suspend()
    }

    /// F10: the computer's clock may be hours off.
    @Test func aToolCountsFromWhenItBeganThere() async throws {
        let h = try await Self.scene("subagents")
        let m = h.model
        try await Self.control("/clock?ms=7200000")
        for _ in 0..<2 {
            m.open("g-four")
            try await Self.eventually(5, "loaded") { m.conversation?.isLoaded == true }
            let store = try #require(m.conversation)
            guard case .tool(let tool)? = store.rows.last?.item else { Issue.record("no tool"); return }
            let seconds = Date().timeIntervalSince(try #require(store.began(tool)))
            // The scene's clock was set before the computer's was moved, so the two hours show, and nothing else.
            #expect(abs(seconds - 7248) < 8 || abs(seconds - 48) < 8, "\(seconds)")
            m.close("g-four")
        }
        m.suspend()
    }

    // MARK: The demo

    @Test func theDemoManagesAndShowsSubagentsByItself() async throws {
        let h = try await Self.harness()
        let m = h.model
        m.startDemo()
        try await Self.eventually(5, "the demo") { m.sessions != nil && m.isConnected }
        #expect(m.features == ["manage", "subagents"] && m.current?.name == "Demo computer")
        #expect(m.sessions?.contains { $0.isArchived } == true)
        m.archive(try Self.one(h, "demo-3"))
        try await Self.eventually(3, "archived") { m.moving.isEmpty && m.archiving.isEmpty }
        #expect(m.sessions?.first { $0.id == "demo-3" }?.isArchived == true)
        m.undoArchive("demo-3")
        try await Self.eventually(3, "back") { m.moving.isEmpty && m.sessions?.first { $0.id == "demo-3" }?.isArchived == false }
        await m.rename(try Self.one(h, "demo-4"), to: "Sort photos")
        #expect(m.sessions?.first { $0.id == "demo-4" }?.title == "Sort photos")
        await m.delete(try Self.one(h, "demo-4"))
        #expect(m.sessions?.contains { $0.id == "demo-4" } == false && m.listNote == nil)
        // One that works says no, as a real one does.
        await m.delete(try Self.one(h, "demo-1"))
        #expect(m.listNote?.text == "“Fix the wind chill formula” is working again. Stop it first.")

        var states: Set<String> = []
        for (id, item, count) in [("demo-6", "f-3", 4), ("demo-7", "c-3", 3), ("demo-8", "e-5", 3), ("demo-8", "e-8", 2)] {
            m.open(id)
            try await Self.eventually(3, id) { m.conversation?.isLoaded == true }
            for i in 0..<count {
                let d = try await m.subagent(i, of: item, in: id)
                states.insert(d.state)
                #expect(!d.task.isEmpty)
            }
            m.close(id)
        }
        #expect(states == ["waiting", "running", "done", "failed", "stopped", "notRun"])
        await m.stop(try Self.one(h, "demo-6"))
        #expect(m.sessions?.first { $0.id == "demo-6" }?.ended == "stopped")
        m.exitDemo()
    }
}

/// The words of a subagent group (SPEC E), and other small things of this design.
@MainActor struct SubagentWordTests {
    private func one(_ state: String, _ line: String? = nil, kind: String = "scout") -> RemoteSubagent {
        RemoteSubagent(kind: kind, task: "Check how duplicates are detected", state: state, line: line)
    }

    @Test func headings() {
        func h(_ mode: String, _ n: Int) -> String { SubagentWords.heading(.init(mode: mode, list: Array(repeating: one("done"), count: n))) }
        #expect([h("single", 1), h("chain", 1), h("parallel", 4), h("chain", 3)] == ["1 subagent", "1 subagent", "4 subagents", "3 subagents in a row"])
        let chain = RemoteSubagents(mode: "chain", list: [one("done"), one("running"), one("waiting")])
        #expect(SubagentWords.step(chain) == 2)
        // Between two steps, nothing runs for a moment.
        #expect(SubagentWords.step(.init(mode: "chain", list: [one("done"), one("waiting"), one("waiting")])) == 2)
        #expect(SubagentWords.step(.init(mode: "chain", list: [one("done"), one("done")])) == 2)
    }

    @Test func secondLinesAndWhatVoiceOverSays() {
        func line(_ s: RemoteSubagent, _ i: Int = 0, chain: Bool = false) -> String {
            let l = SubagentWords.line(s, i, chain: chain)
            return [l.state, l.line].compactMap(\.self).joined(separator: " · ")
        }
        #expect(line(one("running")) == "Starting")
        #expect(line(one("running", "Read src/hash.ts")) == "Read src/hash.ts")
        #expect(line(one("done", "11 packages")) == "11 packages")
        #expect(line(one("failed", "It ended unexpectedly")) == "Failed · It ended unexpectedly")
        #expect(line(one("stopped", "Read a.ts")) == "Stopped · Read a.ts")
        #expect(line(one("waiting"), 2, chain: true) == "Waiting for step 2")
        #expect(line(one("notRun"), 2, chain: true) == "Not run")
        func say(_ s: RemoteSubagent, _ i: Int = 0) -> String { SubagentWords.spoken(s, i, chain: true) }
        #expect(say(one("running", "Read src/hash.ts")) == "Scout, running. Check how duplicates are detected. Read src/hash.ts.")
        #expect(say(one("waiting"), 2) == "Scout. Check how duplicates are detected. Waiting for step 2.")
        #expect(say(one("done")) == "Scout, done. Check how duplicates are detected.")
        #expect(say(one("failed", "It couldn’t start", kind: "researcher")) == "Researcher, failed. Check how duplicates are detected. It couldn’t start.")
    }

    @Test func factsLeaveOutWhatIsNotKnown() {
        let can = "Subagents can look at files but not change them."
        var d = RemoteSubagentDetail(kind: "scout", task: "", state: "done", steps: [], turns: 6, tokens: 18_200, model: "qwen3:8b")
        #expect(SubagentWords.facts(d) == "qwen3:8b · 6 turns · 18k tokens read. " + can)
        (d.turns, d.tokens, d.model) = (1, 640, nil)
        #expect(SubagentWords.facts(d) == "1 turn · 640 tokens read. " + can)
        (d.turns, d.tokens) = (nil, nil)
        #expect(SubagentWords.facts(d) == can)
    }

    @Test func clocks() {
        #expect([-3, 0, 48.9, 72, 3725].map(ToolRow.clock) == ["0s", "0s", "48s", "1m 12s", "1h 2m"])
        #expect(RelativeTime.long(Date().addingTimeInterval(-40)) == "less than a minute ago")
        #expect(RelativeTime.long(Date().addingTimeInterval(-125)) == "2 minutes ago")
    }

    @Test func archivedSessionsShowOnlyInASearchAsTheLastGroup() {
        func s(_ id: String, _ title: String, archived: Bool? = nil) -> RemoteSession {
            RemoteSession(id: id, title: title, folder: "photo-sorter", updatedAt: Double(id.count), open: false, status: .idle, waiting: 0, archived: archived)
        }
        let list = [s("a", "Group photos"), s("bb", "Sort photos", archived: true)]
        #expect(SessionsView.groups(list, matching: "").map { $0.sessions.map(\.id) } == [["a"]])
        let found = SessionsView.groups(list, matching: "photos")
        #expect(found.map(\.folder) == ["photo-sorter", "Archived"] && found.map(\.archived) == [false, true])
    }

    /// Whatever a newer computer sends, a tool stays a tool.
    @Test func anOddSubagentCallIsStillATool() throws {
        let json = #"{"id":"t","name":"subagent","title":"","state":"error","stopped":true,"startedAt":"soon","subagents":{"mode":"tree","list":7}}"#
        let tool = try JSONDecoder().decode(RemoteItem.Tool.self, from: Data(json.utf8))
        #expect(tool.wasStopped && !tool.failed && tool.startedAt == nil && tool.subagents == nil && !tool.isGroup)
    }
}
