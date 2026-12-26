import Foundation
import UIKit

/// A photo in a message box; without the picture while that is being fetched and made ready.
struct BoxPhoto: Identifiable, Equatable, Sendable {
    let id: UUID
    var photo: Photo?

    init(_ photo: Photo? = nil) {
        id = photo?.id ?? UUID()
        self.photo = photo
    }
}

/// A message that went out to steer or to wait, with its photos or without. A stop hands back only the texts of what
/// waited, so the phone keeps the photos until the message is taken up.
@MainActor
struct SentMessage: Identifiable {
    let id: UUID
    let text: String
    let photos: [Photo]
    let steers: Bool
    private var before: Baseline
    /// Seen in the queue.
    private var waited = false

    init(_ sent: Unconfirmed, steers: Bool) {
        id = sent.id
        text = sent.text
        photos = sent.photos
        self.steers = steers
        before = sent.before
    }

    mutating func ignore(_ older: [RemoteItem]) { before.ignore(older) }

    /// Those that the computer has not taken up yet, or that it may not have in its queue yet. Of several with the same
    /// text, the first that were sent are taken up first.
    static func waiting(_ all: [SentMessage], in store: ConversationStore) -> [SentMessage] {
        let queue = store.state?.queue ?? .empty
        var out = all
        for steers in [true, false] {
            let texts = (steers ? queue.steering : queue.followUp).map(Baseline.key)
            for key in Set(all.map { Baseline.key($0.text) }) {
                let n = texts.count { $0 == key }
                var same = out.filter { $0.steers == steers && Baseline.key($0.text) == key }
                for m in same where same.count > n && (m.before.arrived(m.text, in: store) > 0 || (n == 0 && m.waited)) {
                    same.removeAll { $0.id == m.id }
                    out.removeAll { $0.id == m.id }
                }
                for m in same.prefix(n) { if let i = out.firstIndex(where: { $0.id == m.id }) { out[i].waited = true } }
            }
        }
        return out
    }
}

/// Reads one photo that was chosen. Not on the main thread, and possibly from far away.
typealias PhotoSource = @Sendable () async throws -> Data

extension AppModel {
    /// The box of a session that isn't started yet.
    static let newBox = "new session"

    func photos(in box: String) -> [Photo] { (boxPhotos[box] ?? []).compactMap(\.photo) }

    /// Still being made ready: nothing is sent without them.
    func isPreparing(_ box: String) -> Bool { (boxPhotos[box] ?? []).contains { $0.photo == nil } }

    func room(in box: String) -> Int { max(0, Remote.Limits.images - (boxPhotos[box] ?? []).count) }

    /// Why the box's photos can't go as they are. Nil when they can, or there are none.
    func photosBlocked(_ box: String, model: RemoteModel?) -> String? {
        let n = (boxPhotos[box] ?? []).count
        if n > 0, let why = Self.noPhotos(model) { return why + " " + String(localized: "Remove them, or choose another model.") }
        if n > Remote.Limits.images { return String(localized: "Only \(Remote.Limits.images) photos fit in a message. Remove \(n - Remote.Limits.images).") }
        return nil
    }

    /// Why this model gets no photos.
    static func noPhotos(_ model: RemoteModel?) -> String? {
        guard let model, !model.images else { return nil }
        return String(localized: "\(model.name) can’t look at photos.")
    }

    func addPhotos(_ sources: [PhotoSource], to box: String) {
        guard !sources.isEmpty else { return }
        photoProblem[box] = nil
        let taken = sources.prefix(room(in: box)).map { (id: BoxPhoto(), load: $0) }
        if taken.count < sources.count {
            photoProblem[box] = String(localized: "Only \(Remote.Limits.images) photos fit in a message.")
        }
        boxPhotos[box, default: []] += taken.map(\.id)
        Task { [era] in
            var added = 0
            // One after another: several large photos at once would take a lot of memory.
            for (place, load) in taken where boxPhotos[box]?.contains(place) == true {
                let made = await Self.prepare(load)
                // Removed meanwhile, or the demo with its boxes left.
                guard let i = boxPhotos[box]?.firstIndex(of: place) else { continue }
                if let made {
                    boxPhotos[box]?[i] = BoxPhoto(made)
                    added += 1
                } else {
                    boxPhotos[box]?.remove(at: i)
                    photoProblem[box] = String(localized: "A photo couldn’t be read, so it wasn’t added.")
                }
            }
            guard self.era == era, added > 0 else { return }
            AccessibilityNotification.Announcement(added == 1 ? String(localized: "Photo added") : String(localized: "\(added) photos added")).post()
        }
    }

    @concurrent
    private static func prepare(_ load: PhotoSource) async -> Photo? {
        guard let data = try? await load() else { return nil }
        return try? PhotoMaker.make(data)
    }

    func removePhoto(_ id: BoxPhoto.ID, from box: String) {
        boxPhotos[box]?.removeAll { $0.id == id }
        photoProblem[box] = nil
    }

    /// Photos go back into a box, before those in it, and none of them twice.
    func putBack(_ photos: [Photo], in box: String) {
        let there = Set((boxPhotos[box] ?? []).map(\.id))
        boxPhotos[box, default: []].insert(contentsOf: photos.filter { !there.contains($0.id) }.map(BoxPhoto.init), at: 0)
    }

    /// The photos that went out with these texts, in the order they were sent; they are forgotten with it. Of several
    /// messages with the same text, the newest are those that still waited.
    func takeSent(with texts: [String], from session: String) -> [Photo] {
        var taken: Set<UUID> = []
        for text in texts {
            guard let m = sent[session]?.last(where: { !taken.contains($0.id) && Baseline.key($0.text) == Baseline.key(text) }) else { continue }
            taken.insert(m.id)
        }
        let photos = (sent[session] ?? []).filter { taken.contains($0.id) }.flatMap(\.photos)
        sent[session]?.removeAll { taken.contains($0.id) }
        return photos
    }
}
