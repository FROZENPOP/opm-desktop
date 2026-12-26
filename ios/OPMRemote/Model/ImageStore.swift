import Foundation
import ImageIO
import UIKit

/// Keeps the newest things up to a size; what was used longest ago goes first.
struct Recent<Key: Hashable, Value> {
    let limit: Int
    private var kept: [Key: (value: Value, cost: Int, used: Int)] = [:]
    private var clock = 0
    private(set) var cost = 0

    init(limit: Int) { self.limit = limit }

    var count: Int { kept.count }

    mutating func value(_ key: Key) -> Value? {
        clock += 1
        kept[key]?.used = clock
        return kept[key]?.value
    }

    mutating func keep(_ value: Value, _ key: Key, cost new: Int) {
        clock += 1
        if let old = kept.updateValue((value, new, clock), forKey: key) { cost -= old.cost }
        cost += new
        while cost > limit, let oldest = kept.min(by: { $0.value.used < $1.value.used }) {
            kept[oldest.key] = nil
            cost -= oldest.value.cost
        }
    }

    mutating func removeAll() {
        kept = [:]
        cost = 0
    }
}

/// The conversations' images: fetched when they are seen, and kept while there is room.
@MainActor
final class ImageStore {
    private struct Key: Hashable {
        var session: String
        var image: String
    }

    /// As they came, for the full screen; and drawn small, for the conversation.
    private var files = Recent<Key, Data>(limit: 24 * 1024 * 1024)
    private var tiles = Recent<Key, UIImage>(limit: 24 * 1024 * 1024)
    private var loading: [Key: Task<Data, Error>] = [:]
    private var watcher: Task<Void, Never>?

    /// Twice what a tile of the conversation measures, on the sharpest screens.
    static let tileSide = 660
    /// More than any screen shows, yet not so much that a huge picture takes all the memory.
    static let fullSide = 3000

    init() {
        watcher = Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: UIApplication.didReceiveMemoryWarningNotification).map({ _ in () }) {
                self?.files.removeAll()
                self?.tiles.removeAll()
            }
        }
    }

    deinit { watcher?.cancel() }

    var kept: Int { files.cost + tiles.cost }

    func tile(_ image: String, in session: String, over connection: RemoteConnection?) async throws -> UIImage {
        let key = Key(session: session, image: image)
        if let tile = tiles.value(key) { return tile }
        let drawn = try await Self.draw(file(key, connection), Self.tileSide)
        tiles.keep(drawn, key, cost: drawn.bytes)
        return drawn
    }

    func full(_ image: String, in session: String, over connection: RemoteConnection?) async throws -> UIImage {
        try await Self.draw(file(Key(session: session, image: image), connection), Self.fullSide)
    }

    /// At another computer the same ids mean other images.
    func forget() {
        for task in loading.values { task.cancel() }
        loading = [:]
        files.removeAll()
        tiles.removeAll()
    }

    /// Asked for once, however many places show it.
    private func file(_ key: Key, _ connection: RemoteConnection?) async throws -> Data {
        if let file = files.value(key) { return file }
        if let task = loading[key] { return try await task.value }
        guard let connection else { throw RemoteError.disconnected }
        let task = Task { try await Self.fetch(key, connection) }
        loading[key] = task
        defer { if loading[key] == task { loading[key] = nil } }
        let file = try await task.value
        if loading[key] == task { files.keep(file, key, cost: file.count) }
        return file
    }

    private static func fetch(_ key: Key, _ connection: RemoteConnection) async throws -> Data {
        let reply = try await connection.request(Requests.Image(session: key.session, image: key.image), timeout: .seconds(60))
        guard let data = await decode(reply.data) else { throw RemoteError.badReply }
        return data
    }

    @concurrent
    private static func decode(_ base64: String) async -> Data? { Data(base64Encoded: base64) }

    @concurrent
    static func draw(_ file: Data, _ side: Int) async throws -> UIImage {
        guard let source = CGImageSourceCreateWithData(file as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let image = PhotoMaker.upright(source, side) else { throw PhotoMaker.Unreadable() }
        return UIImage(cgImage: image)
    }
}

private extension UIImage {
    var bytes: Int { cgImage.map { $0.bytesPerRow * $0.height } ?? 0 }
}
