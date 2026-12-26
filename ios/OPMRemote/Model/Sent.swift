import Foundation

/// What this phone keeps about a message on its way, also when iOS ends the app, so that it can say what became of it
/// later. No text and no photo.
struct Sent: Codable, Equatable, Sendable {
    let key: String
    let computer: String
    let session: String
    /// How many photos went with it.
    let photos: Int
    let at: Date

    var isOld: Bool { Date().timeIntervalSince(at) >= SentMessages.kept }
}

/// The list of those, in the app's defaults. One is gone at the computer's last word, once that has been shown; when the
/// computer is removed from the phone; and after a week.
struct SentMessages {
    var defaults: UserDefaults
    static let key = "sentMessages"
    static let kept: TimeInterval = 7 * 24 * 60 * 60

    func load() -> [Sent] {
        defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode([Sent].self, from: $0) } ?? []
    }

    func save(_ list: [Sent]) {
        if list.isEmpty { defaults.removeObject(forKey: Self.key) } else { defaults.set(try? JSONEncoder().encode(list), forKey: Self.key) }
    }
}

/// A message that is on the list without being in `AppModel.posted`: sent before the app was closed, or one whose last word
/// nobody has read yet.
struct Remembered: Equatable, Sendable {
    let sent: Sent
    /// The computer's last word on it.
    var last: Fate?
    /// Said with the message itself, in its box, or on a card: it only waits for someone to see that.
    var isSaid = false
    /// A stop of this phone gave its text back; only its photos are lost.
    var textIsBack = false
    /// Returned while a stop of this phone waits for its answer, which may hold the text.
    var isBack = false

    /// Gone from the phone, and not said yet, or not seen.
    var isLost: Bool { last != nil && !isSaid }
}

/// What may have been sent before and is in a box again, or still.
struct Doubt: Equatable, Sendable {
    let key: String
    private let text: String
    private let words: [String]
    private let photos: Set<UUID>

    init(_ p: Posted) {
        key = p.key
        text = p.text
        words = Self.words(p.text)
        photos = Set(p.photos.map(\.id))
    }

    /// One of its photos, or half of its words. Another message in the same box is no reason to doubt that one.
    func isIn(_ draft: String, _ photos: [BoxPhoto]) -> Bool {
        if photos.contains(where: { self.photos.contains($0.id) }) { return true }
        if draft.isEmpty || text.isEmpty { return false }
        if draft.contains(text) { return true }
        let there = Set(Self.words(draft))
        return !words.isEmpty && words.count { there.contains($0) } * 2 >= words.count
    }

    private static func words(_ text: String) -> [String] {
        var all: [String] = []
        text.enumerateSubstrings(in: text.startIndex..., options: .byWords) { word, _, _, _ in if let word { all.append(word.lowercased()) } }
        return all
    }
}
