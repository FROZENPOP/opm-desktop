import Foundation
import Testing
@testable import OPMRemote

/// Criterion 1: every fixture message and every type in remote.ts decodes; what this version doesn't know is ignored
/// without losing the rest.
@Suite struct ProtocolTests {
    private func incoming(_ json: String) -> Incoming? { Incoming.decode(Data(json.utf8)) }

    private func ok<T: Decodable>(_ type: T.Type, _ data: Any) throws -> T {
        let frame = try JSONSerialization.data(withJSONObject: ["t": "ok", "id": "r1", "data": data])
        guard case .ok(let id, let raw) = Incoming.decode(frame) else { throw Failure("not an ok reply") }
        #expect(id == "r1")
        return try JSONDecoder().decode(OkReply<T>.self, from: raw).data
    }

    struct Failure: Error {
        var text: String
        init(_ text: String) { self.text = text }
    }

    // MARK: The fixtures

    @Test func snapshotsDecode() throws {
        guard case .snapshot(let live) = Incoming.decode(try Fixtures.data("snapshot-live.json")) else { throw Failure("snapshot-live") }
        #expect(live.session == "s-1" && live.epoch == "e-1" && live.seq == 0 && !live.more)
        #expect(live.items.map(\.id) == ["i-1", "i-2", "i-3", "i-4"])
        #expect(live.state.status == .running && live.state.model?.name == "qwen3:8b" && live.state.tokensPerSecond == 41.2)
        #expect(live.items[1] == .thinking(id: "i-2", text: "The formula is only defined from 5 km/h.", seconds: 6))
        guard case .tool(let edit) = live.items[3] else { throw Failure("tool") }
        #expect(edit.change == RemoteChangeSummary(path: "src/chill.ts", added: 4, removed: 1))

        guard case .snapshot(let approval) = Incoming.decode(try Fixtures.data("snapshot-approval.json")) else { throw Failure("approval") }
        #expect(approval.dialogs == [.select(id: "d-1", title: "Allow bash: npm test -- --run src/forecast.test.ts",
                                             options: ["Allow once", "Allow bash for this session", "Deny"])])
        #expect(approval.items.count == 3)
    }

    @Test func everyLiveUpdateDecodes() throws {
        let lines = String(decoding: try Fixtures.data("live.jsonl"), as: UTF8.self).split(separator: "\n")
        #expect(lines.count == 10)
        for (n, line) in lines.enumerated() {
            let obj = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
            let msg = try JSONSerialization.data(withJSONObject: obj?["msg"] ?? [:])
            guard case .update(let u) = Incoming.decode(msg) else { throw Failure("line \(n + 1)") }
            #expect(u.seq == n + 1 && u.ops.count == 1)
        }
    }

    @Test func everyReplyInRepliesJsonDecodes() throws {
        let replies = try #require(try JSONSerialization.jsonObject(with: try Fixtures.data("replies.json")) as? [String: Any])
        let hello = try ok(HelloReply.self, replies["hello"]!)
        #expect(hello.protocolVersion == 1 && hello.computer == RemoteComputer(id: "c-1", name: "Studio Mac", platform: "mac", app: "0.10.0"))
        let pair = try ok(PairReply.self, replies["pair"]!)
        #expect(pair.token == "fixture-token-not-a-secret")
        let sessions = try ok(SessionsReply.self, replies["sessions"]!)
        #expect(sessions.sessions.count == 6)
        #expect(sessions.sessions[0].waiting == 1 && sessions.sessions[0].activity == "wants to run npm test")
        #expect(sessions.sessions[2].activity == nil && !sessions.sessions[2].open)
        let folders = try ok(FoldersReply.self, replies["folders"]!)
        #expect(folders.folders.map(\.name) == ["weather-cli", "photo-sorter", "notes-site"])
        let models = try ok(ModelsReply.self, replies["models"]!)
        #expect(models.models.count == 2 && models.current == "m-1" && models.models[1].images)
        #expect(try ok(StartReply.self, replies["start"]!).session == "s-7")
        let history = try ok(HistoryReply.self, replies["history"]!)
        #expect(history.items.isEmpty && !history.more)
        let changes = try ok(ChangesReply.self, replies["changes"]!)
        #expect(changes.files.first?.edits.first?.lines.count == 6)
        #expect(changes.files.first?.edits.first?.lines[1] == RemoteDiffLine(kind: "del", n: 15, text: "  const v = windKmh ** 0.16"))
        let empty = try ok(Empty.self, [String: Any]())
        #expect(empty == Empty())
        let image = try ok(ImageReply.self, ["mimeType": "image/png", "data": "iVBOR"])
        #expect(image.mimeType == "image/png")
    }

    // MARK: Every other message and type

    @Test func errorsPushesAndEnded() {
        #expect(incoming(#"{"t":"error","id":"p3","code":"code-expired","message":"Too old."}"#)
                == .error(id: "p3", code: .codeExpired, message: "Too old."))
        #expect(incoming(#"{"t":"ended","session":"s-1","message":"Pi died."}"#) == .ended(session: "s-1", message: "Pi died."))
        #expect(incoming(#"{"t":"ended","session":"s-1"}"#) == .ended(session: "s-1", message: nil))
        let push = incoming(#"{"t":"sessions","sessions":[{"id":"a","title":"T","folder":"f","updatedAt":1,"open":true,"status":"idle","waiting":0}]}"#)
        guard case .sessions(let list) = push else { Issue.record("sessions push"); return }
        #expect(list.first?.title == "T")
        for code in ["update-phone", "update-computer", "unauthorized", "code-expired", "denied", "not-found",
                     "already-answered", "invalid", "too-many", "failed"] {
            guard case .error(_, let c, _) = incoming(#"{"t":"error","id":"x","code":"\#(code)","message":"m"}"#) else {
                Issue.record("error code \(code)"); continue
            }
            #expect(c.rawValue == code)
        }
    }

    @Test func everyItemKindOpAndDialogDecodes() throws {
        let json = #"""
        {"t":"update","session":"s","epoch":"e","seq":1,"ops":[
          {"op":"put","item":{"id":"u","kind":"user","text":"hi","images":[{"id":"img-1","mimeType":"image/jpeg"}]}},
          {"op":"put","item":{"id":"t","kind":"text","markdown":"**x**"}},
          {"op":"put","item":{"id":"k","kind":"thinking","text":"hm"}},
          {"op":"put","item":{"id":"o","kind":"tool","name":"bash","title":"ls","state":"error","output":"boom"}},
          {"op":"put","item":{"id":"n","kind":"note","text":"Pi stopped","tone":"error"}},
          {"op":"append","id":"t","text":"y"},
          {"op":"drop","id":"k"},
          {"op":"state","state":{"title":"T","folder":"f","status":"compacting","queue":{"steering":["a"],"followUp":["b"]},"contextUsed":0.5}},
          {"op":"dialog","dialog":{"id":"d1","kind":"confirm","title":"Sure?","message":"Really"}},
          {"op":"dialog","dialog":{"id":"d2","kind":"input","title":"Name","placeholder":"x"}},
          {"op":"dialog","dialog":{"id":"d3","kind":"editor","title":"Edit","text":"body"}},
          {"op":"dialogGone","id":"d1"}
        ]}
        """#
        guard case .update(let u) = incoming(json) else { throw Failure("update") }
        #expect(u.ops.count == 12)
        #expect(u.ops[0] == .put(.user(id: "u", text: "hi", images: [RemoteImageRef(id: "img-1", mimeType: "image/jpeg")])))
        #expect(u.ops[2] == .put(.thinking(id: "k", text: "hm", seconds: nil)))
        #expect(u.ops[4] == .put(.note(id: "n", text: "Pi stopped", tone: "error")))
        guard case .state(let state) = u.ops[7] else { throw Failure("state") }
        #expect(state.status == .compacting && state.queue == .init(steering: ["a"], followUp: ["b"]) && state.model == nil)
        #expect(u.ops[9] == .dialog(.input(id: "d2", title: "Name", placeholder: "x")))
        #expect(u.ops[10] == .dialog(.editor(id: "d3", title: "Edit", text: "body")))
    }

    @Test func unknownTypesKindsOpsAndFieldsAreIgnoredWithoutLosingTheRest() throws {
        #expect(incoming(#"{"t":"weather","sunny":true}"#) == .unknown(type: "weather"))
        #expect(incoming("not json") == nil)
        #expect(incoming(#"{"no":"t"}"#) == nil)

        // An unknown item kind in a snapshot: the other items stay, in order.
        let snap = #"""
        {"t":"snapshot","session":"s","epoch":"e","seq":4,"more":true,"dialogs":[{"id":"q","kind":"colour","title":"?"},{"id":"d","kind":"select","title":"Pick","options":["a"]}],
         "state":{"title":"T","folder":"f","status":"daydreaming","queue":{"steering":[]},"mood":"good"},
         "items":[{"id":"a","kind":"user","text":"hi","images":[],"extra":1},{"id":"b","kind":"hologram","beam":2},{"id":"c","kind":"text","markdown":"ok","colour":"red"}],
         "future":{"x":1}}
        """#
        guard case .snapshot(let s) = incoming(snap) else { throw Failure("snapshot") }
        #expect(s.items.map(\.id) == ["a", "c"])
        #expect(s.dialogs.map(\.id) == ["d"])
        #expect(s.state.status.rawValue == "daydreaming" && !s.state.status.isBusy)
        #expect(s.state.queue == .init(steering: [], followUp: []))
        #expect(s.more)

        // An unknown op, and a put of an unknown kind: skipped, the rest applied.
        let update = #"""
        {"t":"update","session":"s","epoch":"e","seq":5,"ops":[{"op":"teleport","id":"a"},{"op":"put","item":{"id":"z","kind":"poem"}},{"op":"append","id":"c","text":"!"}],"hint":"x"}
        """#
        guard case .update(let u) = incoming(update) else { throw Failure("update") }
        #expect(u.ops == [.append(id: "c", text: "!")])

        // Unknown fields and an unknown platform in replies.
        let hello = try ok(HelloReply.self, ["protocol": 1, "computer": ["id": "c", "name": "N", "platform": "linux", "app": "1", "gpu": "x"], "motd": "hi"])
        #expect(hello.computer.platform == "linux")
        // A session list with one broken entry keeps the others.
        let list = try ok(SessionsReply.self, ["sessions": [["id": "a"], ["id": "b", "title": "B", "folder": "f", "updatedAt": 2, "open": false, "status": "idle", "waiting": 0]]])
        #expect(list.sessions.map(\.id) == ["b"])
    }

    // MARK: Requests

    private func json<R: RemoteRequest>(_ r: R) throws -> [String: Any] {
        let text = try Envelope(id: "p1", body: r).json()
        return try #require(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
    }

    @Test func everyRequestEncodesTypeIdAndFields() throws {
        let hello = try json(Requests.Hello(app: "0.1.0", token: "tok"))
        #expect(hello["t"] as? String == "hello" && hello["id"] as? String == "p1" && hello["protocol"] as? Int == 1 && hello["token"] as? String == "tok")
        let pair = try json(Requests.Pair(app: "0.1.0", code: "c", phone: "iPhone"))
        #expect(pair["t"] as? String == "pair" && pair["code"] as? String == "c" && pair["phone"] as? String == "iPhone" && pair["protocol"] as? Int == 1)
        #expect(try json(Requests.Sessions()).keys.sorted() == ["id", "t"])
        #expect(try json(Requests.Folders())["t"] as? String == "folders")
        #expect(try json(Requests.Models())["t"] as? String == "models")
        #expect(try json(Requests.Unwatch())["t"] as? String == "unwatch")
        let start = try json(Requests.Start(folder: "f-1", model: nil))
        #expect(start["folder"] as? String == "f-1" && start["model"] == nil)
        let watch = try json(Requests.Watch(session: "s-1", epoch: nil, after: nil))
        #expect(watch.keys.sorted() == ["id", "session", "t"])
        let rewatch = try json(Requests.Watch(session: "s-1", epoch: "e-1", after: 7))
        #expect(rewatch["epoch"] as? String == "e-1" && rewatch["after"] as? Int == 7)
        let history = try json(Requests.History(session: "s", before: "i-1"))
        #expect(history["before"] as? String == "i-1")
        let send = try json(Requests.Send(session: "s", text: "go", mode: .followUp))
        #expect(send["mode"] as? String == "followUp" && send["text"] as? String == "go" && send["images"] == nil && send["epoch"] == nil)
        #expect(try json(Requests.Send(session: "s", epoch: "e-1", text: "go", mode: .prompt))["epoch"] as? String == "e-1")
        #expect(try json(Requests.Stop(session: "s"))["t"] as? String == "stop")
        #expect(try json(Requests.SetModel(session: "s", model: "m-2"))["model"] as? String == "m-2")
        let answer = try json(Requests.Answer(session: "s", dialog: "d", answer: .value("Allow once")))
        #expect((answer["answer"] as? [String: Any])?["value"] as? String == "Allow once")
        #expect((try json(Requests.Answer(session: "s", dialog: "d", answer: .confirmed(false)))["answer"] as? [String: Any])?["confirmed"] as? Bool == false)
        #expect((try json(Requests.Answer(session: "s", dialog: "d", answer: .cancelled))["answer"] as? [String: Any])?["cancelled"] as? Bool == true)
        #expect(try json(Requests.Changes(session: "s"))["t"] as? String == "changes")
        #expect(try json(Requests.Image(session: "s", image: "img"))["image"] as? String == "img")
    }

    // MARK: Pairing codes

    @Test func pairingCodesParse() {
        let code = PairingCode(v: 1, host: "100.101.102.103", port: 47615, name: "Studio Mac", code: "abc")
        #expect(PairingCode.parse(#"{"v":1,"host":"100.101.102.103","port":47615,"name":"Studio Mac","code":"abc"}"#) == code)
        // Smart quotes from a keyboard or notes app, and white space around it.
        #expect(PairingCode.parse("  {“v”:1,“host”:“100.101.102.103”,“port”:47615,“name”:“Studio Mac”,“code”:“abc”}\n") == code)
        #expect(PairingCode.parse(#"{"v":1,"host":"h","port":70000,"name":"n","code":"c"}"#) == nil)
        #expect(PairingCode.parse(#"{"v":1,"host":"","port":1,"name":"n","code":"c"}"#) == nil)
        #expect(PairingCode.parse("hello") == nil)
        #expect(PairingCode.parse(#"{"v":2,"host":"h","port":1,"name":"n","code":"c","new":true}"#)?.v == 2)
    }
}
