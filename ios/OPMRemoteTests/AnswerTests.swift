import Foundation
import Testing
@testable import OPMRemote

/// Answering, starting and choosing a model, over the real WebSocket against test/fake-remote. In AppModelTests'
/// suite, because both use that one server.
extension AppModelTests {
    static func post(_ path: String, _ dialog: RemoteDialog) async throws {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port + 1)\(path)")!)
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(dialog)
        _ = try await URLSession.shared.data(for: request)
    }

    static func sent(_ type: String) async throws -> [[String: Any]] {
        (try JSONSerialization.jsonObject(with: try await control("/requests")) as? [[String: Any]] ?? []).filter { $0["t"] as? String == type }
    }

    /// The approval session, open and up to date.
    static func approving() async throws -> (AppModel, ConversationStore) {
        let m = try await paired().model
        m.open("s-2")
        try await eventually(5, "the question") { m.conversation?.asked != nil && m.conversation?.live == true }
        return (m, try #require(m.conversation))
    }

    private static let once = RemoteAnswer.value("Allow once")
    private static func input(_ id: String) -> RemoteDialog { .input(id: id, title: "Name \(id)", placeholder: nil) }

    // MARK: Criteria 1 to 4

    @Test(arguments: ["Allow once", "Allow bash for this session", "Deny"])
    func anAnswerSendsExactlyTheOptionOffered(_ option: String) async throws {
        let (m, store) = try await Self.approving()
        await m.answer(.value(option), turn: store.turn)
        #expect(store.asked == nil && m.asks.isEmpty)
        let answers = try await Self.sent("answer")
        #expect(answers.count == 1)
        #expect(answers.first?["dialog"] as? String == "d-1" && answers.first?["session"] as? String == "s-2")
        #expect((answers.first?["answer"] as? [String: Any])?["value"] as? String == option)
        try await Self.eventually(5, "idle") { store.state?.status == .idle }
        #expect(m.answerNote == nil, "answered here: nothing to say")
        m.suspend()
    }

    @Test func anAnswerForWhatWasOnScreenBeforeDoesNothing() async throws {
        let (m, store) = try await Self.approving()
        // Replaced by another question.
        var turn = store.turn
        try await Self.post("/swap?session=s-2", Self.input("d-5"))
        try await Self.eventually(5, "the next question") { store.asked?.id == "d-5" }
        await m.answer(Self.once, turn: turn)
        // The same question with other words.
        turn = store.turn
        try await Self.post("/reask?session=s-2", Self.input("d-5"))
        try await Self.eventually(5, "asked anew") { store.turn != turn }
        await m.answer(.value("x"), turn: turn)
        // Out of touch, and in touch again: that is a new turn too.
        turn = store.turn
        try await Self.control("/down?ms=400")
        try await Self.eventually(5, "out of touch") { !store.live }
        await m.answer(.value("x"), turn: turn)
        try await Self.eventually(5, "back") { store.live }
        #expect(store.asked?.id == "d-5" && store.turn != turn)
        await m.answer(.value("x"), turn: turn)
        #expect(try await Self.sent("answer").isEmpty)
        // Settled on the computer.
        turn = store.turn
        try await Self.control("/settle?session=s-2")
        try await Self.eventually(5, "gone") { store.asked == nil }
        await m.answer(.value("x"), turn: turn)
        #expect(try await Self.sent("answer").isEmpty)
        m.suspend()
    }

    @Test func tappingTwiceAnswersOnce() async throws {
        let (m, store) = try await Self.approving()
        try await Self.post("/ask?session=s-2", Self.input("d-6"))
        try await Self.eventually(5, "a second one") { store.dialogs.count == 2 }
        let turn = store.turn
        async let a: Void = m.answer(Self.once, turn: turn)
        async let b: Void = m.answer(Self.once, turn: turn)
        _ = await (a, b)
        await m.answer(Self.once, turn: turn)
        #expect(try await Self.sent("answer").count == 1)
        #expect(store.asked?.id == "d-6", "the next one still waits")
        m.suspend()
    }

    @Test(arguments: [true, false])
    func anAnswerWithoutAReplyIsNeverSentAgain(_ arrived: Bool) async throws {
        let (m, store) = try await Self.approving()
        try await Self.control("/lose?t=answer&done=\(arrived ? 1 : 0)")
        await m.answer(Self.once, turn: store.turn)
        try await Self.eventually(5, "back") { store.live }
        if arrived {
            try await Self.eventually(5, "gone") { store.asked == nil }
            #expect(m.answerNote == nil || m.answerNote?.text == "Answered")
        } else {
            #expect(store.asked?.id == "d-1")
            #expect(m.asks["d-1"]?.phase == .unconfirmed, "said on the card")
        }
        try await Task.sleep(for: .milliseconds(500))
        #expect(try await Self.sent("answer").count == 1)
        if !arrived {
            await m.answer(.value("Deny"), turn: store.turn)
            #expect(try await Self.sent("answer").count == 2)
            #expect(store.asked == nil)
        }
        m.suspend()
    }

    @Test func answeredOnTheComputerSaysSo() async throws {
        let (m, store) = try await Self.approving()
        try await Self.control("/settle?session=s-2")
        try await Self.eventually(5, "gone") { store.asked == nil }
        #expect(m.answerNote?.text == "Answered on your computer")
        // The computer was faster, though the phone hadn't heard.
        try await Self.post("/ask?session=s-2", Self.input("d-7"))
        try await Self.eventually(5, "asked") { store.asked?.id == "d-7" }
        m.answerNote = nil
        try await Self.control("/fail?t=answer&code=already-answered&message=Already%20answered")
        await m.answer(.value("x"), turn: store.turn)
        #expect(store.asked == nil && m.answerNote?.text == "Answered on your computer")
        m.suspend()
    }

    @Test func aQuestionTheComputerNoLongerKnowsBringsAFreshConversation() async throws {
        let (m, store) = try await Self.approving()
        try await Self.control("/fail?t=answer&code=not-found&message=That%20question%20is%20no%20longer%20asked.")
        let turn = store.turn
        await m.answer(Self.once, turn: turn)
        #expect(m.conversation === store && m.closed.isEmpty, "the session itself is still there")
        try await Self.eventually(5, "watching afresh") { store.live && store.turn != turn }
        #expect(m.asks["d-1"]?.problem == "That question is no longer asked.")
        #expect(try await Self.sent("watch").last?["epoch"] == nil)
        // Gone with its session: back to the list.
        try await Self.control("/remove?session=s-2")
        await m.answer(Self.once, turn: store.turn)
        try await Self.eventually(5, "closed") { m.conversation == nil && m.closed.first?.session == "s-2" }
        m.suspend()
    }

    @Test func theOtherKindsOldestFirst() async throws {
        let (m, store) = try await Self.approving()
        let more: [RemoteDialog] = [.confirm(id: "c", title: "Sure?", message: "Really"), Self.input("i"),
                                    .editor(id: "e", title: "Edit", text: "body"), .select(id: "s", title: "Pick", options: ["a", "b"])]
        for d in more { try await Self.post("/ask?session=s-2", d) }
        try await Self.eventually(5, "all of them") { store.dialogs.map(\.id) == ["d-1", "c", "i", "e", "s"] }
        try await Self.eventually(5, "the list says so") { m.sessions?.first { $0.id == "s-2" }?.waiting == 5 }
        for answer in [RemoteAnswer.cancelled, .confirmed(false), .value("a name"), .value("new\nbody"), .value("b")] {
            await m.answer(answer, turn: store.turn)
        }
        #expect(store.dialogs.isEmpty)
        let answers = try await Self.sent("answer")
        #expect(answers.compactMap { $0["dialog"] as? String } == ["d-1", "c", "i", "e", "s"])
        let bodies = answers.compactMap { $0["answer"] as? [String: Any] }
        #expect(bodies[0]["cancelled"] as? Bool == true && bodies[1]["confirmed"] as? Bool == false)
        #expect(bodies[2]["value"] as? String == "a name" && bodies[3]["value"] as? String == "new\nbody" && bodies[4]["value"] as? String == "b")
        m.suspend()
    }

    // MARK: Criterion 5

    @Test func sessionsThatWaitAreKnownWithoutBeingWatched() async throws {
        let m = try await Self.paired().model
        #expect(m.waitingElsewhere.map(\.id) == ["s-2"])
        m.open("s-3")
        try await Self.post("/ask?session=s-4", Self.input("d-8"))
        try await Self.eventually(5, "both") { Set(m.waitingElsewhere.map(\.id)) == ["s-2", "s-4"] }
        m.open("s-2")
        #expect(m.waitingElsewhere.map(\.id) == ["s-4"])
        // One that came while the phone was away is there on return.
        m.suspend()
        try await Self.post("/ask?session=s-5", Self.input("d-9"))
        m.reconnectNow()
        try await Self.eventually(5, "the new one") { m.waitingElsewhere.contains { $0.id == "s-5" } }
        m.suspend()
    }

    // MARK: Criteria 6 and 7

    @Test func startsOneSessionHoweverOftenItIsTapped() async throws {
        let m = try await Self.paired().model
        try await Self.control("/slow?t=start&ms=300")
        let folder = try #require(try await m.folders().dropFirst().first)
        let models = try await m.models()
        #expect(models.current == "m-1")
        async let a: Void = m.start(folder: folder, model: models.models[1], message: "Sort by month")
        async let b: Void = m.start(folder: folder, model: models.models[1], message: "Sort by month")
        try await Self.eventually(2, "starting") { m.isStarting }
        await m.start(folder: folder, model: models.models[1], message: "Sort by month")
        _ = await (a, b)
        #expect(m.starting == nil)
        let id = try #require(m.route?.session)
        let starts = try await Self.sent("start")
        #expect(starts.count == 1 && starts[0]["folder"] as? String == "f-2" && starts[0]["model"] as? String == "m-2")
        // Shown, its first message goes out by itself, once.
        m.open(id)
        try await Self.eventually(5, "sent") { m.conversation?.items.contains { if case .user(_, "Sort by month", _) = $0 { true } else { false } } == true }
        #expect(m.conversation?.state?.model?.name == "Glimmer 1.5" && m.conversation?.state?.folder == "photo-sorter")
        #expect(try await Self.sent("send").count == 1)
        m.suspend()
    }

    @Test(arguments: [("too-many", "Another session is still starting. Try again in a moment."),
                      ("not-found", "That folder is no longer on the computer."), ("failed", "Pi couldn't start: no such file")])
    func aStartThatFailsSaysWhy(_ code: String, _ sentence: String) async throws {
        let m = try await Self.paired().model
        let folder = try #require(try await m.folders().first)
        var q = URLComponents()
        q.queryItems = [.init(name: "t", value: "start"), .init(name: "code", value: code), .init(name: "message", value: sentence)]
        try await Self.control("/fail?\(q.percentEncodedQuery!)")
        await m.start(folder: folder, model: nil, message: "")
        #expect(m.starting?.problem == sentence && m.starting?.stale == (code == "not-found"))
        #expect(!m.isStarting && m.route == nil)
        m.suspend()
    }

    @Test func aStartWithoutAReplyIsNotRepeated() async throws {
        let m = try await Self.paired().model
        let folder = try #require(try await m.folders().first)
        try await Self.control("/lose?t=start&done=1")
        await m.start(folder: folder, model: nil, message: "Go")
        #expect(m.starting?.problem?.contains("may have started") == true)
        try await Self.eventually(5, "back") { m.link == .connected && m.sessions?.contains { $0.id == "s-7" } == true }
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await Self.sent("start").count == 1)
        #expect(try await Self.sent("send").isEmpty)
        m.suspend()
    }

    @Test func aStartCanBeLeft() async throws {
        let m = try await Self.paired().model
        let folder = try #require(try await m.folders().first)
        try await Self.control("/slow?t=start&ms=400")
        async let a: Void = m.start(folder: folder, model: nil, message: "Go")
        try await Self.eventually(2, "starting") { m.isStarting }
        m.leaveStart()
        _ = await a
        // In the list, with its message in the box, and nothing jumped to it.
        #expect(m.route == nil && m.drafts["s-7"] == "Go")
        try await Self.eventually(5, "listed") { m.sessions?.contains { $0.id == "s-7" } == true }
        m.open("s-7")
        try await Self.eventually(5, "open") { m.conversation?.isLoaded == true }
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await Self.sent("send").isEmpty)

        // One that then fails says so on the list, with what was typed.
        async let b: Void = m.start(folder: folder, model: nil, message: "Again")
        try await Self.eventually(2, "starting") { m.isStarting }
        m.leaveStart()
        try await Self.control("/drop")
        _ = await b
        #expect(m.closed.first?.unsent == "Again" && m.closed.first?.said?.contains("weather-cli") == true)
        #expect(m.closed.first?.said?.contains("may have started") == true)
        m.suspend()
    }

    @Test func aStartThatFailsAfterYouLeftIsOnTheList() async throws {
        let m = try await Self.paired().model
        var folder = try #require(try await m.folders().first)
        folder.id = "f-gone"
        try await Self.control("/slow?t=start&ms=300")
        async let a: Void = m.start(folder: folder, model: nil, message: "Again")
        try await Self.eventually(2, "starting") { m.isStarting }
        m.leaveStart()
        _ = await a
        #expect(m.starting == nil)
        #expect(m.closed.first?.said == "The session in weather-cli: That folder is gone." && m.closed.first?.unsent == "Again")
        m.suspend()
    }

    @Test func theModelChangesWhenTheComputerSaysSo() async throws {
        let m = try await Self.paired().model
        m.open("s-3")
        try await Self.eventually(5, "open") { m.conversation?.isLoaded == true }
        let models = try await m.models().models
        #expect(await m.setModel(models[1]) == nil)
        try await Self.eventually(5, "the computer's answer") { m.conversation?.state?.model?.id == "m-2" }
        try await Self.control("/fail?t=setModel&code=not-found&message=That%20model%20is%20not%20on%20the%20computer.")
        #expect(await m.setModel(models[0]) == "That model is not on the computer.")
        #expect(m.conversation?.state?.model?.id == "m-2" && m.closed.isEmpty)
        try await Self.control("/lose?t=setModel&done=0")
        #expect(await m.setModel(models[0])?.contains("didn’t confirm") == true)
        m.suspend()
    }

    // MARK: Criterion 8

    @Test func theDemoAnswersStartsAndChangesModelsWithNoNetwork() async throws {
        let m = AppModel(factory: UnreachableFactory(), tokens: MemoryTokens(), defaults: UserDefaults(suiteName: "opm-demo-\(UUID())")!)
        m.startDemo()
        try await Self.eventually(5, "demo sessions") { m.sessions != nil && m.link == .connected }
        #expect(m.waitingElsewhere.map(\.id) == ["demo-2"])
        m.open("demo-2")
        var kinds: [String] = []
        for answer in [Self.once, .confirmed(true), .value("feature/forecast"), .value("Add it")] {
            try await Self.eventually(8, "the next question") { m.conversation?.asked != nil && m.conversation?.live == true }
            let store = try #require(m.conversation)
            switch try #require(store.asked) {
            case .select: kinds.append("select")
            case .confirm: kinds.append("confirm")
            case .input: kinds.append("input")
            case .editor: kinds.append("editor")
            }
            await m.answer(answer, turn: store.turn)
        }
        #expect(kinds == ["select", "confirm", "input", "editor"])
        try await Self.eventually(5, "idle") { m.conversation?.state?.status == .idle }
        #expect(m.waitingElsewhere.isEmpty && m.sessions?.allSatisfy { $0.waiting == 0 } == true)

        let models = try await m.models().models
        #expect(await m.setModel(models[1]) == nil)
        try await Self.eventually(2, "model") { m.conversation?.state?.model?.name == "Glimmer 1.5" }
        await m.start(folder: try #require(try await m.folders().last), model: models[1], message: "Hello")
        let id = try #require(m.route?.session)
        m.open(id)
        try await Self.eventually(15, "its answer") { m.conversation?.state?.status == .idle && (m.conversation?.items.count ?? 0) >= 2 }
        m.exitDemo()
    }
}

@MainActor @Suite struct TurnTests {
    private func store() -> ConversationStore {
        let s = ConversationStore(session: "s")
        s.apply(Snapshot(session: "s", epoch: "e", seq: 0, state: .init(title: "t", folder: "f", status: .running), items: [], more: false,
                         dialogs: [.input(id: "a", title: "A", placeholder: nil)]))
        return s
    }
    private func apply(_ s: ConversationStore, _ op: RemoteOp) {
        s.apply(Update(session: "s", epoch: "e", seq: s.seq + 1, ops: [op]))
    }

    @Test func onlyWhatChangesTheQuestionOnScreenIsANewTurn() {
        let s = store()
        var turn = s.turn
        apply(s, .put(.text(id: "x", markdown: "more text")))
        apply(s, .dialog(.input(id: "b", title: "B", placeholder: nil))) // behind it
        #expect(s.turn == turn && s.asked?.id == "a")
        apply(s, .dialog(.input(id: "a", title: "A", placeholder: nil))) // asked again, even word for word
        #expect(s.turn != turn)
        turn = s.turn
        apply(s, .dialogGone(id: "a"))
        #expect(s.turn != turn && s.asked?.id == "b")
        turn = s.turn
        s.setLive(true)
        #expect(s.turn != turn)
        turn = s.turn
        s.setLive(false)
        s.setLive(true)
        #expect(s.turn != turn)
        s.markEnded(nil)
        #expect(s.asked == nil)
    }

    @Test func twoSessionsNeverShareATurn() {
        #expect(store().turn != store().turn)
    }
}

@Suite struct ModelSearchTests {
    @Test func findsByNameAndProvider() {
        let all = [RemoteModel(id: "1", name: "qwen3:8b", provider: "Ollama", images: false),
                   RemoteModel(id: "2", name: "Glimmer 1.5", provider: "llama.cpp", images: true)]
        #expect(RemoteModel.matching("", in: all).count == 2)
        #expect(RemoteModel.matching("QWEN", in: all).map(\.id) == ["1"])
        #expect(RemoteModel.matching("llama glim", in: all).map(\.id) == ["2"])
        #expect(RemoteModel.matching("nope", in: all).isEmpty)
    }

    @Test func aLongListStillShowsTheChosenOne() {
        let all = (1...9).map { RemoteModel(id: "\($0)", name: "m", provider: "p", images: false) }
        #expect(NewSessionView.first(all, keeping: "2").map(\.id) == ["1", "2", "3", "4", "5"])
        #expect(NewSessionView.first(all, keeping: "8").map(\.id) == ["8", "1", "2", "3", "4"])
        #expect(NewSessionView.first(Array(all.prefix(5)), keeping: nil).count == 5)
    }
}
