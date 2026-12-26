import Foundation
import Testing
import UIKit
@testable import OPMRemote

/// The queue of a session in random order: sends, steers, stops, lost answers and other people's messages, against a small
/// computer that follows Pi's rules, through the app's own connection. Afterwards every photo that this phone sent is in
/// exactly one place: the computer has it, it waits there, or it is back in the box; or the app said that it can't tell.
/// The computer keeps the account of design v15; in one run of eight it is an older one that doesn't.
///
/// A failure names its seed: `TEST_RUNNER_QUEUE_SEED=123` runs that one alone. `TEST_RUNNER_QUEUE_RUNS=100000` runs more.
extension AppModelTests {
    @Test func everyPhotoIsInOnePlaceWhateverHappens() async throws {
        let env = ProcessInfo.processInfo.environment
        let one = env["QUEUE_SEED"].flatMap(UInt64.init)
        let seeds = one.map { $0...$0 } ?? 1...(env["QUEUE_RUNS"].flatMap(UInt64.init) ?? 3000)
        let tally = Tally(seeds)
        // They mostly wait, so many go on at once.
        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<min(48, seeds.count) { group.addTask { await tally.plays() } }
        }
        print("queue: \(seeds.count) runs, \(tally.photos) photos, \(tally.back) came back, \(tally.said) with a sentence, left out: \(tally.excepted)")
        for f in tally.faults { Issue.record("\(f)") }
        if one == nil { #expect(tally.back > seeds.count / 20 && tally.excepted.values.reduce(0, +) < tally.photos / 10, "it has to test something") }
    }
}

@MainActor
private final class Tally {
    private static let enough = ProcessInfo.processInfo.environment["QUEUE_FAULTS"].flatMap(Int.init) ?? 12
    private let last: UInt64
    private var next: UInt64
    private(set) var faults: [String] = []
    private(set) var excepted: [String: Int] = [:]
    private(set) var photos = 0, back = 0, said = 0

    init(_ seeds: ClosedRange<UInt64>) {
        next = seeds.lowerBound
        last = seeds.upperBound
    }

    func plays() async {
        while next <= last, faults.count < Self.enough {
            let seed = next
            next += 1
            let play = Play(seed: seed)
            await play.run()
            if let fault = play.fault { faults.append("seed \(seed): \(fault)\n  \(play.trace.joined(separator: " · "))") }
            for why in play.excepted.values { excepted[why, default: 0] += 1 }
            photos += play.made
            back += play.cameBack
            said += play.said.count
        }
    }
}

/// SplitMix64: the same numbers for the same seed.
private struct Dice: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
    mutating func chance(_ percent: Int) -> Bool { Int.random(in: 0..<100, using: &self) < percent }
    mutating func pick<T>(_ list: [T]) -> T { list.randomElement(using: &self)! }
}

/// One session of a computer: Pi takes what steers first, then what was queued, each in the order sent, one by one. A stop
/// hands back the rest, as texts.
@MainActor
private final class PiModel {
    struct Message {
        let id: Int
        let text: String
        let photos: [String]
        let mine: Bool
        /// Its key, if this phone sent it and the computer takes keys.
        let key: String?
    }

    enum Call {
        case send(Message, mode: String)
        case stop
    }

    /// What goes over one connection.
    final class Wire {
        /// `more`: the next one follows at once.
        struct Frame { let json: String; let more: Bool }
        var out: [Frame] = []
        var buffer: [String] = []
        var reader: CheckedContinuation<String, Error>?
        var closed = false
        var watches = false
    }

    private(set) var wire: Wire?
    var lags = false
    /// Nobody answers.
    var isDown = false
    private(set) var isGone = false
    private(set) var running = true
    private(set) var steering: [Message] = []
    private(set) var followUp: [Message] = []
    /// Taken up: in the conversation.
    private(set) var had: [Message] = []
    /// Asked for and not done yet.
    private(set) var calls: [(call: Call, id: String, wire: Wire)] = []
    /// What became of each message that came with a key, and last words that it can't say yet.
    private(set) var account: [String: Fate] = [:]
    private(set) var late: [String: Fate] = [:]
    /// Whether it keeps that account at all.
    let keeps: Bool
    private var epoch = 1, seq = 0, ids = 0, log: [(seq: Int, frame: Wire.Frame)] = []
    var dice: Dice

    init(_ dice: Dice, keeps: Bool) {
        self.dice = dice
        self.keeps = keeps
    }

    var waiting: [Message] { steering + followUp }

    func message(_ text: String, _ photos: [String] = [], mine: Bool = false, key: String? = nil) -> Message {
        ids += 1
        return Message(id: ids, text: text, photos: photos, mine: mine, key: key)
    }

    /// Writes down the last word on it and tells the phone, in no fixed order with the news of the conversation. It may
    /// need a moment, and now and then it can't say.
    private func became(_ m: Message, _ fate: Fate) {
        guard let key = m.key else { return }
        late[key] = dice.chance(1) ? .unknown : fate
        if dice.chance(70) { falls() }
    }

    func falls() {
        guard !late.isEmpty else { return }
        account.merge(late) { _, new in new }
        if let wire { post(frame(["t": "fates", "fates": late.mapValues(\.rawValue)]), over: wire) }
        late = [:]
    }

    // MARK: Pi

    /// Nil when it took it, otherwise why not.
    @discardableResult
    func gets(_ m: Message, _ mode: String) -> String? {
        if mode == "prompt" {
            if running { return "It’s working on something: steer or queue instead." }
            running = true
            shows(m)
        } else {
            guard running else { return "It has already finished: send it as a new message." }
            if mode == "steer" { steering.append(m) } else { followUp.append(m) }
            if let key = m.key { account[key] = .waiting }
            tell([state])
        }
        return nil
    }

    /// The first in line: it leaves the queue, and shows a moment later.
    func takes() {
        guard let m = steering.first ?? followUp.first else { return }
        if steering.isEmpty { followUp.removeFirst() } else { steering.removeFirst() }
        tell([state], more: true)
        shows(m)
    }

    func ends() {
        guard running, waiting.isEmpty else { return }
        running = false
        tell([state])
    }

    /// `mine`: a stop of the phone. What it took out is known at once, and told right after its answer.
    @discardableResult
    func stops(mine: Bool) -> [String] {
        let rest = waiting
        steering = []
        followUp = []
        for m in rest {
            if mine, let key = m.key { account[key] = .returned } else { became(m, .returned) }
        }
        if !rest.isEmpty { tell([state]) }
        if running {
            running = false
            tell([state])
        }
        return rest.compactMap(\.key)
    }

    /// OPM Desktop reads the session again: other ids for everything.
    func renumbers() {
        epoch += 1
        seq = 0
        log = []
        if let wire, wire.watches { post(snapshot, over: wire) }
    }

    /// The session is closed, or the whole app starts again: then it knows nothing of before.
    func goes(restart: Bool) {
        for m in waiting { became(m, .returned) }
        falls()
        steering = []
        followUp = []
        if restart { account = [:] }
        isGone = true
        cut()
    }

    private func shows(_ m: Message) {
        had.append(m)
        let first = dice.chance(50)
        if first { became(m, .taken) }
        tell([["op": "put", "item": item(had.count - 1)], state])
        if !first { became(m, .taken) }
    }

    // MARK: The server

    /// Does what was asked for first. The answer can come before or after the news of it.
    func works() {
        guard !calls.isEmpty else { return }
        let (call, id, wire) = calls.removeFirst()
        guard !isGone else { return refuse(id, over: wire, "not-found") }
        let early = dice.chance(30)
        switch call {
        case let .send(m, mode):
            if let key = m.key, account[key] != nil || late[key] != nil {
                answer(id, [:], over: wire)
            } else if early, mode != "prompt", running {
                answer(id, [:], over: wire)
                gets(m, mode)
            } else if let why = gets(m, mode) {
                refuse(id, over: wire, "failed", why)
            } else {
                answer(id, [:], over: wire)
            }
        case .stop:
            var data: [String: Any] = waiting.isEmpty ? [:] : ["queued": waiting.map(\.text)]
            if keeps, !waiting.isEmpty { data["keys"] = waiting.map { $0.key as Any? ?? NSNull() } }
            if early { answer(id, data, over: wire) }
            let keys = stops(mine: true)
            if !early { answer(id, data, over: wire) }
            if !keys.isEmpty, let now = self.wire { post(frame(["t": "fates", "fates": Dictionary(uniqueKeysWithValues: keys.map { ($0, "returned") })]), over: now) }
        }
    }

    /// The connection is gone, with what was on its way. What was asked for may still be done.
    func cut() {
        guard let wire else { return }
        calls.removeAll { _ in dice.chance(50) }
        close(wire)
        self.wire = nil
    }

    func opens() throws -> Wire {
        guard !isDown else { throw TransportError.unreachable("down") }
        let w = Wire()
        wire = w
        return w
    }

    func close(_ w: Wire) {
        w.closed = true
        w.out = []
        w.reader?.resume(throwing: TransportError.closed(code: nil))
        w.reader = nil
    }

    func next(_ w: Wire) async throws -> String {
        if !w.buffer.isEmpty { return w.buffer.removeFirst() }
        if w.closed { throw TransportError.closed(code: nil) }
        return try await withCheckedThrowingContinuation { w.reader = $0 }
    }

    func hears(_ text: String, over w: Wire) {
        guard !w.closed, let body = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              let type = body["t"] as? String, let id = body["id"] as? String else { return }
        switch type {
        case "hello":
            answer(id, ["protocol": 1, "computer": ["id": "c", "name": "Mac", "platform": "mac", "app": "1", "features": keeps ? ["manage", "messageKeys"] : ["manage"]]], over: w)
        case "sessions":
            func row(_ id: String, _ status: String) -> [String: Any] {
                ["id": id, "status": status, "title": "t", "folder": "f", "updatedAt": 1, "open": true, "waiting": 0]
            }
            answer(id, ["sessions": [row("other", "idle")] + (isGone ? [] : [row("s", running ? "running" : "idle")])], over: w)
        case "watch":
            guard !isGone else { return refuse(id, over: w, "not-found") }
            w.watches = true
            if body["epoch"] as? String == "e\(epoch)", let after = body["after"] as? Int, after <= seq {
                for u in log where u.seq > after { post(u.frame, over: w) }
            } else {
                post(snapshot, over: w)
            }
            answer(id, [:], over: w)
        case "unwatch":
            w.watches = false
            answer(id, [:], over: w)
        case "send":
            let images = (body["images"] as? [[String: String]] ?? []).map { String(decoding: Data(base64Encoded: $0["data"]!)!, as: UTF8.self) }
            let m = message(body["text"] as! String, images, mine: true, key: body["key"] as? String)
            calls.append((.send(m, mode: body["mode"] as! String), id, w))
        case "fates":
            let keys = body["keys"] as? [String] ?? []
            let fates = keys.map { ($0, (late[$0] == nil ? account[$0] ?? .unknown : .waiting).rawValue) }
            answer(id, ["fates": Dictionary(uniqueKeysWithValues: fates)], over: w)
        case "stop":
            calls.append((.stop, id, w))
        default:
            refuse(id, over: w, "invalid")
        }
    }

    /// Passes on so many frames of those that wait to go out.
    func delivers(_ n: Int = .max) {
        guard let wire else { return }
        var left = n
        while left > 0, !wire.out.isEmpty {
            let f = wire.out.removeFirst()
            if let r = wire.reader {
                wire.reader = nil
                r.resume(returning: f.json)
            } else {
                wire.buffer.append(f.json)
            }
            if !f.more { left -= 1 }
        }
    }

    private var state: [String: Any] { ["op": "state", "state": stateValue] }
    private var stateValue: [String: Any] {
        ["title": "t", "folder": "f", "status": running ? "running" : "idle", "queue": ["steering": steering.map(\.text), "followUp": followUp.map(\.text)]]
    }

    private func item(_ i: Int) -> [String: Any] {
        ["id": "e\(epoch)-\(i)", "kind": "user", "text": had[i].text, "images": had[i].photos.map { ["id": $0, "mimeType": "image/jpeg"] }]
    }

    private var snapshot: Wire.Frame {
        frame(["t": "snapshot", "session": "s", "epoch": "e\(epoch)", "seq": seq, "state": stateValue, "items": had.indices.map(item), "more": false, "dialogs": [Any]()])
    }

    private func tell(_ ops: [[String: Any]], more: Bool = false) {
        seq += 1
        let f = frame(["t": "update", "session": "s", "epoch": "e\(epoch)", "seq": seq, "ops": ops], more: more)
        log.append((seq, f))
        if let wire, wire.watches { post(f, over: wire) }
    }

    private func answer(_ id: String, _ data: [String: Any], over w: Wire) { post(frame(["t": "ok", "id": id, "data": data]), over: w) }

    private func refuse(_ id: String, over w: Wire, _ code: String, _ why: String = "No.") {
        post(frame(["t": "error", "id": id, "code": code, "message": why]), over: w)
    }

    private func frame(_ body: [String: Any], more: Bool = false) -> Wire.Frame {
        let json = String(decoding: try! JSONSerialization.data(withJSONObject: body), as: UTF8.self)
        return Wire.Frame(json: json, more: more)
    }

    private func post(_ f: Wire.Frame, over w: Wire) {
        guard !w.closed else { return }
        w.out.append(f)
        if !lags, w === wire { delivers() }
    }
}

private final class ModelTransport: RemoteTransport, TransportFactory, @unchecked Sendable {
    private let pi: PiModel
    @MainActor private var wire: PiModel.Wire?

    init(_ pi: PiModel) { self.pi = pi }

    func make(host: String, port: Int) -> RemoteTransport { ModelTransport(pi) }
    @MainActor func open() async throws { wire = try pi.opens() }
    @MainActor func send(_ text: String) async throws {
        guard let wire, !wire.closed else { throw TransportError.closed(code: nil) }
        pi.hears(text, over: wire)
    }
    @MainActor func receive() async throws -> String {
        guard let wire else { throw TransportError.closed(code: nil) }
        return try await pi.next(wire)
    }
    func ping(timeout: Duration) async throws {}
    func close(code: Int) { Task { @MainActor in if let wire { pi.close(wire) } } }
}

/// One random run.
@MainActor
private final class Play {
    private(set) var trace: [String] = []
    private(set) var fault: String?
    /// Photos whose place can't be known, with the reason.
    private(set) var excepted: [String: String] = [:]
    /// Photos that were in the box when the app said that they may have been sent.
    private(set) var said: Set<String> = []
    private(set) var made = 0
    private(set) var cameBack = 0

    private var dice: Dice
    private let pi: PiModel
    private let m: AppModel
    /// Whether the computer's window stops the run now and then in this one.
    private let othersStop: Bool
    /// An older computer doesn't say whose photos show up: there, nothing is sure once others send some.
    private let othersHavePhotos: Bool

    private static let tokens: TokenStore = {
        let t = MemoryTokens()
        try? t.save("token", for: "c")
        return t
    }()

    private static let defaults: UserDefaults = {
        let d = UserDefaults(suiteName: "opm-test-queue")!
        PairedComputers(defaults: d).save([PairedComputer(id: "c", name: "Mac", host: "h", port: 1, platform: "mac")])
        PairedComputers(defaults: d).currentID = "c"
        return d
    }()

    init(seed: UInt64) {
        dice = Dice(state: seed)
        othersStop = dice.chance(30)
        pi = PiModel(Dice(state: seed &+ 7_777_777), keeps: !dice.chance(12))
        othersHavePhotos = pi.keeps || dice.chance(50)
        if !pi.keeps { trace.append("an older computer\(othersHavePhotos ? ", and others' photos" : "")") }
        var settings = AppModel.Settings()
        settings.backoff = Backoff(base: 0.001, max: 0.002, jitter: 0)
        settings.confirmGrace = .milliseconds(3)
        settings.returnGrace = .milliseconds(1)
        settings.repeatWithin = dice.chance(80) ? .seconds(60) : .zero
        m = AppModel(factory: ModelTransport(pi), tokens: Self.tokens, defaults: Self.defaults, settings: settings)
    }

    private var box: [String] { m.photos(in: "s").map(Self.label) }
    private var cards: [ClosedSession] { m.closed.filter { $0.session == "s" } }
    private static func label(_ p: Photo) -> String { String(decoding: p.jpeg, as: UTF8.self) }

    func run() async {
        m.connect()
        await until { self.m.sessions != nil }
        m.open("s")
        await settle()
        for _ in 0..<dice.pick([4, 8, 12, 18]) where !pi.isGone {
            await step()
            await settle()
        }
        // Everything arrives, and the person looks.
        trace.append("END")
        pi.isDown = false
        pi.lags = false
        pi.delivers()
        m.reconnectNow()
        await until { self.m.isConnected }
        while !pi.calls.isEmpty {
            pi.works()
            await settle()
        }
        pi.falls()
        if !pi.isGone { m.open("s") }
        await verify("then", running: pi.running)
        guard fault == nil, !pi.isGone else { return m.suspend() }
        while !pi.waiting.isEmpty {
            pi.takes()
            pi.falls()
            await settle()
        }
        pi.ends()
        await verify("after the run", running: false)
        m.suspend()
    }

    // MARK: Steps

    private func step() async {
        switch Int.random(in: 0..<100, using: &dice) {
        case 0..<30: await send()
        case 30..<44: other()
        case 44..<56:
            if !pi.waiting.isEmpty { note("taken"); pi.takes() }
        case 56..<59:
            if pi.waiting.isEmpty, pi.running { note("run ends"); pi.ends() }
        case 59..<71: await stop()
        case 71..<79:
            if m.conversation == nil { note("open"); m.open("s") } else { note("close"); m.close("s") }
        case 79..<85:
            if pi.wire != nil {
                pi.isDown = dice.chance(40)
                note(pi.isDown ? "cut, down" : "cut")
                pi.cut()
            }
        case 85..<89:
            if pi.isDown { note("up"); pi.isDown = false }
        case 89..<92: note("new epoch"); pi.renumbers()
        case 92..<97:
            pi.lags.toggle()
            note(pi.lags ? "slow" : "fast")
            if !pi.lags { pi.delivers() }
        case 97:
            if othersStop, pi.running { note("the window stops"); pi.stops(mine: false) }
        case 98:
            guard dice.chance(40) else { return }
            let restart = dice.chance(50)
            note(restart ? "the computer starts again" : "the session goes")
            pi.goes(restart: restart)
        default: break
        }
        if dice.chance(50) { pi.falls() }
        // Later than asked for.
        if !pi.calls.isEmpty, dice.chance(60) { note("done"); pi.works() }
        if pi.lags, dice.chance(50) { pi.delivers(dice.pick([1, 1, 2, 4])) }
    }

    private func send() async {
        guard m.conversation?.session == "s", m.conversation?.isLoaded == true, m.isConnected, !m.sending, m.returning.isEmpty else { return }
        let text = dice.pick(["", "", "a", "a", "b"])
        if box.count < 5, dice.chance(box.isEmpty && text.isEmpty ? 100 : 75) {
            made += 1
            m.boxPhotos["s", default: []].append(BoxPhoto(Photo(jpeg: Data("p\(made)".utf8), small: UIImage())))
        }
        let blank = (m.drafts["s"] ?? "").isEmpty
        if blank || dice.chance(30) { m.drafts["s"] = text }
        let mode: AppModel.BusyMode = dice.chance(50) ? .steer : .queue
        let words = m.drafts["s"] ?? "", sent = box
        guard !sent.isEmpty || !words.isEmpty else { return }
        note("\(mode) \"\(words.replacingOccurrences(of: "\n", with: "/"))\" \(sent)")
        if !pi.keeps, othersHavePhotos { except(sent, "an older computer, and others' photos") }
        let before = pi.calls.count
        Task { await m.send(mode) }
        await until(40) { self.pi.calls.count > before || (!self.m.sending && self.m.composerError != nil) }
        if dice.chance(60) { note("done"); pi.works() }
    }

    /// From the window or another phone.
    private func other() {
        let msg = pi.message(dice.pick(["", "", "a", "b"]), othersHavePhotos && dice.chance(50) ? ["x"] : [])
        let mode = pi.running ? dice.pick(["steer", "followUp"]) : "prompt"
        note("other's \(mode) \"\(msg.text)\"")
        pi.gets(msg, mode)
    }

    private func stop() async {
        guard m.isConnected, !m.stopping.contains("s") else { return }
        let before = pi.calls.count
        if m.conversation != nil {
            guard m.conversation?.isLoaded == true else { return }
            note("stop")
            Task { await m.stop() }
        } else {
            guard let row = m.shownSessions?.first(where: { $0.id == "s" }) else { return }
            note("stop from the list")
            Task { await m.stop(row) }
        }
        await until(40) { self.pi.calls.count > before }
        if dice.chance(50) { note("done"); pi.works() }
    }

    private func except(_ photos: [String], _ why: String) {
        for p in photos where excepted[p] == nil { excepted[p] = why }
    }

    // MARK: The rule

    /// `running`: with an older computer the phone holds on to photos until the run ends, and only then can tell.
    private func wrong(running: Bool) -> String? {
        let held = running && !pi.keeps ? m.posted.filter { $0.stage == .there }.flatMap { $0.photos.map(Self.label) } : []
        let there = pi.had.filter(\.mine).flatMap(\.photos), waits = pi.waiting.filter(\.mine).flatMap(\.photos)
        let here = box + cards.flatMap { $0.photos.map(Self.label) }
        for n in 1...max(1, made) where made > 0 {
            let p = "p\(n)"
            guard excepted[p] == nil else { continue }
            let on = (there + waits).filter { $0 == p }.count, back = here.filter { $0 == p }.count
            if on > 1, !said.contains(p) { return "\(p) was sent \(on) times" }
            if on + back == 0, !held.contains(p) { return "\(p) is nowhere" }
            if back > 1 { return "\(p) is in the box \(back) times" }
            if on > 0, back > 0, !said.contains(p) { return "\(p) is on the computer and in the box, and nothing says so" }
        }
        return nil
    }

    private func verify(_ when: String, running: Bool) async {
        // Looking for something lost takes a few moments.
        for i in 0..<250 {
            await settle()
            pi.works()
            if i > 5, !m.sending, m.stopping.isEmpty, wrong(running: running) == nil { break }
        }
        fault = wrong(running: running).map { "\(when), \($0). Box \(box), had \(pi.had.map(\.photos)), waits \(pi.waiting.map(\.photos)), says \(m.composerError ?? "nothing"), holds \(m.posted.map { "\($0.photos.map(Self.label)) \($0.stage)" }), sending \(m.sending)" }
        cameBack += box.count
    }

    private func note(_ what: String) {
        trace.append(what)
        if Self.tells { print("  \(what) | box \(box) posted \(m.posted.map { "\($0.photos.map(Self.label)) \($0.stage)" }) says \(m.composerError ?? "") live \(m.isConnected)") }
    }
    private static let tells = ProcessInfo.processInfo.environment["QUEUE_SEED"] != nil

    private func settle() async {
        listen()
        try? await Task.sleep(for: .milliseconds(2))
        for _ in 0..<8 {
            await Task.yield()
            listen()
        }
    }

    private func listen() {
        if m.composerError?.contains("Check before you send it again") == true { said.formUnion(box) }
        for c in cards where c.maybeSent { said.formUnion(c.photos.map(Self.label)) }
    }

    private func until(_ tries: Int = 500, _ done: () -> Bool) async {
        for _ in 0..<tries where !done() {
            listen()
            try? await Task.sleep(for: .milliseconds(1))
        }
    }
}
