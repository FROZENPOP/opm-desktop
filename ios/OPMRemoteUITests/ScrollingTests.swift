import XCTest

/// Criterion 5: a long session with fast streaming scrolls smoothly. s-big shows 200 items and streams a word every
/// 16 ms while the test flings through it; the app's own frame meter (debug builds, `OPM_FRAME_LOG`) times every frame.
@MainActor
final class ScrollingTests: RemoteTestCase {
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
        try checkMoving("flinging while it streams", log, from: scrollStart)
        for g in [following, scrolling] {
            XCTAssertGreaterThan(g.count, 100)
            // Late: longer than two frames at 60 Hz.
            XCTAssertLessThan(Double(g.filter { $0 > 34 }.count) / Double(g.count), 0.02)
        }
    }

    /// Long answers and long code blocks among the last rows, and text that arrives under them.
    func testLongAnswersScrollSmoothlyWhileStreaming() throws {
        let log = NSTemporaryDirectory() + "frames-last.txt"
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_FRAME_LOG"] = log
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-big")
        let transcript = app.scrollViews["transcript"]
        XCTAssertTrue(transcript.waitForExistence(timeout: 10))
        sleep(1)
        let code = "```ts\n" + (0..<40).map { "export const line\($0) = await compute({ index: \($0), name: 'a longer line than fits on a phone' })" }.joined(separator: "\n") + "\n```"
        for part in 0..<4 {
            FakeRemote.control("/put?session=s-big", body: (0..<20).map { i -> [String: Any] in
                let words = String(repeating: "Words of a **long** answer with `code` in it. ", count: i % 5 == 0 ? 60 : 3)
                return ["op": "put", "item": ["id": "last\(part)-\(i)", "kind": "text", "markdown": i % 5 == 2 ? words + "\n\n" + code : words]]
            })
        }
        sleep(2)
        let start = CACurrentMediaTime()
        sleep(4)
        let following = try gaps(log, from: start)
        let scrollStart = CACurrentMediaTime()
        for _ in 0..<6 { transcript.swipeDown(velocity: .fast) }
        for _ in 0..<6 { transcript.swipeUp(velocity: .fast) }
        let scrolling = try gaps(log, from: scrollStart)
        report("long answers, following", following)
        report("long answers, flinging", scrolling)
        try checkMoving("long answers, flinging", log, from: scrollStart)
        for g in [following, scrolling] {
            XCTAssertGreaterThan(g.count, 100)
            XCTAssertLessThan(Double(g.filter { $0 > 34 }.count) / Double(g.count), 0.02)
        }
    }

    /// One answer of 20,000 words that is still being written, among others: followed, and flung through.
    func testAVeryLongAnswerScrollsSmoothlyWhileItIsWritten() throws {
        let (app, log) = streaming("frames-20000.txt")
        let words = (0..<200).map { p in "Part \(p) of it. " + String(repeating: "words of an answer that goes on ", count: 14) }.joined(separator: "\n\n")
        FakeRemote.control("/put?session=s-big", body: [["op": "put", "item": ["id": "very-long", "kind": "text", "markdown": words]]])
        sleep(3)
        var g: [(String, [Double])] = []
        // Words that go on at its end, thirty times a second.
        let done = expectation(description: "written")
        let start = CACurrentMediaTime()
        Task.detached {
            for i in 0..<120 {
                FakeRemote.append("s-big", "very-long", " more\(i)")
                try? await Task.sleep(for: .milliseconds(33))
            }
            done.fulfill()
        }
        wait(for: [done], timeout: 60)
        g.append(("20,000 words, written", try gaps(log, from: start)))
        let scrollStart = CACurrentMediaTime()
        for _ in 0..<6 { app.transcript.swipeDown(velocity: .fast) }
        for _ in 0..<6 { app.transcript.swipeUp(velocity: .fast) }
        g.append(("20,000 words, flinging", try gaps(log, from: scrollStart)))
        for (what, gaps) in g { report(what, gaps) }
        try checkMoving("20,000 words, flinging", log, from: scrollStart)
        for (what, gaps) in g { XCTAssertLessThan(Double(gaps.filter { $0 > 34 }.count) / Double(gaps.count), 0.02, what) }
    }

    /// The long session, streaming, with the meter on.
    private func streaming(_ name: String) -> (XCUIApplication, String) {
        let log = NSTemporaryDirectory() + name
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_FRAME_LOG"] = log
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-big")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        sleep(1)
        return (app, log)
    }

    /// Four open files of 5,000 lines each, with long lines, flung through and pulled sideways.
    func testThousandsOfChangedLinesScrollSmoothly() throws {
        FakeRemote.control("/reset")
        let files: [[String: Any]] = (0..<4).map { f in
            let lines: [[String: Any]] = (0..<5_000).map { i in
                ["kind": i % 7 == 3 ? "del" : i % 5 == 0 ? "same" : "add", "n": i + 1,
                 "text": "    const value\(i) = await compute({ index: \(i), name: 'a longer line than fits', flag: \(i % 2 == 0) })"]
            }
            return ["path": "src/feature/file\(f).ts", "added": 4_000, "removed": 700, "edits": [["item": "e\(f)", "lines": lines]]]
        }
        FakeRemote.control("/changes", body: ["files": files])
        let log = NSTemporaryDirectory() + "frames-changes.txt"
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_FRAME_LOG"] = log
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-3")
        XCTAssertTrue(app.buttons["seeChanges"].waitForExistence(timeout: 10))
        let open = CACurrentMediaTime()
        app.buttons["seeChanges"].tap()
        for i in 0..<4 {
            XCTAssertTrue(app.buttons["file-\(i)"].waitForExistence(timeout: 10))
            if i < 3 { continue }
            app.buttons["file-0"].tap()
        }
        sleep(1)
        let opening = try gaps(log, from: open)
        let page = app.scrollViews["changesPage"]
        let start = CACurrentMediaTime()
        for _ in 0..<8 { page.swipeUp(velocity: .fast) }
        for _ in 0..<2 { page.swipeLeft(); page.swipeRight() }
        for _ in 0..<4 { page.swipeDown(velocity: .fast) }
        let scrolling = try gaps(log, from: start)
        report("opening the changes", opening)
        report("flinging through the changes", scrolling)
        XCTAssertLessThan(opening.max() ?? 0, 500)
        XCTAssertGreaterThan(scrolling.count, 100)
        XCTAssertLessThan(Double(scrolling.filter { $0 > 34 }.count) / Double(scrolling.count), 0.02)
    }

    /// All of them, or only those in which the page moved: before each swipe the test reads the whole page, which holds the app up
    /// for a moment while nothing moves.
    private func gaps(_ path: String, from: CFTimeInterval, moving: Bool = false) throws -> [Double] {
        try String(contentsOfFile: path, encoding: .utf8).split(separator: "\n").compactMap { line in
            let f = line.split(separator: " ").compactMap { Double($0) }
            return f.count >= 2 && f[0] >= from && (!moving || f.last == 1) ? f[1] : nil
        }
    }

    /// What the reader sees of a fling: hardly a late frame while the page moves.
    private func checkMoving(_ what: String, _ log: String, from: CFTimeInterval, line: UInt = #line) throws {
        let g = try gaps(log, from: from, moving: true)
        report(what + ", moving", g)
        XCTAssertGreaterThan(g.count, 100, what, line: line)
        XCTAssertLessThan(Double(g.filter { $0 > 34 }.count) / Double(g.count), 0.01, what, line: line)
    }

    private func report(_ what: String, _ g: [Double]) {
        let s = g.sorted()
        guard !s.isEmpty else { return }
        func p(_ q: Double) -> String { String(format: "%.1f", s[Int(Double(s.count - 1) * q)]) }
        // More than 25 ms is one frame missed at 60 Hz, more than 34 is two.
        let missed = g.filter { $0 > 25 }, late = g.filter { $0 > 34 }
        print("FRAMES \(what): \(g.count) frames, median \(p(0.5)) ms, 95% \(p(0.95)), 99% \(p(0.99)), longest \(p(1)); \(missed.count) over 25 ms, \(late.count) over 34 ms")
    }
}
