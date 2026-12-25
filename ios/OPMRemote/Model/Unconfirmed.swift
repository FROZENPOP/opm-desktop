import Foundation

/// A message whose reply never came: the computer may or may not have it. It remembers what the conversation held
/// before the message went out, so that after catching up the app can tell a new copy of it from an old one.
@MainActor
struct Unconfirmed {
    /// The box's text as it was sent, before trimming.
    let draft: String
    let text: String
    private let epoch: String?
    /// The conversation's items from before, and any older ones loaded since.
    private var seen: Set<String>
    /// How many of the user's messages, and of the queued ones, already had this text.
    private var sent: Int
    private let queued: Int
    /// Caught up without finding it; the person has been told.
    var settled = false

    init(draft: String, text: String, store: ConversationStore) {
        self.draft = draft
        self.text = text
        epoch = store.epoch
        seen = Set(store.rows.map(\.id))
        sent = Self.matches(text, store.items).count
        queued = Self.queued(text, store)
    }

    /// Older history isn't news.
    mutating func ignore(_ older: [RemoteItem]) {
        seen.formUnion(older.map(\.id))
        sent += Self.matches(text, older).count
    }

    /// Whether the conversation holds one more of this message than before. A queued one that has since been taken up
    /// moves from the queue to the messages, so the two count together.
    func arrived(in store: ConversationStore) -> Bool {
        let now = Self.matches(text, store.items)
        // Ids last as long as the epoch; after a new one only the number of copies says anything.
        let new = store.epoch == epoch ? now.filter { !seen.contains($0) }.count : now.count - sent
        return new + Self.queued(text, store) > queued
    }

    private static func matches(_ text: String, _ items: [RemoteItem]) -> [String] {
        items.compactMap { item in
            guard case let .user(id, said, _) = item, said.trimmingCharacters(in: .whitespacesAndNewlines) == text else { return nil }
            return id
        }
    }

    private static func queued(_ text: String, _ store: ConversationStore) -> Int {
        let queue = store.state?.queue ?? .empty
        return (queue.steering + queue.followUp).filter { $0.trimmingCharacters(in: .whitespacesAndNewlines) == text }.count
    }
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
    /// The message went out and no answer came, so it may have arrived after all.
    var maybeSent = false
}
