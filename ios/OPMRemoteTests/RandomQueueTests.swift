import Foundation
import Testing
import UIKit
@testable import OPMRemote

/// The queue of a session in random order: sends, steers, stops, lost answers, other people's messages, words typed while
/// a message is on its way, pairing again, and iOS ending the app, against a small computer that follows Pi's rules,
/// through the app's own connection. Afterwards every word and photo that this phone sent is in exactly one place: the
/// computer has it, it waits there, or it is back in the box, as is every word that was only typed; or the app said that it can't tell, which counts only for a
/// message that the computer called `unknown`. What went with the app's memory has been said, unless the person had seen
/// it unsent in the box, or removed it.
///
/// A failure names its seed: `TEST_RUNNER_QUEUE_SEED=123` runs that one alone, `TEST_RUNNER_QUEUE_RUNS` times. `TEST_RUNNER_QUEUE_RUNS=100000` runs more.
extension AppModelTests {
    @Test func everythingSentIsInOnePlaceWhateverHappens() async throws {
        let env = ProcessInfo.processInfo.environment
        let one = env["QUEUE_SEED"].flatMap(UInt64.init)
        let runs = env["QUEUE_RUNS"].flatMap(UInt64.init)
        let seeds = 1...(runs ?? (one == nil ? 3000 : 1))
        let tally = Tally(seeds, only: one)
        // They mostly wait, so many go on at once.
        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<min(48, seeds.count) { group.addTask { await tally.plays() } }
        }
        print("queue: \(seeds.count) runs, \(tally.made) words and photos, \(tally.back) came back, \(tally.said) with a sentence, \(tally.unknown) in messages that the computer called unknown; app ended \(tally.ends) times, \(tally.owed) lost with it and said; paired again \(tally.pairs) times, \(tally.unwritten) forgotten with the pairing")
        for f in tally.faults { Issue.record("\(f)") }
        if one == nil { #expect(tally.back > seeds.count / 20 && tally.unknown < tally.made / 4 && tally.owed > seeds.count / 200, "it has to test something") }
    }
}

@MainActor
private final class Tally {
    private static let enough = ProcessInfo.processInfo.environment["QUEUE_FAULTS"].flatMap(Int.init) ?? 12
    private let last: UInt64
    private var next: UInt64
    private(set) var faults: [String] = []
    private(set) var made = 0, back = 0, said = 0, unknown = 0, ends = 0, owed = 0, pairs = 0, unwritten = 0

    private let only: UInt64?

    init(_ seeds: ClosedRange<UInt64>, only: UInt64?) {
        self.only = only
        next = seeds.lowerBound
        last = seeds.upperBound
    }

    func plays() async {
        while next <= last, faults.count < Self.enough {
            let seed = only ?? next
            next += 1
            let play = Play(seed: seed)
            await play.run()
            if let fault = play.fault { faults.append("seed \(seed): \(fault)\n  \(play.trace.joined(separator: " · "))") }
            made += play.made
            ends += play.ends
            owed += play.lossSaid.count
            pairs += play.pairs
            unwritten += play.unwritten.count
            back += play.cameBack
            said += play.said.count
            unknown += play.unknown.count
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
        /// Its key and the pairing it came over, if this phone sent it.
        let key: Key?
    }

    struct Key: Hashable { let phone: Int, id: String }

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
        var phone = 0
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
    private(set) var account: [Key: Fate] = [:]
    private(set) var late: [Key: Fate] = [:]
    /// The keys that it called `unknown`, in an answer or a push.
    private(set) var unknown: Set<String> = []
    /// Questions for fates, when those take their time.
    var thinks = false
    private var asks: [(keys: [Key], id: String, wire: Wire)] = []
    /// Each pairing makes the phone another one.
    private var phones = 1
    private var epoch = 1, seq = 0, ids = 0, log: [(seq: Int, frame: Wire.Frame)] = []
    var dice: Dice

    init(_ dice: Dice) {
        self.dice = dice
    }

    var waiting: [Message] { steering + followUp }

    func message(_ text: String, _ photos: [String] = [], key: Key? = nil) -> Message {
        ids += 1
        return Message(id: ids, text: text, photos: photos, key: key)
    }

    func has(_ key: String) -> Bool { (had + waiting).contains { $0.key?.id == key } }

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
        if let wire {
            let mine = late.filter { $0.key.phone == wire.phone }
            unknown.formUnion(mine.filter { $0.value == .unknown }.keys.map(\.id))
            if !mine.isEmpty { post(frame(["t": "fates", "fates": Self.told(mine)]), over: wire) }
        }
        late = [:]
    }

    func tellsFates() {
        for (keys, id, w) in asks where !w.closed {
            let fates = Dictionary(uniqueKeysWithValues: keys.map { ($0, late[$0] == nil ? account[$0] ?? .unknown : .waiting) })
            unknown.formUnion(fates.filter { $0.value == .unknown }.keys.map(\.id))
            answer(id, ["fates": Self.told(fates)], over: w)
        }
        asks = []
    }

    private static func told(_ fates: [Key: Fate]) -> [String: String] {
        Dictionary(uniqueKeysWithValues: fates.map { ($0.key.id, $0.value.rawValue) })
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

    /// `phone`: a stop from there. What it took out of its own is known at once, and told right after its answer.
    @discardableResult
    func stops(by phone: Int?) -> [Key] {
        let rest = waiting
        steering = []
        followUp = []
        for m in rest {
            if let key = m.key, key.phone == phone { account[key] = .returned } else { became(m, .returned) }
        }
        if !rest.isEmpty { tell([state]) }
        if running {
            running = false
            tell([state])
        }
        return rest.compactMap(\.key).filter { $0.phone == phone }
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
            if !waiting.isEmpty { data["keys"] = waiting.map { m in m.key.flatMap { $0.phone == wire.phone ? $0.id : nil } as Any? ?? NSNull() } }
            if early { answer(id, data, over: wire) }
            let keys = stops(by: wire.phone)
            if !early { answer(id, data, over: wire) }
            if !keys.isEmpty, let now = self.wire, now.phone == wire.phone {
                post(frame(["t": "fates", "fates": Self.told(Dictionary(uniqueKeysWithValues: keys.map { ($0, .returned) }))]), over: now)
            }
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

    private static let computer: [String: Any] = ["id": "c", "name": "Mac", "platform": "mac", "app": "1", "features": ["manage", "messageKeys"]]

    func hears(_ text: String, over w: Wire) {
        guard !w.closed, let body = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              let type = body["t"] as? String, let id = body["id"] as? String else { return }
        switch type {
        case "hello":
            w.phone = Int(body["token"] as! String)!
            answer(id, ["protocol": 1, "computer": Self.computer], over: w)
        case "pair":
            phones += 1
            w.phone = phones
            answer(id, ["protocol": 1, "token": "\(phones)", "computer": Self.computer], over: w)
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
            let m = message(body["text"] as! String, images, key: Key(phone: w.phone, id: body["key"] as! String))
            calls.append((.send(m, mode: body["mode"] as! String), id, w))
        case "fates":
            let keys = (body["keys"] as? [String] ?? []).map { Key(phone: w.phone, id: $0) }
            asks.append((keys, id, w))
            if !thinks { tellsFates() }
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

/// The app's defaults, for one run. What iOS leaves of an app that it ends is a copy of them.
private final class MemoryDefaults: UserDefaults {
    private let lock = NSLock()
    private var all: [String: Any]

    init(_ all: [String: Any] = [:]) {
        self.all = all
        super.init(suiteName: nil)!
    }

    var copy: MemoryDefaults { lock.withLock { MemoryDefaults(all) } }
    override func object(forKey key: String) -> Any? { lock.withLock { all[key] } }
    override func data(forKey key: String) -> Data? { object(forKey: key) as? Data }
    override func string(forKey key: String) -> String? { object(forKey: key) as? String }
    override func set(_ value: Any?, forKey key: String) { lock.withLock { all[key] = value } }
    override func removeObject(forKey key: String) { lock.withLock { all[key] = nil } }
}

/// One random run. The things it follows are photos, `p1`, `p2`…, and words, `t3`, `t4`…, each made once.
@MainActor
private final class Play {
    private(set) var trace: [String] = []
    private(set) var fault: String?
    /// Every word that was ever sent, those that aren't followed included.
    private var words: Set<String> = []
    /// What went with each message, by its key.
    private var sent: [String: Set<String>] = [:]
    private var texts: [String: [String]] = [:]
    /// Things in messages that the computer called unknown: only these may be in two places, and the app has to say so.
    var unknown: Set<String> { pi.unknown.reduce(into: []) { $0.formUnion(sent[$1] ?? []) } }
    /// Things that were in the box when the app said that they may have been sent, or that they were sent before a change.
    private(set) var said: Set<String> = [], changed: Set<String> = []
    /// Things in a box that the app left as it was when its message arrived, seen or not. If that comes back, they are
    /// there twice.
    private var leftWhole: Set<String> = []
    private(set) var made = 0, cameBack = 0, ends = 0, pairs = 0
    /// Taken out of the box by the person.
    private var dropped: Set<String> = []
    /// Seen in the box, or on a card, since they were last sent.
    private var read: Set<String> = []
    /// Seen like that when iOS ended the app, or never sent.
    private var forgiven: Set<String> = []
    /// The rest of what the app held then; and what of it has been said since.
    private var owed: Set<String> = []
    private(set) var lossSaid: Set<String> = []
    /// Not on the phone's list any more, because its computer was removed.
    private(set) var unwritten: Set<String> = []
    /// Every word and photo there ever was in the box.
    private var all: Set<String> = []
    /// Messages that the person put something else in the place of while the page said that they are being looked for;
    /// and those that the app has said since are lost.
    private var replaced: Set<String> = [], replacedSaid: Set<String> = []
    /// Messages of before the app was ended.
    private var earlier: Set<String> = []

    private var dice: Dice
    private let pi: PiModel
    private var m: AppModel
    private let tokens = MemoryTokens()
    private var defaults = MemoryDefaults()
    private let settings: AppModel.Settings
    /// Whether the computer's window stops the run now and then in this one.
    private let othersStop: Bool
    /// A question has the box's place.
    private var asked = false

    init(seed: UInt64) {
        dice = Dice(state: seed)
        othersStop = dice.chance(30)
        pi = PiModel(Dice(state: seed &+ 7_777_777))
        var settings = AppModel.Settings()
        settings.backoff = Backoff(base: 0.001, max: 0.002, jitter: 0)
        settings.returnGrace = .milliseconds(1)
        settings.repeatWithin = dice.chance(80) ? .seconds(60) : .zero
        self.settings = settings
        try? tokens.save("1", for: "c")
        PairedComputers(defaults: defaults).save([PairedComputer(id: "c", name: "Mac", host: "h", port: 1, platform: "mac")])
        PairedComputers(defaults: defaults).currentID = "c"
        m = AppModel(factory: ModelTransport(pi), tokens: tokens, defaults: defaults, settings: settings)
    }

    private static func things(_ text: String) -> [String] { text.matches(of: /\bt\d+/).map { String($0.output) } }
    private static func all(_ text: String) -> [String] { text.matches(of: /\w+/).map { String($0.output) } }
    private static func label(_ p: Photo) -> String { String(decoding: p.jpeg, as: UTF8.self) }
    private static func things(_ msg: PiModel.Message) -> [String] { msg.key == nil ? [] : things(msg.text) + msg.photos }
    private var box: [String] { Self.things(m.drafts["s"] ?? "") + m.photos(in: "s").map(Self.label) }
    private var cards: [String] { m.closed.flatMap { Self.things($0.unsent ?? "") + $0.photos.map(Self.label) } }
    /// The page with its message box is on screen.
    private var sees: Bool { m.conversation?.session == "s" && m.conversation?.isLoaded == true && !asked }

    func run() async {
        m.connect()
        await until { self.m.sessions != nil }
        m.open("s")
        await settle()
        for _ in 0..<dice.pick([4, 8, 12, 18]) where !pi.isGone && fault == nil {
            await step()
            await settle()
        }
        guard fault == nil else { return m.suspend() }
        // Everything arrives, and the person looks.
        note("END")
        asked = false
        pi.isDown = false
        pi.lags = false
        pi.thinks = false
        pi.tellsFates()
        pi.delivers()
        m.reconnectNow()
        await until { self.m.isConnected }
        while !pi.calls.isEmpty {
            pi.works()
            await settle()
        }
        pi.falls()
        if pi.isGone { m.close("s") } else { m.open("s") }
        await verify("then")
        guard fault == nil, !pi.isGone else { return m.suspend() }
        while !pi.waiting.isEmpty {
            pi.takes()
            pi.falls()
            await settle()
        }
        pi.ends()
        await verify("after the run")
        m.suspend()
    }

    // MARK: Steps

    private func step() async {
        switch Int.random(in: 0..<112, using: &dice) {
        case 0..<30: await send()
        case 30..<44: other()
        case 44..<56:
            if !pi.waiting.isEmpty { note("taken"); pi.takes() }
        case 56..<59:
            if pi.waiting.isEmpty, pi.running { note("run ends"); pi.ends() }
        case 59..<71: await stop()
        case 71..<79:
            if m.conversation == nil { await open() } else { note("close"); m.close("s") }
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
            if othersStop, pi.running { note("the window stops"); pi.stops(by: nil) }
        case 98:
            guard dice.chance(40) else { return }
            let restart = dice.chance(50)
            note(restart ? "the computer starts again" : "the session goes")
            pi.goes(restart: restart)
            if dice.chance(30) { await appEnds() }
        case 99..<105: types()
        case 105..<107:
            asked.toggle()
            note(asked ? "a question" : "answered")
        case 107..<110: await appEnds()
        default: await pairsAgain()
        }
        if dice.chance(50) { pi.falls() }
        if pi.thinks, dice.chance(40) {
            note("says what became of them")
            pi.thinks = false
            pi.tellsFates()
        }
        // Later than asked for.
        if !pi.calls.isEmpty, dice.chance(60) { note("done"); pi.works() }
        if pi.lags, dice.chance(50) { pi.delivers(dice.pick([1, 1, 2, 4])) }
    }

    private func thing(_ kind: String) -> String {
        made += 1
        all.insert("\(kind)\(made)")
        return "\(kind)\(made)"
    }

    private func open() async {
        note("open")
        let anew = m.conversation?.session != "s"
        m.open("s")
        // Before anything is typed there.
        if anew, m.composerError?.contains("Check before you send it again") == true, Set(Self.all(m.drafts["s"] ?? "") + box).isDisjoint(with: words) {
            fault = "it warns of \(box), which was never sent"
        }
    }

    private func send() async {
        guard sees, m.isConnected, !m.sending, m.returning.isEmpty else { return }
        let photo = m.photos(in: "s").count < 5 && dice.chance(50)
        if photo { m.boxPhotos["s", default: []].append(BoxPhoto(Photo(jpeg: Data(thing("p").utf8), small: UIImage()))) }
        let blank = (m.drafts["s"] ?? "").isEmpty
        if blank ? !photo || dice.chance(50) : dice.chance(30) {
            m.drafts["s", default: ""] += (blank ? dice.pick(["", "", "a ", "\n"]) : dice.pick([" ", "\n\n"])) + thing("t") + dice.pick(["", "", " ", "."])
        }
        let mode: AppModel.BusyMode = dice.chance(50) ? .steer : .queue
        note("\(mode) \"\((m.drafts["s"] ?? "").replacingOccurrences(of: "\n", with: "/"))\" \(m.photos(in: "s").map(Self.label))")
        let before = pi.calls.count
        Task { await m.send(mode) }
        await until(40) { self.pi.calls.count > before || (!self.m.sending && self.m.composerError != nil) }
        let lost = dice.chance(8) && pi.wire != nil
        if dice.chance(35) { types() }
        if lost { pi.lags = true }
        if dice.chance(60) { note("done"); pi.works() }
        guard lost else { return }
        // Its answer is lost, and the computer takes a while to say what became of it.
        note("cut")
        pi.lags = false
        pi.thinks = true
        pi.cut()
        await settle()
        if dice.chance(30) { types() }
        if dice.chance(60) { await pairsAgain() }
    }

    /// The person goes on typing, whatever is on its way.
    private func types() {
        guard sees else { return }
        let text = m.drafts["s"] ?? "", words = Self.things(text)
        switch Int.random(in: 0..<10, using: &dice) {
        case 0..<5:
            m.drafts["s"] = text + (text.isEmpty ? "" : dice.pick([" ", ", ", "\n\n"])) + thing("t")
        case 5..<7:
            guard let old = words.randomElement(using: &dice), let place = text.firstRange(of: try! Regex(old + "\\b")) else { return }
            dropped.insert(old)
            m.drafts["s"] = text.replacingCharacters(in: place, with: thing("t"))
        default:
            dropped.formUnion(box)
            for p in m.boxPhotos["s"] ?? [] { m.removePhoto(p.id, from: "s") }
            m.drafts["s"] = dice.chance(50) ? "" : thing("t")
        }
        // With less than half of it left, what is in the box is another message.
        for p in m.posted where p.stage != .there {
            let all = Self.things(p.text)
            if all.count(where: Self.things(m.drafts["s"] ?? "").contains) * 2 < all.count, p.photos.isEmpty { changed.formUnion(all) }
            let left = Set(Self.all(m.drafts["s"] ?? "") + m.photos(in: "s").map(Self.label))
            if p.stage == .looking, left.isDisjoint(with: Self.all(p.text) + p.photos.map(Self.label)) { replaced.insert(p.key) }
        }
        note("types \"\((m.drafts["s"] ?? "").replacingOccurrences(of: "\n", with: "/"))\"")
    }

    /// iOS ends the app without a word to it. The list of messages on their way is all that is left.
    private func appEnds() async {
        note("the app ends")
        listen()
        ends += 1
        let going = m.posted.filter { $0.stage == .sending || $0.stage == .looking }.reduce(into: Set<String>()) { $0.formUnion(Self.things(of: $1)) }
        let everSent = sent.values.reduce(into: Set<String>()) { $0.formUnion($1) }
        let held = Set(box + cards).union(m.posted.flatMap(Self.things(of:)))
        let known = Set(box + cards).filter { !going.contains($0) && (read.contains($0) || !everSent.contains($0)) }
        forgiven.formUnion(known.union(held.intersection(unwritten)))
        owed.formUnion(held.subtracting(known))
        earlier.formUnion(sent.keys)
        read = []
        asked = false
        defaults = defaults.copy
        let old = m
        pi.cut()
        old.suspend()
        m = AppModel(factory: ModelTransport(pi), tokens: tokens, defaults: defaults, settings: settings)
        m.connect()
        pi.delivers()
        await until(60) { self.m.sessions != nil }
    }

    /// With the computer removed first, or not. Its account of this phone's messages is nobody's any more.
    private func pairsAgain() async {
        guard !pi.isDown else { return }
        let removes = dice.chance(60)
        note(removes ? "removed and paired again" : "paired again")
        listen()
        pairs += 1
        pi.lags = false
        pi.delivers()
        if removes {
            // The list is only for paired computers; what the app still holds goes on it again.
            replaced = []
            unwritten.formUnion(owed.subtracting(lossSaid).union(Set(box + cards).subtracting(read)).subtracting(m.posted.flatMap(Self.things(of:))))
            m.remove("c")
        }
        asked = false
        Task { await m.pair(with: #"{"v":1,"host":"h","port":1,"name":"Mac","code":"x"}"#) }
        await until(200) { self.m.isConnected && self.m.sessions != nil }
        if pi.thinks || dice.chance(60) { await open() }
    }

    /// From the window or another phone.
    private func other() {
        let msg = pi.message(dice.pick(["", "", "a", "b"]), dice.chance(50) ? ["x"] : [])
        let mode = pi.running ? dice.pick(["steer", "followUp"]) : "prompt"
        note("other's \(mode) \"\(msg.text)\"")
        pi.gets(msg, mode)
    }

    private func stop() async {
        guard m.isConnected, !m.stopping.contains("s") else { return }
        let before = pi.calls.count
        if m.conversation != nil {
            guard sees else { return }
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

    // MARK: The rule

    private func wrong() -> String? {
        let excused = said.intersection(unknown).union(changed)
        let warned = Set(m.closed.filter(\.maybeSent).flatMap { Self.things($0.unsent ?? "") + $0.photos.map(Self.label) })
        let on = (pi.had + pi.waiting).flatMap(Self.things), here = box + cards
        // What the person took out while it was being looked for, and Pi never got.
        if let key = replaced.subtracting(replacedSaid).first(where: { !pi.has($0) && (sent[$0] ?? []).isDisjoint(with: on + here) }) {
            return "\(sent[key] ?? []) never arrived, isn't in the box, and nothing says so"
        }
        for p in all.union(here).sorted() {
            let there = on.count { $0 == p }, back = here.count { $0 == p }
            if there > 1, !excused.contains(p) { return "\(p) was sent \(there) times" }
            if there + back == 0, !dropped.contains(p), !forgiven.contains(p), !unwritten.contains(p), !lossSaid.contains(p) {
                return owed.contains(p) ? "\(p) went with the app, and nothing says so" : "\(p) is nowhere"
            }
            if back > 1, !excused.contains(p), !leftWhole.contains(p) { return "\(p) is in the box \(back) times" }
            if there > 0, back > 0, !excused.contains(p), !warned.contains(p) { return "\(p) is on the computer and in the box, and nothing says so" }
        }
        return nil
    }

    private func verify(_ when: String) async {
        // Looking for something lost takes a few moments.
        for i in 0..<250 {
            await settle()
            pi.works()
            if i > 5, !m.sending, m.stopping.isEmpty, wrong() == nil { break }
        }
        guard fault == nil else { return }
        fault = wrong().map { "\(when), \($0). Box \(box), cards \(cards), had \(pi.had.map(Self.things)), waits \(pi.waiting.map(Self.things)), says \(m.composerError ?? "nothing"), holds \(m.posted.map { "\(Self.things(of: $0)) \($0.stage)" }), sending \(m.sending)" }
        cameBack += box.count
    }

    private func note(_ what: String) {
        trace.append(what)
        if Self.tells { print("  \(what) | box \(box) posted \(m.posted.map { "\(Self.things(of: $0)) \($0.stage)" }) says \(m.composerError ?? "") live \(m.isConnected)") }
    }
    private static let tells = ProcessInfo.processInfo.environment["QUEUE_SEED"] != nil

    private static func things(of p: Posted) -> [String] { things(p.text) + p.photos.map(label) }

    private func settle() async {
        listen()
        try? await Task.sleep(for: .milliseconds(2))
        for _ in 0..<8 {
            await Task.yield()
            listen()
        }
    }

    private func listen() {
        var going: Set<String> = []
        for p in m.posted {
            let all = Self.things(of: p)
            sent[p.key] = Set(all)
            texts[p.key] = Self.all(p.text)
            words.formUnion(all + Self.all(p.text))
            if p.stage != .unsure { going.formUnion(all) }
        }
        read.subtract(going)
        // Given back after all; or what is in the box now has half of its words, and passes for it.
        let now = Set(Self.all(m.drafts["s"] ?? ""))
        for key in replaced {
            let its = texts[key] ?? []
            if !(sent[key] ?? []).isDisjoint(with: box + cards) || !its.isEmpty && its.count(where: now.contains) * 2 >= its.count { replaced.remove(key) }
        }
        if (m.notes["s"] ?? m.composerError ?? "").contains(AppModel.sentAsItWas) { leftWhole.formUnion(box) }
        if sees {
            m.sawBox()
            read.formUnion(Set(box).subtracting(going))
            hears(m.composerError ?? "", with: box)
        } else if m.conversation == nil {
            m.sawCards()
            read.formUnion(cards)
            for c in m.closed {
                hears(c.said ?? "", with: [])
                if c.maybeSent { said.formUnion(Self.things(c.unsent ?? "") + c.photos.map(Self.label)) }
            }
        }
    }

    /// What the person reads, and whether it is true.
    private func hears(_ sentence: String, with box: [String]) {
        if sentence.contains("Check before you send it again") {
            said.formUnion(box)
            replacedSaid.formUnion(m.posted.filter { $0.stage == .unsure }.map(\.key))
        }
        if sentence.contains(AppModel.sentAsItWas) { changed.formUnion(box) }
        if sentence.contains("no longer in the message box") {
            replacedSaid.formUnion(replaced)
            if sent.keys.allSatisfy(pi.has), pi.unknown.isEmpty { fault = "it says \"\(sentence)\", and Pi has them all" }
        }
        guard sentence.contains("before the app was closed") else { return }
        lossSaid.formUnion(owed)
        replacedSaid.formUnion(replaced.intersection(earlier))
        let missing = earlier.contains { !pi.has($0) }
        if sentence.contains("before the app was closed didn’t reach Pi") ? !missing : sentence.contains("before the app was closed may not have") && !missing && earlier.isDisjoint(with: pi.unknown) {
            fault = "it says \"\(sentence)\", and all of them are there"
        }
    }

    private func until(_ tries: Int = 500, _ done: () -> Bool) async {
        for _ in 0..<tries where !done() {
            listen()
            try? await Task.sleep(for: .milliseconds(1))
        }
    }
}
