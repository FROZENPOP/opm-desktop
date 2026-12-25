import Foundation

/// How long to wait before each reconnect attempt: doubling from `base` up to `max`, with some jitter so many phones
/// don't knock at once.
struct Backoff: Equatable, Sendable {
    var base: Double = 0.5
    var max: Double = 15
    var jitter: Double = 0.2

    /// Seconds before attempt `n` (1 is the first retry). `random` is in 0...1.
    func delay(attempt n: Int, random: Double = Double.random(in: 0...1)) -> Double {
        let raw = Swift.min(max, base * pow(2, Double(Swift.max(0, n - 1))))
        return raw * (1 - jitter / 2 + jitter * random)
    }
}
