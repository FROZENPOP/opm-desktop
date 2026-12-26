import Foundation
import Testing
@testable import OPMRemote

/// What the phone says about its messages when it is paired again, when iOS ends the app, and when the box has changed.
extension AppModelTests {
    /// The session open, with what is sent to it waiting there.
    private static func holding(_ session: String = "s-1", repeats: Bool = true) async throws -> Harness {
        let h = try await paired(repeats: repeats)
        try await control("/hold?session=\(session)")
        try await opened(h.model, session)
        #expect(await h.model.setModel(try #require(try await h.model.models().models.last)) == nil)
        try await eventually(3, "the model") { h.model.conversation?.state?.model?.images == true }
        return h
    }

    private static func opened(_ m: AppModel, _ session: String) async throws {
        m.open(session)
        try await eventually(8, "open") { m.conversation?.isLoaded == true && m.conversation?.live == true }
    }

    private static func queue(_ text: String, photos: Int = 0, _ m: AppModel) async throws {
        let session = try #require(m.conversation?.session)
        m.drafts[session] = text
        for _ in 0..<photos { m.boxPhotos[session, default: []].append(BoxPhoto(try Pictures.photo())) }
        await m.send(.queue)
        try await eventually(5, "it waits") { m.posted.last?.stage == .there }
    }

    /// iOS ended the app: nothing of it is left but its defaults and its keys.
    private static func startedAgain(_ h: Harness) -> AppModel {
        h.model.suspend()
        let m = AppModel(tokens: h.tokens, defaults: h.defaults, settings: h.model.settings)
        m.connect()
        return m
    }

    private static func kept(_ h: Harness) -> [Sent] { SentMessages(defaults: h.defaults).load() }

    // MARK: Paired again

    /// It arrived, its answer was lost, and the phone is another one to the computer now: its key says nothing there.
    /// `late`: the page is open again before the computer says so.
    @Test(arguments: [true, false], [true, false]) func aNewPairingSendsNothingByItself(_ removed: Bool, _ late: Bool) async throws {
        let m = try await Self.paired().model
        try await Self.opened(m, "s-3")
        try await Self.control("/lose?t=send&done=1")
        m.drafts["s-3"] = "Add an install section"
        await m.send()
        m.suspend() // before it can ask as the one it was
        try await Self.control("/newphone")
        if removed { m.remove("c-1") }
        if late { try await Self.control("/slow?t=fates&ms=1000") }
        await m.pair(with: Self.code())
        try await Self.eventually(5, "sessions") { m.sessions != nil }
        try await Self.opened(m, "s-3")
        try await Self.eventually(5, "said") { m.composerError == AppModel.doubt }
        #expect(m.drafts["s-3"] == "Add an install section" && m.isDoubtful("s-3"))
        try await Task.sleep(for: .seconds(1))
        #expect(try await Self.sent("send").count == 1)
        m.suspend()
    }

    // MARK: iOS ended the app

    private static let gone = "A message you sent before the app was closed didn’t reach Pi. It and its photos are no longer in this app."
    private static let perhaps = "A message you sent before the app was closed may not have reached Pi. It and its photos are no longer in this app."

    @Test(arguments: ["stopped there", "taken", "waiting", "stopped here", "unknown", "gone"])
    func theAppSaysWhatBecameOfAMessageFromBeforeItWasClosed(_ how: String) async throws {
        let h = try await Self.holding()
        try await Self.queue("Look at this", photos: 2, h.model)
        // Only what it takes to say so.
        let list = Self.kept(h)
        #expect(list.map(\.session) == ["s-1"] && list.map(\.photos) == [2] && list.map(\.computer) == ["c-1"])
        let stored = try JSONSerialization.jsonObject(with: #require(h.defaults.data(forKey: SentMessages.key))) as? [[String: Any]]
        #expect(stored?.map { Set($0.keys) } == [["key", "computer", "session", "photos", "at"]])
        h.model.suspend()
        switch how {
        case "stopped there": try await Self.control("/halt?session=s-1")
        case "taken": try await Self.control("/take?session=s-1")
        case "unknown": try await Self.control("/newphone")
        case "gone": try await Self.control("/restart")
        default: break
        }
        let m = Self.startedAgain(h)
        try await Self.eventually(5, "sessions") { m.sessions != nil }
        if how == "gone" {
            try await Self.eventually(5, "a card") { !m.closed.isEmpty }
            #expect(m.closed.map(\.said) == [Self.perhaps] && m.closed.first?.hasMessage == false)
            #expect(Self.kept(h).count == 1, "until it has been seen")
            m.sawCards()
        } else {
            try await Self.opened(m, "s-1")
            switch how {
            case "stopped there", "unknown":
                try await Self.eventually(5, "said") { m.composerError == (how == "unknown" ? Self.perhaps : Self.gone) }
                #expect(Self.kept(h).count == 1, "until it has been seen")
                m.sawBox()
            case "stopped here":
                await m.stop()
                #expect(m.drafts["s-1"] == "Look at this" && m.photos(in: "s-1").isEmpty)
                #expect(m.composerError == "The photos of a message you sent before the app was closed are no longer in this app.")
                m.sawBox()
            default:
                try await Task.sleep(for: .milliseconds(800))
                #expect(m.composerError == nil)
            }
        }
        #expect(m.closed.isEmpty == (how != "gone"))
        #expect(Self.kept(h).count == (how == "waiting" ? 1 : 0))
        m.suspend()
    }

    /// Two of them, one of words alone: one sentence for both.
    @Test func severalLostMessagesAreSaidTogether() async throws {
        let h = try await Self.holding()
        try await Self.queue("Look at this", photos: 1, h.model)
        try await Self.queue("And this", h.model)
        h.model.suspend()
        try await Self.control("/halt?session=s-1")
        let m = Self.startedAgain(h)
        try await Self.eventually(5, "sessions") { m.sessions != nil }
        try await Self.opened(m, "s-1")
        #expect(m.composerError == "Messages you sent before the app was closed didn’t reach Pi. They and their photos are no longer in this app.")
        // Left before anyone saw it, and the app ended once more: still said.
        m.close("s-1")
        let again = Self.startedAgain(Harness(model: m, tokens: h.tokens, defaults: h.defaults))
        try await Self.eventually(5, "sessions") { again.sessions != nil }
        try await Self.opened(again, "s-1")
        #expect(again.composerError?.hasPrefix("Messages you sent") == true)
        again.suspend()
    }

    @Test func theListOfMessagesGoesWithItsComputerAndAfterAWeek() async throws {
        let h = try await Self.holding()
        try await Self.queue("Use metres", h.model)
        #expect(Self.kept(h).count == 1)
        h.model.remove("c-1")
        #expect(h.defaults.object(forKey: SentMessages.key) == nil)

        let other = try await Self.holding()
        func sent(_ key: String, days: Double) -> Sent { Sent(key: key, computer: "c-1", session: "s-1", photos: 0, at: Date().addingTimeInterval(-days * 86_400)) }
        SentMessages(defaults: other.defaults).save([sent("old", days: 7.1), sent("new", days: 6.9)])
        let m = Self.startedAgain(other)
        #expect(Self.kept(other).map(\.key) == ["new"])
        m.suspend()
    }

    @Test func theDemoLeavesNothingOnTheList() async throws {
        let h = try await Self.harness()
        let m = h.model
        m.startDemo()
        try await Self.eventually(5, "the demo") { m.sessions != nil && m.isConnected }
        try await Self.opened(m, DemoData.liveID)
        m.drafts[DemoData.liveID] = "Hello"
        await m.send()
        #expect(h.defaults.object(forKey: SentMessages.key) == nil)
        m.exitDemo()
    }

    // MARK: A doubt goes with its message

    @Test func whatWasNeverSentIsNotInDoubt() async throws {
        let m = try await Self.paired(repeats: false).model
        try await Self.opened(m, "s-3")
        try await Self.control("/lose?t=send&done=0")
        m.drafts["s-3"] = "Add an install section"
        await m.send()
        try await Self.eventually(8, "said") { m.composerError == AppModel.doubt }
        m.sawBox()
        // Some words more: still that message.
        m.drafts["s-3"] = "Please add an install section to it"
        m.close("s-3")
        try await Self.opened(m, "s-3")
        #expect(m.composerError == AppModel.doubt)
        m.sawBox()
        // Another one in its place.
        m.drafts["s-3"] = ""
        m.drafts["s-3"] = "Fix the typo on top"
        m.close("s-3")
        try await Self.opened(m, "s-3")
        #expect(m.composerError == nil)
        try await Self.control("/restart")
        try await Self.eventually(10, "closed") { m.closed.first?.session == "s-3" }
        #expect(m.closed.first?.unsent == "Fix the typo on top" && m.closed.first?.maybeSent == false)
        m.suspend()
    }

    // MARK: A sentence waits until it is seen

    @Test func whatPiDidNotGetIsSaidUntilItIsSeen() async throws {
        let h = try await Self.holding()
        let m = h.model
        try await Self.queue("Use metres", photos: 1, m)
        try await Self.control("/end?session=s-1")
        try await Self.eventually(5, "ended") { m.conversation?.ended != nil && m.composerError != nil }
        #expect(m.composerError?.hasPrefix("Pi didn’t get your message") == true && Self.kept(h).count == 1)
        // Left without having shown it: it is there next time.
        m.close("s-1")
        try await Self.opened(m, "s-1")
        #expect(m.composerError?.hasPrefix("Pi didn’t get your message") == true)
        m.sawBox()
        #expect(Self.kept(h).isEmpty)
        m.close("s-1")
        try await Self.opened(m, "s-1")
        #expect(m.composerError == nil && m.drafts["s-1"] == "Use metres" && m.photos(in: "s-1").count == 1)
        m.suspend()
    }

    /// Given back before the phone knew that it had arrived: the box has it still, and iOS may end the app now.
    @Test func whatComesBackBeforeItsAnswerIsKeptUntilItIsSeen() async throws {
        let h = try await Self.holding()
        let m = h.model
        try await Self.control("/slow?t=send&ms=500")
        m.drafts["s-1"] = "Use metres"
        async let sending: Void = m.send(.queue)
        try await Self.eventually(3, "on its way") { m.sending }
        m.hear([try #require(m.posted.first).key: .returned])
        #expect(m.posted.isEmpty && m.drafts["s-1"] == "Use metres" && Self.kept(h).count == 1)
        m.sawBox()
        #expect(Self.kept(h).isEmpty)
        await sending
        m.suspend()
    }

    // MARK: Typed before the answer

    @Test(arguments: [("Go on\n\nThen the docs", "Then the docs"), ("Go on, and test it", "Go on, and test it"), ("Go west", "Go west"), ("Go on ", ""), ("", "")])
    func wordsAddedBeforeTheAnswerStayWithoutTheOnesSent(_ typed: String, _ left: String) async throws {
        let m = try await Self.paired().model
        try await Self.opened(m, "s-3")
        try await Self.control("/slow?t=send&ms=500")
        m.drafts["s-3"] = "Go on"
        async let sending: Void = m.send()
        try await Self.eventually(3, "on its way") { m.sending }
        m.drafts["s-3"] = typed
        await sending
        #expect(m.drafts["s-3"] == left)
        #expect(m.composerError == (left == typed && !typed.isEmpty ? AppModel.sentAsItWas : nil))
        // A tap on Send from before the box changed doesn't send what is left in it.
        await m.send()
        #expect(try await Self.sent("send").count == 1)
        m.suspend()
    }

    /// The session goes before anyone could read that: the list doesn't say that none of it was sent.
    @Test func aChangedMessageOfASessionThatIsGoneMayHaveBeenSent() async throws {
        let m = try await Self.paired().model
        try await Self.opened(m, "s-3")
        try await Self.control("/slow?t=send&ms=500")
        m.drafts["s-3"] = "Go on"
        async let sending: Void = m.send()
        try await Self.eventually(3, "on its way") { m.sending }
        m.drafts["s-3"] = "Go on, and test it"
        m.close("s-3")
        await sending
        try await Self.control("/remove?session=s-3")
        m.open("s-3")
        try await Self.eventually(5, "a card") { !m.closed.isEmpty }
        #expect(m.closed.first?.unsent == "Go on, and test it" && m.closed.first?.maybeSent == true)
        m.suspend()
    }

    @Test func onlyAMessageThatStandsByItselfIsTakenOutOfItsBox() {
        #expect(AppModel.box("Go on", without: "Go on") == "")
        #expect(AppModel.box("Before\n\nGo on", without: "Go on") == "Before")
        #expect(AppModel.box("Go on\nAfter", without: "Go on") == "After")
        #expect(AppModel.box("Go on\n \n\n  After\n\nand more", without: "Go on") == "  After\n\nand more")
        #expect(AppModel.box("Go on\n\n", without: "Go on") == "")
        // Typed anew, these only begin or read like it.
        for (now, sent) in [("Fix the tests\n\nFix the tests in ios too", "tests"), ("Fix the tests in ios too", "Fix the tests"), ("Use version 2.5", "Use version 2."), ("I can't do it", "I can"),
                            ("Before\n\nGo on\n\nAfter", "Go on"), ("Before\nGo on", "Go on"), ("Please go on", "go on"), ("Go on", "")] {
            #expect(AppModel.box(now, without: sent) == nil, "\(now)")
        }
        #expect(AppModel.box("Fix the tests\n\nFix the tests in ios too", without: "Fix the tests") == "Fix the tests in ios too")
    }

    /// Something else is typed while the page says that it looks for the message.
    @Test(arguments: ["Fix the typo on top", ""], [true, false]) func aMessageThatIsReplacedWhileItIsLookedForIsNotForgotten(_ typed: String, _ open: Bool) async throws {
        let h = try await Self.paired(repeats: false)
        let m = h.model
        try await Self.opened(m, "s-3")
        try await Self.control("/lose?t=send&done=0")
        try await Self.control("/slow?t=fates&ms=700")
        m.drafts["s-3"] = "Add an install section"
        await m.send()
        try await Self.eventually(3, "looking") { m.composerError == AppModel.checking }
        m.sawBox()
        m.drafts["s-3"] = typed
        if !open { m.close("s-3") }
        try await Self.eventually(8, "answered") { m.posted.isEmpty }
        if !open { try await Self.opened(m, "s-3") }
        #expect(m.composerError == AppModel.perhapsLost && !m.isDoubtful("s-3") && m.returning.isEmpty)
        #expect(Self.kept(h).count == 1, "until it has been seen")
        m.sawBox()
        #expect(Self.kept(h).isEmpty)
        if !typed.isEmpty {
            await m.send()
            #expect(m.drafts["s-3"] == "" && m.composerError == nil)
        }
        // Once.
        m.close("s-3")
        try await Self.opened(m, "s-3")
        #expect(m.composerError == nil)
        m.suspend()
    }
}
