import CoreGraphics

/// Where each row of a conversation is. A height is what the row measured the last time it was drawn, and a guess until
/// then: wrong guesses are put right as rows come near the screen, and whoever reads holds on to a row, not to a number.
struct RowPlaces<Key: Hashable> {
    struct Item: Equatable {
        var key: Key
        /// The room above it.
        var gap: CGFloat
        var guess: CGFloat
    }

    /// Above the first row and under the last one.
    var margin: CGFloat = 0
    private(set) var items: [Item] = []
    private var measured: [Key: CGFloat] = [:]
    private var index: [Key: Int] = [:]
    /// Where each one begins, and at last where another one would.
    private var tops: [CGFloat] = [0]
    /// Up to here `tops` is right.
    private var placed = 0

    var count: Int { items.count }

    mutating func set(_ new: [Item]) {
        var same = 0
        while same < new.count, same < items.count, new[same] == items[same] { same += 1 }
        guard same < new.count || same < items.count else { return }
        items = new
        index = Dictionary(new.enumerated().map { ($1.key, $0) }, uniquingKeysWith: { first, _ in first })
        measured = measured.filter { index[$0.key] != nil }
        tops = Array(tops.prefix(same + 1)) + Array(repeating: 0, count: new.count - same)
        placed = min(placed, same)
    }

    /// Another width or text size: none of the heights holds any more.
    mutating func forget(_ guess: (Key) -> CGFloat) {
        measured = [:]
        for i in items.indices { items[i].guess = guess(items[i].key) }
        placed = 0
    }

    func index(of key: Key) -> Int? { index[key] }

    func height(_ i: Int) -> CGFloat { measured[items[i].key] ?? items[i].guess }

    /// Whether that changed anything.
    mutating func measure(_ key: Key, _ height: CGFloat) -> Bool {
        guard let i = index[key], measured[key] != height else { return false }
        let changed = abs(self.height(i) - height) > 0.01
        measured[key] = height
        if changed { placed = min(placed, i) }
        return changed
    }

    private mutating func settle() {
        guard placed < items.count || tops[0] != margin else { return }
        if tops[0] != margin { tops[0] = margin; placed = 0 }
        for i in placed..<items.count { tops[i + 1] = tops[i] + (i == 0 ? 0 : items[i].gap) + height(i) }
        placed = items.count
    }

    /// Of all rows with the room around them.
    mutating func total() -> CGFloat {
        settle()
        return tops[items.count] + margin
    }

    mutating func top(_ i: Int) -> CGFloat {
        settle()
        return tops[i] + (i == 0 ? 0 : items[i].gap)
    }

    /// The first row that ends below `y`; the last one if none does.
    mutating func first(below y: CGFloat) -> Int? {
        settle()
        guard !items.isEmpty else { return nil }
        var low = 0, high = items.count - 1
        while low < high {
            let mid = (low + high) / 2
            if tops[mid + 1] > y { high = mid } else { low = mid + 1 }
        }
        return low
    }
}
