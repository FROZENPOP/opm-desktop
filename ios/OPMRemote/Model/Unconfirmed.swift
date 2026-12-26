import Foundation

/// What a conversation held at one moment, so that after catching up a new copy of a message can be told from an old one.
@MainActor
struct Baseline {
    private let epoch: String?
    /// The conversation's items from then, and any older ones loaded since.
    private var seen: Set<String>
    /// How many of the user's messages had each text.
    private var sent: [String: Int]

    init(_ store: ConversationStore) {
        epoch = store.epoch
        seen = Set(store.rows.map(\.id))
        sent = Self.counts(store.items)
    }

    /// Older history isn't news.
    mutating func ignore(_ older: [RemoteItem]) {
        seen.formUnion(older.map(\.id))
        sent.merge(Self.counts(older), uniquingKeysWith: +)
    }

    /// How many more of this message the conversation holds than then.
    func arrived(_ text: String, in store: ConversationStore) -> Int {
        let key = Self.key(text)
        let now = store.items.compactMap { Self.said($0)?.text == key ? $0.id : nil }
        // Ids last as long as the epoch; after a new one only the number of copies says anything.
        return store.epoch == epoch ? now.filter { !seen.contains($0) }.count : max(0, now.count - (sent[key] ?? 0))
    }

    /// Whether everything said since then is loaded, so that what isn't there didn't arrive.
    func reaches(_ store: ConversationStore) -> Bool {
        !store.more || (store.epoch == epoch && store.rows.contains { seen.contains($0.id) })
    }

    static func key(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    static func queue(_ store: ConversationStore) -> [String] {
        let queue = store.state?.queue ?? .empty
        return queue.steering + queue.followUp
    }

    static func queued(_ text: String, _ store: ConversationStore) -> Int {
        queue(store).filter { key($0) == key(text) }.count
    }

    private static func said(_ item: RemoteItem) -> (id: String, text: String)? {
        guard case let .user(id, text, _) = item else { return nil }
        return (id, key(text))
    }

    private static func counts(_ items: [RemoteItem]) -> [String: Int] {
        items.reduce(into: [:]) { counts, item in
            if let text = said(item)?.text { counts[text, default: 0] += 1 }
        }
    }
}

/// A message whose reply never came: the computer may or may not have it.
@MainActor
struct Unconfirmed {
    /// The box's text as it was sent, before trimming.
    let draft: String
    let text: String
    /// The box's photos that went with it.
    let photos: [Photo]
    let mode: Requests.Send.Mode
    /// Its place in the session's line, or a later one.
    let place: Int
    private var before: Baseline
    /// How many of the queued messages already had this text.
    private let queued: Int
    /// Caught up without finding it; the person has been told.
    var settled = false

    init(draft: String, text: String, photos: [Photo] = [], mode: Requests.Send.Mode = .prompt, place: Int = 0, store: ConversationStore) {
        self.draft = draft
        self.text = text
        self.photos = photos
        self.mode = mode
        self.place = place
        before = Baseline(store)
        queued = Baseline.queued(text, store)
    }

    mutating func ignore(_ older: [RemoteItem]) { before.ignore(older) }

    /// Whether the conversation holds one more of this message than before. A queued one that has since been taken up
    /// moves from the queue to the messages, so the two count together. Photos without a word can't be told from ones
    /// that the window or another phone sent meanwhile: they stay in the box, for the person to check.
    func arrived(in store: ConversationStore) -> Bool {
        !Baseline.key(text).isEmpty && before.arrived(text, in: store) + Baseline.queued(text, store) > queued
    }
}

/// What was waiting in a session when a stop went out. The computer empties its queue and hands the texts back in its
/// answer only, so the phone keeps its own copy until that is here.
@MainActor
struct HeldQueue {
    let computer: String?
    let title: String?
    private var before: Baseline?
    /// In the order Pi takes them: those that steer come first.
    private(set) var texts: [String] = []
    private var steering = 0
    /// The answer won't come any more.
    var lost = false

    init(computer: String?, title: String?) {
        self.computer = computer
        self.title = title
    }

    /// While the stop is on its way: a message can still get into the queue before it.
    mutating func note(_ store: ConversationStore) {
        guard store.isLoaded else { return }
        let before = before ?? Baseline(store)
        self.before = before
        let queue = store.state?.queue ?? .empty
        for (text, steers) in queue.steering.map({ ($0, true) }) + queue.followUp.map({ ($0, false) }) {
            let held = texts.filter { Baseline.key($0) == Baseline.key(text) }.count
            if held < before.arrived(text, in: store) + Baseline.queued(text, store) { add(text, steers: steers) }
        }
    }

    mutating func add(_ text: String, steers: Bool) {
        texts.insert(text, at: steers ? steering : texts.count)
        if steers { steering += 1 }
    }

    mutating func ignore(_ older: [RemoteItem]) { before?.ignore(older) }

    mutating func remove(_ given: [String]) {
        for text in given {
            guard let i = texts.firstIndex(where: { Baseline.key($0) == Baseline.key(text) }) else { continue }
            texts.remove(at: i)
            if i < steering { steering -= 1 }
        }
    }

    /// What is neither in the conversation nor still waiting on the computer.
    func missing(in store: ConversationStore) -> [String] {
        var there: [String: Int] = [:]
        return texts.filter { text in
            let key = Baseline.key(text)
            let n = there[key] ?? (before?.arrived(text, in: store) ?? 0) + (store.ended == nil ? Baseline.queued(text, store) : 0)
            there[key] = max(0, n - 1)
            return n == 0
        }
    }

    func isWaiting(in store: ConversationStore) -> Bool {
        store.ended == nil && texts.contains { Baseline.queued($0, store) > 0 }
    }

    /// Whether what is missing can't have been taken up unseen.
    func isSure(in store: ConversationStore) -> Bool { before?.reaches(store) ?? false }
}

/// A session that is no longer there, said on the session list, with what was typed in it and not sent.
struct ClosedSession: Equatable, Identifiable {
    let id = UUID()
    /// The id it had; the computer gives it a new one if it still has the session.
    let session: String
    var title: String?
    /// What to say instead of that it was closed.
    var said: String?
    var unsent: String?
    var photos: [Photo] = []
    /// Photos that weren't ready yet, so they aren't here.
    var unready = 0
    /// The message went out and no answer came, so it may have arrived after all.
    var maybeSent = false

    var hasMessage: Bool { unsent != nil || !photos.isEmpty || unready > 0 }
}
