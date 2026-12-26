import Foundation

/// The messages that wait in one session, whoever sent them, with the photos of those that this phone sent: the computer
/// tells only their texts, and a photo alone has none.
///
/// Pi takes them in one order: those that steer first, then those that were queued, each in the order sent. So every
/// message has its place, and what a stop hands back is the end of that line. Texts are never enough to tell two apart.
@MainActor
struct QueueLine {
    private struct Waiting {
        let id: Int
        /// Nil for one that was never seen waiting.
        let steers: Bool?
        let key: String
        /// This phone sent it, and knows that it arrived.
        var mine = false
        var photos: [Photo] = []
        /// The conversation has it, though the queue as it was last seen still does.
        var shown = false
    }

    /// In the queue as it was last seen: in the order Pi takes them.
    private var steering: [Waiting] = []
    private var followUp: [Waiting] = []
    /// Out of the queue, and not in the conversation: about to show there, or taken out by a stop.
    private var gone: [Waiting] = []
    /// In the conversation. Kept while a message of this phone is on its way, which may be one of them.
    private var arrived: [Waiting] = []
    /// This phone's, known to have arrived and not seen anywhere yet.
    private var due: [Waiting] = []
    /// The queue was emptied since the last stop went out.
    private var emptied = false

    private var epoch: String?
    private var seen: Set<String> = []
    private var said: [String: Int] = [:]
    private var started = false

    /// What the next message in line gets; one that is sent now gets this or a later one.
    private(set) var next = 0

    /// Photos of messages that may still wait.
    var photos: [Photo] { (gone + steering + followUp + due).filter { !$0.shown }.flatMap(\.photos) }

    /// Older history isn't news.
    mutating func ignore(_ older: [RemoteItem]) {
        for m in Self.messages(older) where seen.insert(m.id).inserted { said[m.key, default: 0] += 1 }
    }

    mutating func stopGoesOut() { emptied = false }

    /// Takes in what the conversation and its queue hold now. `sending`: a message of this phone is on its way.
    /// `stopping`: a stop is, or its answer was lost.
    mutating func follow(_ store: ConversationStore, sending: Bool = false, stopping: Bool = false) {
        guard store.isLoaded else { return }
        if !sending { arrived = [] }
        for key in news(store) { take(key) }
        let waited = !steering.isEmpty || !followUp.isEmpty || !due.isEmpty
        let queue = store.state?.queue ?? .empty
        steering = align(steering, with: queue.steering, steers: true)
        followUp = align(followUp, with: queue.followUp, steers: false)
        if waited, steering.isEmpty, followUp.isEmpty { emptied = true }
        // The run is over: what is still nowhere was taken back on the computer.
        if !stopping, !sending, store.state?.status.isBusy != true {
            gone = []
            due = []
        }
    }

    /// A message of this phone is on the computer. `place` is `next` from before it was sent. `answered`: the computer
    /// has just said so, a moment after it put it in line; otherwise it was found there later.
    mutating func isMine(_ message: Unconfirmed, answered: Bool) {
        guard message.mode != .prompt else { return }
        let key = Baseline.key(message.text), steers = message.mode == .steer
        func fits(_ w: Waiting) -> Bool { !w.mine && w.id >= message.place && w.key == key && (w.steers ?? steers) == steers }
        let all = (gone + steering + followUp + arrived).filter(fits).map(\.id)
        guard let id = answered ? all.max() : all.min() else {
            due.append(Waiting(id: next, steers: steers, key: key, mine: true, photos: message.photos))
            next += 1
            return
        }
        func mark(_ list: inout [Waiting]) {
            guard let i = list.firstIndex(where: { $0.id == id }) else { return }
            list[i].mine = true
            list[i].photos = message.photos
        }
        mark(&gone)
        mark(&steering)
        mark(&followUp)
        mark(&arrived)
    }

    /// This phone's messages that arrived and that it hasn't seen waiting: the conversation was closed by then.
    var unseen: [(text: String, steers: Bool)] { due.map { ($0.key, $0.steers ?? false) } }

    /// The photos of the messages that a stop's answer hands back, in the line's order. `texts` are the end of it, also
    /// of others' messages, some of which this phone may not have been told of. `all`: whatever is not in it was taken up
    /// before. `sure` is false when one that should have been taken up may as well be among them: then it comes back too.
    mutating func takeBack(_ texts: [String], all: Bool) -> (photos: [Photo], sure: Bool) {
        // What came into the line after it was emptied has nothing to do with this stop.
        let line = emptied ? out : whole
        var (taken, unknown) = Self.match(texts.map(Baseline.key), with: line)
        let doubtful = line.indices.filter { !taken.contains($0) && !line[$0].photos.isEmpty && unknown.contains(line[$0].key) }
        taken.formUnion(doubtful)
        if all { gone = [] }
        drop(Set((all ? Array(line.indices) : Array(taken)).map { line[$0].id }))
        return (taken.sorted().flatMap { line[$0].photos }, doubtful.isEmpty)
    }

    /// As many of the texts as can be in the line in their order, and of those the ones nearest its end; and the texts
    /// that are not in it.
    private static func match(_ keys: [String], with line: [Waiting]) -> (Set<Int>, Set<String>) {
        let n = keys.count, m = line.count
        // How many fit among the first i texts and the first j in line.
        var fit = Array(repeating: Array(repeating: 0, count: m + 1), count: n + 1)
        for i in 0..<n {
            for j in 0..<m { fit[i + 1][j + 1] = keys[i] == line[j].key ? fit[i][j] + 1 : max(fit[i][j + 1], fit[i + 1][j]) }
        }
        var i = n, j = m, taken: Set<Int> = [], unknown: Set<String> = []
        while i > 0 {
            if j > 0, keys[i - 1] == line[j - 1].key {
                i -= 1
                j -= 1
                taken.insert(j)
            } else if j > 0, fit[i][j - 1] >= fit[i - 1][j] {
                j -= 1
            } else {
                i -= 1
                unknown.insert(keys[i])
            }
        }
        return (taken, unknown)
    }

    /// The same after a stop without an answer, for messages that are nowhere any more. `ended`: the session isn't there
    /// either, so nobody saw them leave the line.
    mutating func takeLost(_ texts: [String], ended: Bool = false) -> [Photo] {
        var keys = texts.map(Baseline.key), taken: [Waiting] = []
        for w in (ended ? whole : out).reversed() {
            guard let i = keys.firstIndex(of: w.key) else { continue }
            keys.remove(at: i)
            taken.insert(w, at: 0)
        }
        drop(Set(taken.map(\.id)))
        return taken.flatMap(\.photos)
    }

    /// Everything that may wait, in the order Pi takes it.
    private var whole: [Waiting] {
        (gone + steering + due.filter { $0.steers == true } + followUp + due.filter { $0.steers != true }).filter { !$0.shown }
    }

    /// What is out of the queue and nowhere else.
    private var out: [Waiting] {
        let place = (gone.lastIndex { $0.steers != false } ?? -1) + 1
        return gone[..<place] + due.filter { $0.steers == true } + gone[place...] + due.filter { $0.steers != true }
    }

    private mutating func drop(_ ids: Set<Int>) {
        gone.removeAll { ids.contains($0.id) }
        steering.removeAll { ids.contains($0.id) }
        followUp.removeAll { ids.contains($0.id) }
        due.removeAll { ids.contains($0.id) }
    }

    // MARK: Following

    /// The texts of the user's messages that are new in the conversation, in their order.
    private mutating func news(_ store: ConversationStore) -> [String] {
        let now = Self.messages(store.items)
        var new: [String] = []
        if started, epoch == store.epoch {
            new = now.filter { !seen.contains($0.id) }.map(\.key)
        } else if started {
            // New ids for everything: only the number of copies says anything, and the last ones are the new ones.
            var over = Self.count(now).merging(said) { $0 - $1 }
            for m in now.reversed() where over[m.key, default: 0] > 0 {
                over[m.key, default: 0] -= 1
                new.insert(m.key, at: 0)
            }
        }
        if epoch != store.epoch || !started {
            seen = Set(now.map(\.id))
            said = Self.count(now)
        } else {
            for m in now where seen.insert(m.id).inserted { said[m.key, default: 0] += 1 }
        }
        started = true
        epoch = store.epoch
        return new
    }

    /// A message with this text was taken up: the first in line that has it.
    private mutating func take(_ key: String) {
        func out(of list: inout [Waiting]) -> Bool {
            guard let i = list.firstIndex(where: { $0.key == key }) else { return false }
            arrived.append(list.remove(at: i))
            return true
        }
        // The queue may be news of a moment ago, or already hold another message with the same text in this one's place.
        func shows(_ list: inout [Waiting]) -> Bool {
            guard let i = list.firstIndex(where: { $0.key == key && !$0.shown }) else { return false }
            list[i].shown = true
            return true
        }
        if out(of: &gone) || shows(&steering) || shows(&followUp) || out(of: &due) { return }
        arrived.append(Waiting(id: next, steers: nil, key: key))
        next += 1
    }

    /// Messages leave the line at its front and join it at its end.
    private mutating func align(_ list: [Waiting], with texts: [String], steers: Bool) -> [Waiting] {
        let keys = texts.map(Baseline.key)
        let left = (0...list.count).first { keys.starts(with: list[$0...].map(\.key)) } ?? list.count
        gone += list[..<left].filter { !$0.shown }
        arrived += list[..<left].filter(\.shown)
        var out = Array(list[left...])
        for key in keys.dropFirst(out.count) {
            if let i = due.firstIndex(where: { $0.steers == steers && $0.key == key }) {
                out.append(due.remove(at: i))
            } else {
                out.append(Waiting(id: next, steers: steers, key: key))
                next += 1
            }
        }
        return out
    }

    private static func messages(_ items: [RemoteItem]) -> [(id: String, key: String)] {
        items.compactMap { if case let .user(id, text, _) = $0 { (id, Baseline.key(text)) } else { nil } }
    }

    private static func count(_ messages: [(id: String, key: String)]) -> [String: Int] {
        messages.reduce(into: [:]) { $0[$1.key, default: 0] += 1 }
    }
}
