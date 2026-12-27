import Foundation
import UIKit

// The demo: a canned computer that lives inside the app, so "Try the demo" works with no network (App Review needs a
// way in). It speaks the same protocol as OPM Desktop, so the demo runs the app's real code from the transport up.

struct DemoTransportFactory: TransportFactory {
    func make(host: String, port: Int) -> RemoteTransport { DemoTransport() }
}

/// Frames waiting for the reader, in order.
actor Inbox {
    private var buffer: [String] = []
    private var waiter: CheckedContinuation<String, Error>?
    private var closed: Int??

    func push(_ frame: String) {
        guard closed == nil else { return }
        if let w = waiter {
            waiter = nil
            w.resume(returning: frame)
        } else {
            buffer.append(frame)
        }
    }

    func next() async throws -> String {
        if !buffer.isEmpty { return buffer.removeFirst() }
        if let code = closed { throw TransportError.closed(code: code) }
        return try await withCheckedThrowingContinuation { waiter = $0 }
    }

    func finish(code: Int?) {
        guard closed == nil else { return }
        closed = .some(code)
        waiter?.resume(throwing: TransportError.closed(code: code))
        waiter = nil
    }
}

final class DemoTransport: RemoteTransport, @unchecked Sendable {
    private let inbox = Inbox()
    private let server: DemoServer

    init() {
        server = DemoServer(inbox: inbox)
    }

    func open() async throws {}
    func send(_ text: String) async throws { await server.handle(text) }
    func receive() async throws -> String { try await inbox.next() }
    func ping(timeout: Duration) async throws {}
    func close(code: Int) {
        Task { [server, inbox] in
            await server.stopAll()
            await inbox.finish(code: code)
        }
    }
}

actor DemoServer {
    private let inbox: Inbox
    private var sessions = DemoData.sessions
    private var sims: [String: Sim] = [:]
    private var watching: String?
    private var tasks: [String: Task<Void, Never>] = [:]

    struct Sim {
        var epoch: String
        var seq = 0
        var state: RemoteState
        var items: [RemoteItem]
        var dialogs: [RemoteDialog]
        var started = false
    }

    init(inbox: Inbox) {
        self.inbox = inbox
    }

    func stopAll() {
        for t in tasks.values { t.cancel() }
        tasks = [:]
    }

    // MARK: Requests

    private struct Head: Decodable {
        var t: String
        var id: String
        var session: String?
        var text: String?
        var mode: String?
        var before: String?
        var dialog: String?
        var answer: Answer?
        var folder: String?
        var model: String?
        var name: String?
        var item: String?
        var index: Int?
        var images: [Image]?
        var image: String?
        var key: String?
        var keys: [String]?

        struct Image: Decodable {
            var mimeType: String
            var data: String
        }

        struct Answer: Decodable {
            var value: String?
            var confirmed: Bool?
        }
    }

    /// Photos of the demo, its own and those sent to it, by id.
    private var images: [String: ImageOut] = [:]
    /// What waits, beside the texts in the session's queue.
    private struct Waiting {
        var session: String
        var steers: Bool
        var key: String?
        var images: [RemoteImageRef]
    }
    private var waiting: [Waiting] = []
    /// What became of each message, by its key.
    private var fates: [String: Fate] = [:]

    struct ChangesOut: Encodable {
        var files: [RemoteFileChange]
    }

    struct ImageOut: Codable, Sendable {
        var mimeType: String
        var data: String
    }

    /// Sessions started in the demo: the first is demo-new-1.
    private var started = 0

    func handle(_ text: String) async {
        guard let head = try? JSONDecoder().decode(Head.self, from: Data(text.utf8)) else { return }
        switch head.t {
        case "hello":
            await reply(head.id, DemoData.hello)
        case "sessions":
            await reply(head.id, ["sessions": sessions])
        case "watch":
            guard let id = head.session, sessions.contains(where: { $0.id == id }) else {
                return await fail(head.id, "not-found", "That session is gone.")
            }
            watching = id
            await reply(head.id, Empty())
            let s = sim(id)
            await emitFrame(SnapshotOut(session: id, epoch: s.epoch, seq: s.seq, state: s.state, items: s.items, more: false,
                                        dialogs: s.dialogs, now: Date().timeIntervalSince1970 * 1000))
            if !s.started {
                sims[id]?.started = true
                switch id {
                case DemoData.liveID: play(id, DemoData.liveScript)
                case DemoData.fourID: play(id, DemoData.fourScript(s.items))
                case DemoData.chainID: play(id, DemoData.chainScript(s.items))
                default: break
                }
            }
        case "unwatch":
            watching = nil
            await reply(head.id, Empty())
        case "history":
            await reply(head.id, HistoryOut(items: [], more: false))
        case "send":
            guard let id = head.session, let message = head.text else { return await fail(head.id, "invalid", "That message can’t be sent.") }
            let busy = sim(id).state.status.isBusy
            if !(head.images ?? []).isEmpty, sim(id).state.model?.images != true { return await fail(head.id, "invalid", "This model doesn’t take images.") }
            if head.mode == "prompt" && busy { return await fail(head.id, "invalid", "It’s working on something: steer or queue instead.") }
            await reply(head.id, Empty())
            await change(id) { $0.archived = nil } // a message brings it back to the list
            let refs = (head.images ?? []).map { image in
                let ref = RemoteImageRef(id: "sent-\(images.count)", mimeType: image.mimeType)
                images[ref.id] = ImageOut(mimeType: image.mimeType, data: image.data)
                return ref
            }
            if head.mode == "prompt" {
                answer(id, message, refs, key: head.key)
            } else {
                waiting.append(Waiting(session: id, steers: head.mode == "steer", key: head.key, images: refs))
                var state = sim(id).state
                if head.mode == "steer" { state.queue.steering.append(message) } else { state.queue.followUp.append(message) }
                await emit(id, [.state(state)])
                if let key = head.key { fates[key] = .waiting }
            }
        case "changes":
            await reply(head.id, ChangesOut(files: DemoData.changes(head.session ?? "")))
        case "image":
            if let image = head.image.flatMap({ images[$0] ?? DemoData.image($0) }) { await reply(head.id, image) } else {
                await fail(head.id, "not-found", "That image is not in this session.")
            }
        case "stop":
            guard let id = head.session, sessions.contains(where: { $0.id == id }) else { return await fail(head.id, "not-found", "That session is gone.") }
            guard sim(id).state.status.isBusy else { return await reply(head.id, Empty()) }
            tasks[id]?.cancel()
            tasks[id] = nil
            var state = sim(id).state
            let queued = state.queue.steering + state.queue.followUp
            let back = waiting.filter { $0.session == id }
            let keys = back.filter(\.steers).map(\.key) + back.filter { !$0.steers }.map(\.key)
            waiting.removeAll { $0.session == id }
            state.status = .idle
            state.queue = .empty
            let ops = sim(id).items.compactMap { item -> RemoteOp? in
                guard case .tool(let tool) = item, tool.state == "running" else { return nil }
                return .put(.tool(DemoData.stopped(tool)))
            }
            await emit(id, sim(id).dialogs.map { .dialogGone(id: $0.id) } + ops
                       + [.put(.note(id: "stop-\(sim(id).seq)", text: "Stopped.", tone: "info")), .state(state)])
            for case let key? in keys { fates[key] = .returned }
            await change(id) { $0.ended = "stopped" }
            await reply(head.id, StopOut(queued: queued, keys: keys))
        case "fates":
            let asked = (head.keys ?? []).map { ($0, (fates[$0] ?? .unknown).rawValue) }
            await reply(head.id, ["fates": Dictionary(asked, uniquingKeysWith: { a, _ in a })])
        case "rename":
            guard let id = await quiet(head, evenBusy: true) else { return }
            let name = (head.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty else { return await fail(head.id, "invalid", "That name can’t be used.") }
            var state = sim(id).state
            state.title = name
            await emit(id, [.state(state)], touch: false)
            await change(id) { $0.title = name }
            await reply(head.id, Empty())
        case "archive", "unarchive":
            guard let id = await quiet(head, evenBusy: head.t == "unarchive") else { return }
            await change(id) { $0.archived = head.t == "archive" ? true : nil }
            await reply(head.id, Empty())
        case "delete":
            guard let id = await quiet(head) else { return }
            sessions.removeAll { $0.id == id }
            sims[id] = nil
            await emitFrame(SessionsOut(sessions: sessions))
            await reply(head.id, Empty())
        case "subagent":
            guard let id = head.session, let item = head.item, let index = head.index,
                  let detail = DemoData.detail(in: sim(id).items, item, index) else {
                return await fail(head.id, "not-found", "That subagent is not in this session.")
            }
            await reply(head.id, detail)
        case "answer":
            guard let id = head.session, let dialog = sim(id).dialogs.first(where: { $0.id == head.dialog }) else {
                return await fail(head.id, "already-answered", "Already answered")
            }
            await emit(id, [.dialogGone(id: dialog.id)])
            await reply(head.id, Empty())
            goOn(id, dialog.id, head.answer)
        case "folders":
            await reply(head.id, ["folders": DemoData.folders])
        case "models":
            await reply(head.id, ModelsOut(models: DemoData.models, current: DemoData.model.id))
        case "setModel":
            guard let id = head.session, let model = DemoData.models.first(where: { $0.id == head.model }) else {
                return await fail(head.id, "not-found", "That model isn’t in the demo.")
            }
            var state = sim(id).state
            state.model = model
            await emit(id, [.state(state)])
            await reply(head.id, Empty())
        case "start":
            guard let folder = DemoData.folders.first(where: { $0.id == head.folder }) else {
                return await fail(head.id, "not-found", "That folder isn’t in the demo.")
            }
            started += 1
            let id = "demo-new-\(started)"
            // A real computer needs a moment to start Pi.
            try? await Task.sleep(for: .milliseconds(900))
            sessions.insert(RemoteSession(id: id, title: String(localized: "New session"), folder: folder.name,
                                          updatedAt: Date().timeIntervalSince1970 * 1000, open: true, status: .idle, waiting: 0), at: 0)
            sims[id] = Sim(epoch: "demo", state: RemoteState(title: String(localized: "New session"), folder: folder.name, status: .idle,
                                                            model: DemoData.models.first { $0.id == head.model } ?? DemoData.model),
                           items: [], dialogs: [])
            await emitFrame(SessionsOut(sessions: sessions))
            await reply(head.id, ["session": id])
        default:
            await fail(head.id, "invalid", "The demo can’t do that.")
        }
    }

    /// The run goes on with the answer, up to its next question.
    private func goOn(_ id: String, _ dialog: String, _ answer: Head.Answer?) {
        let script = DemoData.after(dialog, value: answer?.value, confirmed: answer?.confirmed)
        tasks[id] = Task { [weak self] in
            for (delay, ops) in script {
                try? await Task.sleep(for: .milliseconds(delay))
                if Task.isCancelled { return }
                await self?.emit(id, ops)
            }
            guard let self, await self.sim(id).dialogs.isEmpty else { return }
            await self.settle(id)
        }
    }

    /// The session a request is about, unless it is gone or, for what can't be done meanwhile, works or waits.
    private func quiet(_ head: Head, evenBusy: Bool = false) async -> String? {
        guard let s = sessions.first(where: { $0.id == head.session }) else {
            await fail(head.id, "not-found", "That session is gone.")
            return nil
        }
        guard evenBusy || !s.isOccupied else {
            await fail(head.id, "busy", "This session is working or waits for an answer. Stop it first.")
            return nil
        }
        return s.id
    }

    private func change(_ id: String, _ what: (inout RemoteSession) -> Void) async {
        guard let i = sessions.firstIndex(where: { $0.id == id }) else { return }
        let before = sessions[i]
        what(&sessions[i])
        if sessions[i] != before { await emitFrame(SessionsOut(sessions: sessions)) }
    }

    // MARK: Simulations

    private func sim(_ id: String) -> Sim {
        if let s = sims[id] { return s }
        let s = DemoData.sim(for: id, sessions: sessions)
        sims[id] = s
        return s
    }

    private func play(_ id: String, _ script: [(Int, [RemoteOp])]) {
        tasks[id] = Task { [weak self] in
            for (delay, ops) in script {
                try? await Task.sleep(for: .milliseconds(delay))
                if Task.isCancelled { return }
                await self?.emit(id, ops)
            }
            await self?.settle(id)
        }
    }

    private func answer(_ id: String, _ message: String, _ images: [RemoteImageRef], key: String?) {
        tasks[id] = Task { [weak self] in
            guard let self else { return }
            let seq = await self.sim(id).seq
            var state = await self.sim(id).state
            state.status = .running
            let reply = "reply-\(seq)"
            await self.emit(id, [.put(.user(id: "user-\(seq)", text: message, images: images)), .state(state),
                                 .put(.text(id: reply, markdown: ""))])
            if let key { await self.taken(key) }
            for word in DemoData.answer(to: message.isEmpty ? String(localized: "your photo") : message).split(separator: " ", omittingEmptySubsequences: false) {
                try? await Task.sleep(for: .milliseconds(45))
                if Task.isCancelled { return }
                await self.emit(id, [.append(id: reply, text: word + " ")])
            }
            await self.settle(id)
        }
    }

    private func taken(_ key: String) async {
        fates[key] = .taken
        await emitFrame(FatesOut(fates: [key: Fate.taken.rawValue]))
    }

    /// The run ends: a queued message starts the next, otherwise it goes idle.
    private func settle(_ id: String) async {
        var state = sim(id).state
        if let next = state.queue.steering.first ?? state.queue.followUp.first {
            let steers = !state.queue.steering.isEmpty
            if !state.queue.steering.isEmpty { state.queue.steering.removeFirst() } else { state.queue.followUp.removeFirst() }
            await emit(id, [.state(state)])
            let first = waiting.firstIndex { $0.session == id && $0.steers == steers }.map { waiting.remove(at: $0) }
            answer(id, next, first?.images ?? [], key: first?.key)
            return
        }
        state.status = .idle
        await emit(id, [.state(state)])
    }

    private func emit(_ id: String, _ ops: [RemoteOp], touch: Bool = true) async {
        var s = sim(id)
        for op in ops {
            switch op {
            case .put(let item):
                if let i = s.items.firstIndex(where: { $0.id == item.id }) { s.items[i] = item } else { s.items.append(item) }
            case let .append(itemID, text):
                if let i = s.items.firstIndex(where: { $0.id == itemID }), case let .text(tid, md) = s.items[i] {
                    s.items[i] = .text(id: tid, markdown: md + text)
                }
            case .state(let state):
                s.state = state
            case .dialog(let dialog):
                s.dialogs.append(dialog)
            case .dialogGone(let gone):
                s.dialogs.removeAll { $0.id == gone }
            default:
                break
            }
        }
        s.seq += 1
        sims[id] = s
        if touch, let i = sessions.firstIndex(where: { $0.id == id }) {
            let before = sessions[i]
            sessions[i].status = s.state.status
            sessions[i].open = true
            sessions[i].updatedAt = Date().timeIntervalSince1970 * 1000
            sessions[i].waiting = s.dialogs.count
            sessions[i].waitingFor = s.dialogs.first.map { ToolApproval($0) == nil ? "question" : "approval" }
            if s.state.status.isBusy { sessions[i].ended = nil } else { sessions[i].activity = nil }
            if let asked = s.dialogs.first {
                sessions[i].activity = ToolApproval(asked).map { "wants to run \($0.subject)" } ?? asked.title
            } else if before.waiting > 0 {
                sessions[i].activity = nil
            }
            for case .put(.tool(let tool)) in ops where tool.state == "running" {
                sessions[i].activity = tool.subagents.map(DemoData.activity) ?? "running \(tool.title)"
            }
            if before.status != sessions[i].status || before.waiting != sessions[i].waiting { await emitFrame(SessionsOut(sessions: sessions)) }
        }
        if watching == id { await emitFrame(UpdateOut(session: id, epoch: s.epoch, seq: s.seq, ops: ops)) }
    }

    // MARK: Frames

    private struct OkOut<T: Encodable>: Encodable {
        var t = "ok"
        var id: String
        var data: T
    }

    private struct ErrorOut: Encodable {
        var t = "error"
        var id: String
        var code: String
        var message: String
    }

    private struct SessionsOut: Encodable {
        var t = "sessions"
        var sessions: [RemoteSession]
    }

    private struct SnapshotOut: Encodable {
        var t = "snapshot"
        var session: String
        var epoch: String
        var seq: Int
        var state: RemoteState
        var items: [RemoteItem]
        var more: Bool
        var dialogs: [RemoteDialog]
        var now: Double
    }

    private struct UpdateOut: Encodable {
        var t = "update"
        var session: String
        var epoch: String
        var seq: Int
        var ops: [RemoteOp]
    }

    private struct FatesOut: Encodable {
        var t = "fates"
        var fates: [String: String]
    }

    private struct StopOut: Encodable {
        var queued: [String]
        var keys: [String?]
    }

    private struct ModelsOut: Encodable {
        var models: [RemoteModel]
        var current: String
    }

    private struct HistoryOut: Encodable {
        var items: [RemoteItem]
        var more: Bool
    }

    private func reply<T: Encodable>(_ id: String, _ data: T) async {
        await emitFrame(OkOut(id: id, data: data))
    }

    private func fail(_ id: String, _ code: String, _ message: String) async {
        await emitFrame(ErrorOut(id: id, code: code, message: message))
    }

    private func emitFrame<T: Encodable>(_ value: T) async {
        guard let data = try? JSONEncoder().encode(value) else { return }
        await inbox.push(String(decoding: data, as: UTF8.self))
    }
}

/// What the demo shows: the same weather-cli sessions as the approved screens.
enum DemoData {
    static let liveID = "demo-1"
    static let photoID = "demo-5"

    /// The demo's own picture: a page of the notes site, with a code block that is still light.
    static func image(_ id: String) -> DemoServer.ImageOut? {
        guard id == "demo-page" else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let page = UIGraphicsImageRenderer(size: CGSize(width: 900, height: 900), format: format).image { c in
            func fill(_ hex: UInt32, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat = 8) {
                UIColor(hex: hex).setFill()
                UIBezierPath(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r).fill()
            }
            fill(0x191817, 0, 0, 900, 900, 0)
            fill(0xa9a69d, 90, 100, 420, 44)
            for (i, w) in [720, 690, 540].enumerated() { fill(0x3a3835, 90, 190 + CGFloat(i) * 44, CGFloat(w), 22) }
            fill(0xf0eee6, 90, 350, 720, 330, 24)
            for (i, w) in [380, 520, 460, 240].enumerated() { fill(i == 1 ? 0x2f6fad : 0xb9b5a8, 130 + (i == 0 || i == 3 ? 0 : 40), 395 + CGFloat(i) * 66, CGFloat(w), 26) }
            for (i, w) in [700, 610].enumerated() { fill(0x3a3835, 90, 730 + CGFloat(i) * 44, CGFloat(w), 22) }
        }
        return page.pngData().map { .init(mimeType: "image/png", data: $0.base64EncodedString()) }
    }

    static let model = RemoteModel(id: "m-1", name: "qwen3:8b", provider: "Ollama", images: false)
    static let models = [model, RemoteModel(id: "m-2", name: "Glimmer 1.5", provider: "llama.cpp", images: true)]

    static var folders: [RemoteFolder] {
        ["weather-cli", "photo-sorter", "notes-site"].enumerated().map { i, name in
            RemoteFolder(id: "f-\(i + 1)", name: name, path: "~/Projects/\(name)", lastUsed: 0)
        }
    }

    /// What the forecast session does after each answer: its tests, then the three other kinds of question.
    static func after(_ dialog: String, value: String?, confirmed: Bool?) -> [(Int, [RemoteOp])] {
        func say(_ id: String, _ text: String) -> (Int, [RemoteOp]) { (400, [.put(.text(id: id, markdown: text))]) }
        let command = "npm test -- --run src/forecast.test.ts"
        switch dialog {
        case "d-1":
            guard let value, value != "Deny" else { return [say("j-9", "I won’t run them. The command and its tests are there for you to look at.")] }
            return [
                (300, [.put(.tool(.init(id: "j-5", name: "bash", title: command, state: "running")))]),
                (1400, [.put(.tool(.init(id: "j-5", name: "bash", title: command, state: "done", seconds: 1.4,
                                         output: "✓ src/forecast.test.ts (6 tests)\n")))]),
                say("j-6", "All six tests pass."),
                (500, [.dialog(.confirm(id: "d-2", title: "Commit the forecast?", message: "This commits src/forecast.ts and src/forecast.test.ts."))])
            ]
        case "d-2":
            guard confirmed == true else { return [say("j-9", "I’ll leave the changes uncommitted.")] }
            return [(500, [.dialog(.input(id: "d-3", title: "Name of the branch", placeholder: "feature/…"))])]
        case "d-3":
            guard value != nil else { return [say("j-9", "I’ll leave the changes uncommitted.")] }
            return [(500, [.dialog(.editor(id: "d-4", title: "Edit the commit message", text: "Add a five-day forecast\n\nWith tests."))])]
        default:
            return [say("j-9", value == nil ? "I’ll leave the changes uncommitted." : "Committed. The five-day forecast is ready.")]
        }
    }

    static var hello: HelloOut {
        HelloOut(protocolVersion: Remote.protocolVersion,
                 computer: RemoteComputer(id: "demo", name: String(localized: "Demo computer"), platform: "demo", app: "demo",
                                          features: [RemoteComputer.Feature.manage, RemoteComputer.Feature.subagents, RemoteComputer.Feature.messageKeys]))
    }

    struct HelloOut: Encodable {
        var protocolVersion: Int
        var computer: RemoteComputer
        private enum CodingKeys: String, CodingKey { case protocolVersion = "protocol", computer }
    }

    static var sessions: [RemoteSession] {
        let now = Date().timeIntervalSince1970 * 1000
        return [
            RemoteSession(id: "demo-2", title: "Add a five-day forecast", folder: "weather-cli", updatedAt: now, open: true,
                          status: .running, waiting: 1, activity: "wants to run npm test", waitingFor: "approval"),
            RemoteSession(id: liveID, title: "Fix the wind chill formula", folder: "weather-cli", updatedAt: now - 60_000,
                          open: true, status: .running, waiting: 0, activity: "editing src/chill.ts"),
            RemoteSession(id: "demo-3", title: "Write the README", folder: "weather-cli", updatedAt: now - 7_200_000,
                          open: false, status: .idle, waiting: 0),
            RemoteSession(id: fourID, title: "Speed up the photo import", folder: "photo-sorter", updatedAt: now - 120_000,
                          open: true, status: .running, waiting: 0, activity: "4 subagents, 2 done"),
            RemoteSession(id: chainID, title: "Plan the move to Node 24", folder: "weather-cli", updatedAt: now - 180_000,
                          open: true, status: .running, waiting: 0, activity: "subagent 2 of 3"),
            RemoteSession(id: endedID, title: "Find what the forecast needs", folder: "weather-cli", updatedAt: now - 10_800_000,
                          open: false, status: .idle, waiting: 0, ended: "stopped"),
            RemoteSession(id: "demo-old-1", title: "Read the city list from a file", folder: "weather-cli", updatedAt: now - 1_100_000_000,
                          open: false, status: .idle, waiting: 0, archived: true),
            RemoteSession(id: "demo-old-2", title: "Move the site to a new host", folder: "notes-site", updatedAt: now - 2_000_000_000,
                          open: false, status: .idle, waiting: 0, archived: true),
            RemoteSession(id: "demo-4", title: "Group photos by month", folder: "photo-sorter", updatedAt: now - 86_400_000,
                          open: false, status: .idle, waiting: 0),
            RemoteSession(id: photoID, title: "Dark theme for code blocks", folder: "notes-site", updatedAt: now - 300_000_000,
                          open: false, status: .idle, waiting: 0)
        ]
    }

    static func sim(for id: String, sessions: [RemoteSession]) -> DemoServer.Sim {
        let meta = sessions.first { $0.id == id }
        let title = meta?.title ?? "Session"
        let folder = meta?.folder ?? "weather-cli"
        switch id {
        case liveID:
            return .init(epoch: "demo", state: RemoteState(title: title, folder: folder, status: .running, model: model,
                                                           contextUsed: 0.12, tokensPerSecond: 41),
                         items: [
                            .user(id: "i-1", text: "Wind chill is wrong below 5 km/h. It should just show the air temperature.", images: []),
                            .thinking(id: "i-2", text: "The formula is only defined from 5 km/h.", seconds: 6),
                            .tool(.init(id: "i-3", name: "read", title: "src/chill.ts", state: "done", seconds: 0.1,
                                        output: "export function windChill(\n  tempC: number,\n  windKmh: number\n): number {")),
                            .tool(.init(id: "i-4", name: "edit", title: "src/chill.ts", state: "done", seconds: 0.1,
                                        change: .init(path: "src/chill.ts", added: 4, removed: 1))),
                            .tool(.init(id: "i-4-test", name: "edit", title: "src/chill.test.ts", state: "done", seconds: 0.1,
                                        change: .init(path: "src/chill.test.ts", added: 11, removed: 0)))
                         ], dialogs: [])
        case "demo-2":
            return .init(epoch: "demo", state: RemoteState(title: title, folder: folder, status: .running, model: model),
                         items: [
                            .user(id: "j-1", text: "Add a five-day forecast command, with tests.", images: []),
                            .tool(.init(id: "j-2", name: "write", title: "src/forecast.ts", state: "done",
                                        change: .init(path: "src/forecast.ts", added: DemoData.forecast.count, removed: 0))),
                            .tool(.init(id: "j-3", name: "write", title: "src/forecast.test.ts", state: "done",
                                        change: .init(path: "src/forecast.test.ts", added: DemoData.forecastTest.count, removed: 0))),
                            .text(id: "j-4", markdown: "The command and its tests are written. I’d like to run them.")
                         ],
                         dialogs: [.select(id: "d-1", title: "Allow bash: npm test -- --run src/forecast.test.ts",
                                           options: ["Allow once", "Allow bash for this session", "Deny"])])
        case fourID:
            return .init(epoch: "demo", state: RemoteState(title: title, folder: folder, status: .running, model: model, tokensPerSecond: 41),
                         items: fourItems, dialogs: [])
        case chainID:
            return .init(epoch: "demo", state: RemoteState(title: title, folder: folder, status: .running, model: model, tokensPerSecond: 41),
                         items: chainItems, dialogs: [])
        case photoID:
            return .init(epoch: "demo", state: RemoteState(title: title, folder: folder, status: .idle, model: models[1]),
                         items: [
                            .user(id: "k-1", text: "Give code blocks a dark theme.", images: [RemoteImageRef(id: "demo-page", mimeType: "image/png")]),
                            .tool(.init(id: "k-edit", name: "edit", title: "styles/code.css", state: "done", change: .init(path: "styles/code.css", added: 3, removed: 2))),
                            .text(id: "k-2", markdown: "Done. Code blocks now follow the site’s theme, and the copy button stays visible in both.")
                         ], dialogs: [])
        case endedID:
            return .init(epoch: "demo", state: RemoteState(title: title, folder: folder, status: .idle, model: model),
                         items: endedItems, dialogs: [])
        default:
            return .init(epoch: "demo", state: RemoteState(title: title, folder: folder, status: .idle, model: model),
                         items: [
                            .user(id: "\(id)-u", text: title + ".", images: []),
                            .text(id: "\(id)-t", markdown: "Done. Here is what changed:\n\n- The new code is in place\n- Its tests pass\n\nTry it with `npm start`.")
                         ], dialogs: [])
        }
    }

    /// The rest of the wind chill run: a test run, then the answer streamed in pieces.
    static var liveScript: [(Int, [RemoteOp])] {
        var state = RemoteState(title: "Fix the wind chill formula", folder: "weather-cli", status: .running, model: model,
                                contextUsed: 0.13, tokensPerSecond: 42)
        state.status = .running
        let pieces = ["The formula only holds from 5 km/h up, ", "so `windChill()` now returns ", "the air temperature below that.\n\n",
                      "I added a test for 0, 4.9 and 5 km/h, ", "and **all three pass**."]
        var script: [(Int, [RemoteOp])] = [
            (700, [.put(.tool(.init(id: "i-5", name: "bash", title: "npm test", state: "running")))]),
            (500, [.append(id: "i-5", text: "✓ src/chill.test.ts (3 tests)\n")]),
            (1200, [.put(.tool(.init(id: "i-5", name: "bash", title: "npm test", state: "done", seconds: 1.2,
                                     output: "✓ src/chill.test.ts (3 tests)\n")))]),
            (200, [.put(.text(id: "i-6", markdown: ""))])
        ]
        for p in pieces { script.append((180, [.append(id: "i-6", text: p)])) }
        state.tokensPerSecond = 43
        state.contextUsed = 0.14
        script.append((100, [.state(state)]))
        return script
    }

    static func answer(to message: String) -> String {
        let short = message.count > 60 ? String(message.prefix(60)) + "…" : message
        return "This is the demo, so nothing runs on a real computer. With OPM Desktop on your own computer, the model would now work on “\(short)” and you would watch it here as it goes.\n\nTo use your own computer, leave the demo and pair with it."
    }
}
