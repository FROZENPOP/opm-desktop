import XCTest

/// Criterion 5: a long session with fast streaming scrolls smoothly. s-big shows 200 items and streams a word every
/// 16 ms while the test flings through it; the app's own frame meter (debug builds, `OPM_FRAME_LOG`) times every frame.
@MainActor
final class ScrollingTests: XCTestCase {
    func testLongSessionScrollsSmoothlyWhileStreaming() throws {
        FakeRemote.control("/reset")
        let log = NSTemporaryDirectory() + "frames.txt"
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_FRAME_LOG"] = log
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-big")
        let transcript = app.scrollViews["transcript"]
        XCTAssertTrue(transcript.waitForExistence(timeout: 10))
        sleep(1)

        let start = CACurrentMediaTime()
        sleep(4)
        let following = try gaps(log, from: start)
        let scrollStart = CACurrentMediaTime()
        for _ in 0..<6 { transcript.swipeDown(velocity: .fast) }
        for _ in 0..<6 { transcript.swipeUp(velocity: .fast) }
        let scrolling = try gaps(log, from: scrollStart)

        report("following the stream", following)
        report("flinging while it streams", scrolling)
        for g in [following, scrolling] {
            XCTAssertGreaterThan(g.count, 100)
            // Late: longer than two frames at 60 Hz.
            XCTAssertLessThan(Double(g.filter { $0 > 34 }.count) / Double(g.count), 0.02)
        }
    }

    private func gaps(_ path: String, from: CFTimeInterval) throws -> [Double] {
        try String(contentsOfFile: path, encoding: .utf8).split(separator: "\n").compactMap { line in
            let f = line.split(separator: " ").compactMap { Double($0) }
            return f.count == 2 && f[0] >= from ? f[1] : nil
        }
    }

    private func report(_ what: String, _ g: [Double]) {
        let s = g.sorted()
        guard !s.isEmpty else { return }
        func p(_ q: Double) -> String { String(format: "%.1f", s[Int(Double(s.count - 1) * q)]) }
        let late = g.filter { $0 > 34 }
        print("FRAMES \(what): \(g.count) frames, median \(p(0.5)) ms, 95% \(p(0.95)), 99% \(p(0.99)), longest \(p(1)); \(late.count) over 34 ms")
    }
}
