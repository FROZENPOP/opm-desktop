import XCTest

/// Criteria 5, 7 and 8: following the end, older history, the demo, accessibility. Against test/fake-remote, whose
/// session s-big has 400 items and streams without end.
@MainActor
final class ConversationUITests: RemoteTestCase {
    private func pairedApp(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication.fresh(extra: extra)
        app.launch()
        app.pair()
        app.waitForSessions()
        return app
    }

    func testFollowsTheEndStopsWhenScrolledUpAndJumpsBack() {
        let app = pairedApp()
        app.openSession("s-big")
        let transcript = app.scrollViews["transcript"]
        XCTAssertTrue(transcript.waitForExistence(timeout: 10))
        sleep(1)
        // Following: no Jump button while text streams in at the end.
        XCTAssertFalse(app.buttons["jumpToLatest"].exists)

        transcript.swipeDown()
        let jump = app.buttons["jumpToLatest"]
        XCTAssertTrue(jump.waitForExistence(timeout: 3), "scrolling up stops following")
        // Streaming goes on, and the view stays where it was.
        sleep(2)
        XCTAssertTrue(jump.exists)

        jump.tap()
        XCTAssertTrue(waitGone(jump, 5), "following again")
    }

    /// One answer of several screens after many short ones: what the page guesses about the height of rows it hasn't drawn
    /// is far off then. The end stays on screen when the keyboard comes and goes, and after sending.
    func testTheEndStaysInSightAfterAVeryLongAnswer() {
        var items: [[String: Any]] = (1...100).flatMap { i -> [[String: Any]] in
            [["id": "u\(i)", "kind": "user", "text": "Short question \(i)"], ["id": "t\(i)", "kind": "text", "markdown": "Answer \(i)."]]
        }
        items.append(["id": "u-long", "kind": "user", "text": "Count"])
        items.append(["id": "t-long", "kind": "text", "markdown": (1...375).map { "word\($0)" }.joined(separator: " ")])
        items.append(["id": "u-last", "kind": "user", "text": "And now?"])
        items.append(["id": "t-last", "kind": "text", "markdown": "This is the end."])
        FakeRemote.control("/put?session=s-3", body: items.map { ["op": "put", "item": $0] })
        let app = pairedApp()
        app.openSession("s-3")
        let end = text(containing: "This is the end.", in: app)
        XCTAssertTrue(end.waitForExistence(timeout: 10))
        for i in 1...4 {
            app.messageField.tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
            Thread.sleep(forTimeInterval: 1.5)
            XCTAssertTrue(end.exists && end.isHittable, "with the keyboard, \(i)")
            app.transcript.swipeDown()
            Thread.sleep(forTimeInterval: 1)
            app.transcript.swipeUp(velocity: .fast)
            app.transcript.swipeUp(velocity: .fast)
            Thread.sleep(forTimeInterval: 1.5)
            XCTAssertTrue(end.exists && end.isHittable, "scrolled back, \(i)")
        }
        app.messageField.tap()
        app.messageField.typeText("One more")
        app.buttons["send"].tap()
        let mine = text(containing: "One more", in: app)
        XCTAssertTrue(mine.waitForExistence(timeout: 10))
        let answer = text(containing: "You said", in: app)
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the answer to it")
        XCTAssertTrue(text(containing: "Ready", in: app).waitForExistence(timeout: 15))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(answer.isHittable, "the answer, once it is all there")
        XCTAssertLessThanOrEqual(answer.frame.maxY, app.messageField.frame.minY, "its last line above the message box")
    }

    /// The questions on screen by their number, and where they are.
    private func questions(_ app: XCUIApplication) -> [Int: CGFloat] {
        var out: [Int: CGFloat] = [:]
        let page = app.transcript.frame
        for e in app.transcript.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Question number'")).allElementsBoundByIndex where page.contains(e.frame) {
            if let n = Int(e.label.drop { !$0.isNumber }.prefix { $0.isNumber }) { out[n] = e.frame.minY }
        }
        return out
    }

    /// Up from the end, to where there are questions on the page: a small phone's may be full of one long answer.
    private func readFurtherUp(_ app: XCUIApplication) {
        app.transcript.swipeDown()
        app.transcript.swipeDown()
        Thread.sleep(forTimeInterval: 1.5)
        for _ in 0..<6 where questions(app).isEmpty {
            app.transcript.swipeDown()
            Thread.sleep(forTimeInterval: 1.5)
        }
    }

    /// Where a finger can take hold of the conversation: under the banner, which on a small phone covers its beginning.
    private func top(_ app: XCUIApplication) -> CGFloat {
        let banner = app.buttons["waitingBanner"].firstMatch
        return max(app.transcript.frame.minY, banner.exists ? banner.frame.maxY : 0) + 20
    }

    /// 160 questions, of which the page has the last 100, scrolled up until the next page is asked for, which takes a while.
    private func scrolledToTheTop(pageAfter ms: Int) -> XCUIApplication {
        FakeRemote.control("/put?session=s-3", body: (1...160).flatMap { i -> [[String: Any]] in
            [["op": "put", "item": ["id": "u\(i)", "kind": "user", "text": "Question number \(i):"]],
             ["op": "put", "item": ["id": "t\(i)", "kind": "text", "markdown": String(repeating: "word ", count: i % 7 == 0 ? 90 : 4)]]]
        })
        let app = pairedApp()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "Question number 160:", in: app).waitForExistence(timeout: 10))
        XCTAssertNotNil(questions(app)[160], "opens at its end")
        FakeRemote.control("/slow?t=history&ms=\(ms)")
        for _ in 0..<60 where FakeRemote.requests("history").isEmpty { app.transcript.swipeDown() }
        XCTAssertEqual(FakeRemote.requests("history").count, 1)
        return app
    }

    /// Older messages come in above what is being read, and it stays where it is.
    func testOlderPagesKeepThePlace() {
        let app = scrolledToTheTop(pageAfter: 8000)
        XCTAssertNotNil(questions(app)[61], "the first of the page")
        Thread.sleep(forTimeInterval: 8)
        let now = questions(app)
        XCTAssertNotNil(now[61], "\(now)")
        XCTAssertLessThan((now[61] ?? 999) - top(app), 100, "still at the beginning of the page")
        var least = 61
        for _ in 0..<4 { app.drag(from: top(app), by: 120); Thread.sleep(forTimeInterval: 0.5); least = min(least, questions(app).keys.min() ?? 61) }
        XCTAssertTrue((50...60).contains(least), "the older ones right above it: \(least)")
        // Nobody has come to the next page yet.
        XCTAssertEqual(FakeRemote.requests("history").count, 1)
    }

    /// The same for a reader who went on meanwhile.
    func testAnOlderPageLeavesAReaderAlone() {
        let app = scrolledToTheTop(pageAfter: 10000)
        app.transcript.swipeUp()
        app.transcript.swipeUp()
        Thread.sleep(forTimeInterval: 1)
        let before = questions(app)
        XCTAssertGreaterThan(before.keys.min() ?? 0, 62)
        Thread.sleep(forTimeInterval: 10)
        let after = questions(app)
        for (n, y) in before { XCTAssertEqual(after[n] ?? -1, y, accuracy: 2, "question \(n) stays") }
    }

    /// 330 short questions, of which the page has the last 200, scrolled up to where question `n` is the first.
    private func scrolledNear(_ n: Int, pageAfter ms: Int) -> XCUIApplication {
        FakeRemote.control("/reset")
        FakeRemote.control("/put?session=s-3", body: (1...330).map { ["op": "put", "item": ["id": "q\($0)", "kind": "text", "markdown": "Question number \($0)"]] })
        let app = pairedApp()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "Question number 330", in: app).waitForExistence(timeout: 10))
        for _ in 0..<60 {
            let first = questions(app).keys.min() ?? 330
            if first <= n { break }
            // Never by more than is left: beyond the first one the older page would be asked for already.
            let left = CGFloat(first - n) * 34
            if left > 3000 { app.transcript.swipeDown(velocity: .fast) } else { app.drag(from: top(app) + 20, by: min(max(50, left), app.transcript.frame.height * 0.4)) }
        }
        XCTAssertEqual(FakeRemote.requests("history").count, 0)
        FakeRemote.control("/slow?t=history&ms=\(ms)")
        return app
    }

    /// The next page lands while this one still moves, in a hard fling to the beginning or in the bounce there: the first
    /// message stays where it was, instead of going on with the bounce.
    func testAnOlderPageInAFling() {
        for ms in [50, 150, 300] {
            let app = scrolledNear(180, pageAfter: ms)
            for _ in 0..<4 where FakeRemote.requests("history").isEmpty { app.transcript.swipeDown(velocity: 6000) }
            Thread.sleep(forTimeInterval: 2.5)
            let now = questions(app)
            // Under the room of "Loading older messages", and as much lower as the bounce had it.
            let place = app.transcript.frame.minY + 76
            XCTAssertGreaterThan(now[131] ?? -1, place - 10, "\(ms) ms: \(now)")
            XCTAssertLessThan(now[131] ?? 999, place + 160, "\(ms) ms: \(now)")
            XCTAssertNotNil(now[130], "\(ms) ms: the older ones above it")
            XCTAssertEqual(FakeRemote.requests("history").count, 1)
            app.terminate()
        }
    }

    /// The same with a finger that pulls the page on, and one that holds it.
    func testAnOlderPageUnderAFinger() {
        for (ms, holds) in [(300, false), (1200, true)] {
            let app = scrolledNear(140, pageAfter: ms)
            let from = questions(app), first = from.keys.min() ?? 0
            let finger = app.transcript.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 200, dy: top(app) - app.transcript.frame.minY + 60))
            let way: CGFloat = first > 131 ? 350 : 250
            finger.press(forDuration: 0.05, thenDragTo: finger.withOffset(CGVector(dx: 0, dy: way)), withVelocity: 250, thenHoldForDuration: 1.5)
            Thread.sleep(forTimeInterval: 1)
            let now = questions(app)
            XCTAssertEqual(FakeRemote.requests("history").count, 1)
            let place = app.transcript.frame.minY + 76
            print("FINGER \(ms) ms: \(first) at \(from[first] ?? 0), pulled \(way), 131 at \(now[131] ?? -1), the beginning \(place)")
            XCTAssertNotNil(now[130], "\(ms) ms: \(now)")
            if holds {
                // Where the finger brought it, unless the edge held it back.
                let pulled = (from[first] ?? 0) - CGFloat(first - 131) * 34.3 + way - 10
                XCTAssertGreaterThan(now[131] ?? -1, min(place, pulled) - 10, "\(first): \(from) \(now)")
                XCTAssertLessThan(now[131] ?? 999, pulled + 10, "\(first): \(from) \(now)")
            } else {
                // As far as the finger went, but for its first points and what the edge held back before.
                XCTAssertEqual((now[first] ?? -1) - (from[first] ?? 0), way - 30, accuracy: 35, "\(first): \(from) \(now)")
            }
            app.terminate()
        }
    }

    /// From two rows to some hundred, one at a time and many at once, then a new conversation under the same id: always at the end.
    func testShortConversationsGrowAndStartOver() {
        let app = pairedApp()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "Everything it asked for", in: app).waitForExistence(timeout: 10))
        func grow(_ name: String, _ sizes: [Int]) {
            var n = 0
            for size in sizes {
                FakeRemote.control("/put?session=s-3", body: (0..<size).map { ["op": "put", "item": ["id": "\(name)-\(n + $0)", "kind": "text", "markdown": String(repeating: "some words ", count: (n + $0) % 9 == 4 ? 150 : 0) + "\(name) row \(n + $0) ends."]] })
                n += size
                let last = text(containing: "\(name) row \(n - 1) ends.", in: app)
                XCTAssertTrue(last.waitForExistence(timeout: 5), "\(name), \(n)")
                for _ in 0..<15 where !last.isHittable { Thread.sleep(forTimeInterval: 0.2) }
                app.rest(last)
                XCTAssertTrue(last.isHittable, "\(name), \(n)")
                XCTAssertFalse(app.buttons["jumpToLatest"].exists)
            }
        }
        grow("first", [1, 4, 22, 1, 1, 1, 1, 40, 60, 30, 5])
        grow("next", [20, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1])
        FakeRemote.control("/goon?session=s-3")
        XCTAssertTrue(text(containing: "Another conversation in this session", in: app).waitForExistence(timeout: 10))
        XCTAssertFalse(text(containing: "first row", in: app).exists)
        grow("second", [1, 28, 1, 1, 100, 1, 9, 200, 1])
    }

    /// A long run of tools is one run, and is read in its order.
    func testARunOfToolsIsOneRunAllTheWayUp() {
        FakeRemote.control("/put?session=s-3", body: (1...60).map { ["op": "put", "item": ["id": "tool\($0)", "kind": "tool", "name": "bash", "title": "step \($0) of it", "state": "done", "output": "ok"]] })
        let app = pairedApp()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "step 60 of it", in: app).waitForExistence(timeout: 10))
        var reached = 60
        for _ in 0..<12 {
            let rows = app.transcript.buttons.matching(NSPredicate(format: "label CONTAINS ' of it'")).allElementsBoundByIndex
                .map { (n: Int($0.label.components(separatedBy: "step ")[1].prefix { $0.isNumber })!, frame: $0.frame) }
            for (a, b) in zip(rows, rows.dropFirst()) {
                XCTAssertEqual(b.n, a.n + 1, "read in order")
                XCTAssertEqual(b.frame.minY, a.frame.maxY, accuracy: 0.7, "nothing between \(a.n) and \(b.n)")
            }
            reached = min(reached, rows.first?.n ?? 60)
            app.transcript.swipeDown()
        }
        XCTAssertLessThan(reached, 25)
    }

    /// Up through the whole of it, a drag at a time: each one moves the conversation by about as much as the finger. Then
    /// text arrives at the end, and nothing moves.
    func testScrollingUpNeverJumps() {
        let items: [[String: Any]] = (1...90).flatMap { i -> [[String: Any]] in
            [["id": "u\(i)", "kind": "user", "text": "Question number \(i):"],
             ["id": "t\(i)", "kind": "text", "markdown": (0..<(i % 7 == 0 ? 90 : 4)).map { "word\($0)" }.joined(separator: " ")]]
        }
        FakeRemote.control("/put?session=s-3", body: items.map { ["op": "put", "item": $0] })
        let app = pairedApp()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "Question number 90:", in: app).waitForExistence(timeout: 10))
        func seen() -> [Int: CGFloat] { questions(app) }
        var before = seen()
        XCTAssertGreaterThan(before.count, 2)
        for _ in 0..<25 {
            // Held still at its end, so that it doesn't glide on.
            let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width / 2, dy: top(app)))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 180)), withVelocity: .slow, thenHoldForDuration: 0.5)
            Thread.sleep(forTimeInterval: 0.3)
            let now = seen()
            for (n, y) in now { if let old = before[n] { XCTAssertEqual(y - old, 180, accuracy: 40, "question \(n)") } }
            if let a = before.keys.min(), let b = now.keys.min() { XCTAssertLessThanOrEqual(b, a, "never back down") }
            if !now.isEmpty { before = now }
        }
        XCTAssertLessThan(before.keys.min() ?? 90, 74)
        FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "new", "kind": "text", "markdown": String(repeating: "more words ", count: 80)]]])
        Thread.sleep(forTimeInterval: 1)
        let after = seen()
        for (n, y) in before { XCTAssertEqual(after[n] ?? -1, y, accuracy: 2, "question \(n) stays") }
        // A lot of it, a few rows at a time.
        for k in 0..<13 {
            FakeRemote.control("/put?session=s-3", body: (0..<10).map { ["op": "put", "item": ["id": "m\(k)-\($0)", "kind": "text", "markdown": $0 == 3 ? String(repeating: "more words ", count: 80) : "more words"]] })
        }
        Thread.sleep(forTimeInterval: 1)
        let still = seen()
        for (n, y) in before { XCTAssertEqual(still[n] ?? -1, y, accuracy: 2, "question \(n) still stays") }
        FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "very-last", "kind": "text", "markdown": "The very last."]]])
        app.buttons["jumpToLatest"].tap()
        let end = text(containing: "The very last.", in: app)
        XCTAssertTrue(end.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(end.frame.maxY, app.transcript.frame.maxY, accuracy: 60, "at the end again")
    }

    // MARK: Coming to rest

    /// An app that writes down how long its main thread works.
    private func timedApp() -> (XCUIApplication, String) {
        let log = NSTemporaryDirectory() + "work-\(UUID().uuidString).txt"
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_WORK_LOG"] = log
        app.launch()
        app.pair()
        app.waitForSessions()
        return (app, log)
    }

    /// Nothing asks the app for anything in these two seconds, so whatever it does, it does by itself.
    private func assertAtRest(_ log: String, _ when: String, atMost: Double = 10, file: StaticString = #filePath, line: UInt = #line) throws {
        Thread.sleep(forTimeInterval: 1)
        let from = CACurrentMediaTime()
        Thread.sleep(forTimeInterval: 2)
        let marks = try String(contentsOfFile: log, encoding: .utf8).split(separator: "\n").compactMap { l -> (Double, Double)? in
            let f = l.split(separator: " ").compactMap { Double($0) }
            return f.count == 2 && f[0] >= from ? (f[0], f[1]) : nil
        }
        XCTAssertGreaterThan(marks.count, 5, when, file: file, line: line)
        guard let a = marks.first, let b = marks.last else { return }
        let share = (b.1 - a.1) / (b.0 - a.0) / 10
        print("REST \(when): \(String(format: "%.1f", share)) % of the time")
        XCTAssertLessThan(share, atMost, "\(when): the main thread should have nothing to do", file: file, line: line)
    }

    /// Very uneven rows, the end of them, and an answer that is written: after each, the app has nothing left to do.
    func testComesToRest() throws {
        FakeRemote.control("/put?session=s-3", body: (1...120).flatMap { i -> [[String: Any]] in
            [["op": "put", "item": ["id": "u\(i)", "kind": "user", "text": "Question number \(i):"]],
             ["op": "put", "item": ["id": "t\(i)", "kind": "text", "markdown": String(repeating: "word ", count: i % 7 == 0 ? 400 : 4)]]]
        })
        let (app, log) = timedApp()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "Question number 120:", in: app).waitForExistence(timeout: 10))
        try assertAtRest(log, "opened")
        for i in 1...2 {
            for _ in 0..<4 { app.transcript.swipeDown(velocity: .fast) }
            try assertAtRest(log, "scrolled up, \(i)")
            // Much of it is new to the page when it goes there.
            FakeRemote.control("/put?session=s-3", body: (0..<60).map { ["op": "put", "item": ["id": "m\(i)-\($0)", "kind": "text", "markdown": String(repeating: "more words ", count: $0 % 9 == 3 ? 200 : 1)]] })
            try assertAtRest(log, "rows added at the end, \(i)")
            app.buttons["jumpToLatest"].tap()
            try assertAtRest(log, "Jump to latest, \(i)")
            XCTAssertFalse(app.buttons["jumpToLatest"].exists)
        }
        app.messageField.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        // The cursor blinks, which is next to nothing.
        try assertAtRest(log, "with the keyboard")
        app.messageField.typeText("One more")
        app.buttons["send"].tap()
        XCTAssertTrue(text(containing: "You said", in: app).waitForExistence(timeout: 10))
        XCTAssertTrue(text(containing: "Ready", in: app).waitForExistence(timeout: 15))
        try assertAtRest(log, "an answer has ended")
        app.transcript.swipeDown()
        try assertAtRest(log, "the keyboard has gone")
    }

    /// A subagent's turning ring: nothing for the phone to do while it is off the page.
    func testARingOffThePageRests() throws {
        FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "g", "kind": "tool", "name": "subagent", "title": "", "state": "running",
                                                                               "subagents": ["mode": "parallel", "list": (1...4).map { ["kind": "scout", "task": "Look at part \($0)", "state": "running"] }]] as [String: Any]]])
        let (app, log) = timedApp()
        app.openSession("s-3")
        XCTAssertTrue(app.descendants(matching: .any)["subagent-0"].firstMatch.waitForExistence(timeout: 10))
        try assertAtRest(log, "a ring on the page")
        for (n, where_) in [(20, "just off the page"), (10, "further"), (60, "far off")] {
            FakeRemote.control("/put?session=s-3", body: (0..<n).map { ["op": "put", "item": ["id": "\(where_)\($0)", "kind": "text", "markdown": "A row \($0)"]] })
            try assertAtRest(log, "a ring \(where_)", atMost: 1)
        }
        // It turns again for someone who comes back to it.
        let ring = app.descendants(matching: .any)["subagent-3"].firstMatch
        for _ in 0..<12 where !(ring.exists && ring.frame.minY > top(app)) { app.transcript.swipeDown() }
        app.rest(ring)
        let one = ring.screenshot().pngRepresentation
        Thread.sleep(forTimeInterval: 0.25)
        XCTAssertNotEqual(one, ring.screenshot().pngRepresentation)
    }

    // MARK: What a scroll view does by itself

    /// A tap on the status bar, the swipe back from the edge, and Copy under a long press in a row that has been away.
    func testTheStatusBarTheEdgeAndCopying() {
        FakeRemote.control("/put?session=s-3", body: (1...80).map { ["op": "put", "item": ["id": "t\($0)", "kind": "text", "markdown": "Question number \($0): " + String(repeating: "word ", count: $0 % 5 == 0 ? 60 : 3)]] })
        let app = pairedApp()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "Question number 80:", in: app).waitForExistence(timeout: 10))
        XCTAssertNil(questions(app)[1])
        // Beside the island and the clock's own button.
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * 0.3, dy: 12)).tap()
        XCTAssertTrue(app.buttons["jumpToLatest"].waitForExistence(timeout: 3))
        XCTAssertNotNil(questions(app)[1], "the beginning")
        app.buttons["jumpToLatest"].tap()
        let last = text(containing: "Question number 80:", in: app)
        XCTAssertTrue(last.waitForExistence(timeout: 5))

        last.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["copyText"].waitForExistence(timeout: 3))
        app.buttons["copyText"].tap()
        XCTAssertTrue(app.buttons["copyText"].waitForNonExistence(timeout: 3))
        app.messageField.press(forDuration: 1.2)
        let paste = app.menuItems["Paste"].firstMatch
        if paste.waitForExistence(timeout: 3) {
            paste.tap()
            XCTAssertTrue((app.messageField.value as? String ?? "").hasPrefix("Question number 80:"), "\(app.messageField.value ?? "")")
        } else {
            XCTFail("no Paste")
        }

        let edge = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 1, dy: app.transcript.frame.midY))
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: app.frame.width * 0.8, dy: 0)))
        app.waitForSessions()
        XCTAssertFalse(app.transcript.isHittable)
    }

    /// The keyboard goes with the finger that pulls the page down, and the end comes back to rest over the box.
    func testPullingDownPutsTheKeyboardAway() {
        FakeRemote.control("/put?session=s-3", body: (1...60).map { ["op": "put", "item": ["id": "t\($0)", "kind": "text", "markdown": "Question number \($0): " + String(repeating: "word ", count: $0 % 5 == 0 ? 60 : 3)]] })
        let app = pairedApp()
        app.openSession("s-3")
        let last = text(containing: "Question number 60:", in: app)
        XCTAssertTrue(last.waitForExistence(timeout: 10))
        for i in 1...2 {
            app.messageField.tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
            Thread.sleep(forTimeInterval: 0.7)
            XCTAssertEqual(last.frame.maxY, app.transcript.frame.maxY - 18, accuracy: 3, "over the keyboard, \(i)")
            let y = app.transcript.frame.minY + 40
            app.drag(from: y, by: app.frame.height - y - 30)
            XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3), "\(i)")
            if app.buttons["jumpToLatest"].waitForExistence(timeout: 2) { app.buttons["jumpToLatest"].tap() }
            Thread.sleep(forTimeInterval: 0.7)
            XCTAssertEqual(last.frame.maxY, app.transcript.frame.maxY - 18, accuracy: 3, "at the end again, \(i)")
        }
    }

    /// The largest text: the end, a reader who stays, an older page, and the end again.
    func testTheEndAndThePlaceAtTheLargestText() {
        FakeRemote.control("/put?session=s-3", body: (1...130).map { ["op": "put", "item": ["id": "t\($0)", "kind": "text", "markdown": "Question number \($0): " + String(repeating: "word ", count: $0 % 7 == 0 ? 60 : 1)]] })
        let app = pairedApp(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.openSession("s-3")
        let last = text(containing: "Question number 130:", in: app)
        XCTAssertTrue(last.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertLessThanOrEqual(last.frame.maxY, app.transcript.frame.maxY + 1)
        app.transcript.swipeDown()
        app.transcript.swipeDown()
        Thread.sleep(forTimeInterval: 1.5)
        let before = questions(app)
        FakeRemote.control("/put?session=s-3", body: (131...140).map { ["op": "put", "item": ["id": "t\($0)", "kind": "text", "markdown": "Question number \($0): " + String(repeating: "word ", count: 30)]] })
        Thread.sleep(forTimeInterval: 1)
        let after = questions(app)
        for (n, y) in before { XCTAssertEqual(after[n] ?? -1, y, accuracy: 1, "question \(n) stays") }
        app.buttons["jumpToLatest"].tap()
        let end = text(containing: "Question number 140:", in: app)
        XCTAssertTrue(end.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertLessThanOrEqual(end.frame.maxY, app.transcript.frame.maxY + 1)
        XCTAssertTrue(app.buttons["jumpToLatest"].waitForNonExistence(timeout: 2))
    }

    // MARK: Length, and room

    /// Some thousand rows, all at once: the end of them, their beginning, and the end again.
    func testSomeThousandRows() {
        let app = pairedApp()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "Everything it asked for", in: app).waitForExistence(timeout: 10))
        FakeRemote.control("/put?session=s-3", body: (1...3000).map { i -> [String: Any] in
            ["op": "put", "item": ["id": "r\(i)", "kind": "text", "markdown": "Question number \(i): that was it." + String(repeating: " and some words", count: i % 11 == 4 ? 60 : 0)]]
        })
        XCTAssertTrue(text(containing: "Question number 3000:", in: app).waitForExistence(timeout: 20))
        app.rest(text(containing: "Question number 3000:", in: app))
        XCTAssertTrue(text(containing: "Question number 3000:", in: app).isHittable)
        for _ in 0..<3 { app.transcript.swipeDown(velocity: .fast) }
        XCTAssertGreaterThan(questions(app).keys.min() ?? 0, 2000)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.01)).tap()
        let first = text(containing: "Question number 1:", in: app)
        XCTAssertTrue(first.waitForExistence(timeout: 5), "the beginning")
        app.rest(first)
        XCTAssertGreaterThan(first.frame.minY, top(app) - 20)
        app.buttons["jumpToLatest"].tap()
        let last = text(containing: "Question number 3000:", in: app)
        XCTAssertTrue(last.waitForExistence(timeout: 5), "and the end")
        app.rest(last)
        XCTAssertEqual(last.frame.maxY, app.transcript.frame.maxY, accuracy: 60)
    }

    /// A question takes the room of the conversation, and gives it back.
    func testTheEndStaysInSightOverAQuestion() {
        FakeRemote.control("/put?session=s-3", body: (1...60).flatMap { i -> [[String: Any]] in
            [["op": "put", "item": ["id": "u\(i)", "kind": "user", "text": "Question number \(i):"]],
             ["op": "put", "item": ["id": "t\(i)", "kind": "text", "markdown": String(repeating: "word ", count: i == 58 ? 500 : 4)]]]
        })
        let app = pairedApp()
        app.openSession("s-3")
        let last = text(containing: "Question number 60:", in: app)
        XCTAssertTrue(last.waitForExistence(timeout: 10))
        for i in 1...3 {
            FakeRemote.control("/ask?session=s-3", body: FakeRemote.approval("room-\(i)", "npm run build-\(i)"))
            app.waitForQuestion("npm run build-\(i)")
            XCTAssertEqual(last.frame.midY, app.transcript.frame.maxY - 60, accuracy: 60, "over the question, \(i)")
            FakeRemote.control("/settle?session=s-3")
            XCTAssertTrue(app.messageField.waitForExistence(timeout: 5))
            Thread.sleep(forTimeInterval: 0.5)
            XCTAssertTrue(last.isHittable, "without it, \(i)")
        }
        // Someone who reads further up is left alone by it.
        readFurtherUp(app)
        let before = questions(app)
        FakeRemote.control("/ask?session=s-3", body: FakeRemote.approval("room-9", "npm run last"))
        app.waitForQuestion("npm run last")
        let page = app.transcript.frame
        for (n, y) in questions(app) where before[n] != nil && y > page.minY { XCTAssertEqual(before[n]!, y, accuracy: 2, "question \(n)") }
        XCTAssertFalse(questions(app).isEmpty)
    }

    /// Photos in the box, the phone on its side, and both with the keyboard: each takes some of the page.
    func testTheEndStaysInSightOverPhotosAndOnTheSide() {
        defer { XCUIDevice.shared.orientation = .portrait }
        FakeRemote.control("/put?session=s-3", body: (1...60).flatMap { i -> [[String: Any]] in
            [["op": "put", "item": ["id": "u\(i)", "kind": "user", "text": "Question number \(i):"]],
             ["op": "put", "item": ["id": "t\(i)", "kind": "text", "markdown": String(repeating: "word ", count: i == 58 ? 500 : 4)]]]
        })
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_CAMERA"] = "works"
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-3")
        FakeRemote.control("/model?session=s-3&id=m-2")
        let last = text(containing: "Question number 60:", in: app)
        XCTAssertTrue(last.waitForExistence(timeout: 10))
        func atTheEnd(_ when: String) {
            Thread.sleep(forTimeInterval: 1)
            XCTAssertEqual(last.frame.midY, app.transcript.frame.maxY - 60, accuracy: 60, when)
            XCTAssertFalse(app.buttons["jumpToLatest"].exists, when)
        }
        atTheEnd("opened")
        app.buttons["addPhoto"].tap()
        let camera = app.buttons["Take a photo"].firstMatch
        XCTAssertTrue(camera.waitForExistence(timeout: 3))
        camera.tap()
        XCTAssertTrue(app.buttons["Use Photo"].waitForExistence(timeout: 5))
        app.buttons["Use Photo"].tap()
        XCTAssertTrue(app.buttons["boxPhoto-0"].waitForExistence(timeout: 5))
        atTheEnd("a photo in the box")
        XCUIDevice.shared.orientation = .landscapeLeft
        atTheEnd("on its side")
        XCUIDevice.shared.orientation = .portrait
        atTheEnd("upright again")
        app.buttons["removePhoto-0"].tap()
        XCTAssertTrue(app.buttons["boxPhoto-0"].waitForNonExistence(timeout: 3))
        atTheEnd("the photo is gone")

        // A reader further up has the same message on the page, on either side.
        readFurtherUp(app)
        let before = questions(app)
        guard let n = before.keys.min() else { return XCTFail("no question on the page") }
        XCUIDevice.shared.orientation = .landscapeLeft
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertNotNil(questions(app)[n], "question \(n) on its side")
        XCUIDevice.shared.orientation = .portrait
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertNotNil(questions(app)[n], "question \(n) upright again")
    }

    /// What is open stays open when it has been out of sight, and opening it moves nothing above it.
    func testWhatIsOpenStaysOpen() {
        FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "tool", "kind": "tool", "name": "bash", "title": "the open one", "state": "done", "output": "line one\nline two"]]]
            + (1...60).map { ["op": "put", "item": ["id": "t\($0)", "kind": "text", "markdown": "Question number \($0): " + String(repeating: "word ", count: $0 % 5 == 0 ? 60 : 3)]] })
        let app = pairedApp()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "Question number 60:", in: app).waitForExistence(timeout: 10))
        let tool = app.buttons.matching(NSPredicate(format: "label CONTAINS 'the open one'")).firstMatch
        for _ in 0..<30 where !(tool.exists && tool.isHittable) { app.transcript.swipeDown() }
        Thread.sleep(forTimeInterval: 1.5)
        let y = tool.frame.minY
        tool.tap()
        XCTAssertEqual(tool.value as? String, "Shown")
        XCTAssertEqual(tool.frame.minY, y, accuracy: 1)
        app.buttons["jumpToLatest"].tap()
        XCTAssertTrue(waitGone(tool, 5), "far out of sight")
        for _ in 0..<30 where !(tool.exists && tool.isHittable) { app.transcript.swipeDown() }
        XCTAssertEqual(tool.value as? String, "Shown")
        tool.tap()
        XCTAssertEqual(tool.value as? String, "Hidden")
    }

    /// Text that streams without end below, and someone who reads: what is on screen stays to the point.
    func testAReaderStaysWhileTextStreams() {
        let app = pairedApp()
        app.openSession("s-big")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        sleep(1)
        app.transcript.swipeDown()
        app.transcript.swipeDown()
        Thread.sleep(forTimeInterval: 1.5)
        func steps() -> [String: CGFloat] {
            let page = app.transcript.frame
            let all = app.transcript.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Step '")).allElementsBoundByIndex
            return Dictionary(all.filter { page.contains($0.frame) }.map { ($0.label, $0.frame.minY) }, uniquingKeysWith: { a, _ in a })
        }
        let before = steps()
        XCTAssertFalse(before.isEmpty)
        for i in 1...6 {
            Thread.sleep(forTimeInterval: 0.7)
            let now = steps()
            for (step, y) in before { XCTAssertEqual(now[step] ?? -1, y, accuracy: 0.5, "\(step), \(i)") }
        }
    }

    func testOlderHistoryLoadsOnScrollingUp() {
        let app = pairedApp()
        app.openSession("s-big")
        let transcript = app.scrollViews["transcript"]
        XCTAssertTrue(transcript.waitForExistence(timeout: 10))
        // The snapshot holds items 200 to 399; question 11 is item 100 and question 1 item 0, from `history`.
        let older = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'Question number 11:' OR label CONTAINS 'Question number 1:'")).firstMatch
        for _ in 0..<12 where !older.exists {
            // The status bar takes the list to its top, where older items load.
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.01)).tap()
            _ = older.waitForExistence(timeout: 1)
        }
        XCTAssertTrue(older.exists, "older items loaded")
        let asked = FakeRemote.requests().filter { $0["t"] as? String == "history" }
        XCTAssertGreaterThanOrEqual(asked.count, 1)
    }

    func testThinkingAndToolRowsExpand() {
        let app = pairedApp()
        app.openSession("s-1")
        XCTAssertTrue(text(containing: "all three pass", in: app).waitForExistence(timeout: 15))
        let thought = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Thought for'")).firstMatch
        XCTAssertEqual(thought.value as? String, "Hidden")
        thought.tap()
        XCTAssertEqual(thought.value as? String, "Shown")

        let run = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Run npm test'")).firstMatch
        let before = app.scrollViews["transcript"].scrollViews.count
        XCTAssertEqual(run.value as? String, "Hidden")
        run.tap()
        XCTAssertEqual(run.value as? String, "Shown")
        XCTAssertEqual(app.scrollViews["transcript"].scrollViews.count, before + 1, "the output opened, scrolling sideways")
        run.tap()
        XCTAssertEqual(app.scrollViews["transcript"].scrollViews.count, before)
    }

    func testSteerQueueAndTheComputersErrorOnScreen() {
        let app = pairedApp()
        app.openSession("s-1")
        XCTAssertTrue(text(containing: "all three pass", in: app).waitForExistence(timeout: 15))
        XCTAssertTrue(waitGone(app.buttons["stop"], 10))
        func say(_ text: String) {
            let field = app.textFields["messageField"].firstMatch.exists ? app.textFields["messageField"] : app.textViews["messageField"]
            field.tap()
            field.typeText(text)
            app.buttons["send"].tap()
        }
        // An error shows as the computer's sentence, and the message stays.
        say("please fail")
        let error = app.descendants(matching: .any)["composerError"]
        XCTAssertTrue(error.waitForExistence(timeout: 5))
        let sentence = error.label.isEmpty ? error.staticTexts.firstMatch.label : error.label
        XCTAssertTrue(sentence.contains(" "), "a sentence: \(sentence)")
        let field = app.textFields["messageField"].firstMatch.exists ? app.textFields["messageField"] : app.textViews["messageField"]
        XCTAssertEqual(field.value as? String, "please fail")
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 11))

        // While it works: steering is the default, queueing the choice, and both wait where they can be seen.
        say("a long one")
        XCTAssertTrue(app.buttons["stop"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["sendMode"].label.contains("Steer") || (app.buttons["sendMode"].value as? String ?? "").contains("Steer"))
        say("be brief")
        app.buttons["sendMode"].tap()
        app.buttons["Queue"].firstMatch.tap()
        say("then stop")
        XCTAssertTrue(text(containing: "Queued", in: app).waitForExistence(timeout: 5))
        app.buttons["stop"].tap()
        XCTAssertTrue(waitGone(app.buttons["stop"], 20))
        let modes = FakeRemote.requests().filter { $0["t"] as? String == "send" }.compactMap { $0["mode"] as? String }
        XCTAssertEqual(modes, ["prompt", "prompt", "steer", "followUp"])
    }

    func testTranscriptStaysInsideTheScreen() {
        let app = pairedApp()
        let width = app.windows.firstMatch.frame.width
        for id in ["s-2", "s-3"] {
            app.openSession(id)
            XCTAssertTrue(app.scrollViews["transcript"].waitForExistence(timeout: 10))
            sleep(1)
            let first = text(containing: "You: ", in: app)
            let banner = app.buttons["waitingBanner"] // over s-3, for the question in s-2
            XCTAssertEqual(banner.exists, id == "s-3")
            let gap = first.frame.minY - (banner.exists ? banner.frame.maxY : app.navigationBars.firstMatch.frame.maxY)
            // On the smallest phones neither fits, and then the end is what shows.
            let fits = app.windows.firstMatch.frame.height > 700
            XCTAssertTrue(fits ? (0..<40).contains(gap) : gap < 40, "\(id): a short conversation starts under the header, not \(gap) pt below")
            for e in app.scrollViews["transcript"].staticTexts.allElementsBoundByIndex where e.frame.width > 0 {
                XCTAssertGreaterThanOrEqual(e.frame.minX, 8, "\(id): \(e.label)")
                XCTAssertLessThanOrEqual(e.frame.maxX, width - 8, "\(id): \(e.label)")
            }
            app.navigationBars.buttons.firstMatch.tap()
        }
    }

    func testDemoWorksWithoutAComputerAndLeadsToPairing() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["demoBanner"].waitForExistence(timeout: 5))
        XCTAssertTrue(text(containing: "Demo:", in: app).exists, "clearly labelled")
        app.openSession("demo-1")
        XCTAssertTrue(text(containing: "all three pass", in: app).waitForExistence(timeout: 15))
        XCTAssertTrue(app.descendants(matching: .any)["demoBanner"].exists, "the label stays in the conversation")
        app.buttons["exitDemo"].tap()
        XCTAssertTrue(app.buttons["scanCode"].waitForExistence(timeout: 5), "the way out leads to pairing")
        XCTAssertTrue(FakeRemote.requests().isEmpty, "the demo never touched the network")
    }

    /// Xcode's accessibility audit on each screen: labels, 44 pt targets, contrast, Dynamic Type, clipped text.
    func testAccessibilityAudit() throws {
        let app = XCUIApplication.fresh()
        app.launch()
        try auditAccessibility(app, "pair")
        app.pair()
        app.waitForSessions()
        try auditAccessibility(app, "sessions")
        app.openSession("s-1")
        XCTAssertTrue(text(containing: "all three pass", in: app).waitForExistence(timeout: 15))
        try auditAccessibility(app, "conversation")
        app.navigationBars.buttons.firstMatch.tap()
        FakeRemote.control("/settle?session=s-2") // it runs on, without its question
        app.openSession("s-2")
        XCTAssertTrue(app.buttons["stop"].waitForExistence(timeout: 10))
        try auditAccessibility(app, "conversation while running")
        app.navigationBars.buttons.firstMatch.tap()
        FakeRemote.control("/fail?t=watch")
        app.openSession("s-3")
        XCTAssertTrue(app.buttons["problemTryAgain"].waitForExistence(timeout: 10))
        try auditAccessibility(app, "a session that won't open")
        app.buttons["problemTryAgain"].tap()
        XCTAssertTrue(text(containing: "the tests pass", in: app).waitForExistence(timeout: 10))
        FakeRemote.control("/restart")
        XCTAssertTrue(app.staticTexts["closedSession"].waitForExistence(timeout: 15))
        try auditAccessibility(app, "a closed session")
    }

    func testEveryControlHasALabelAndA44PointTarget() {
        let app = pairedApp()
        app.openSession("s-big")
        XCTAssertTrue(app.buttons["stop"].waitForExistence(timeout: 10))
        for id in ["stop", "send"] where app.buttons[id].exists {
            let b = app.buttons[id]
            XCTAssertFalse(b.label.isEmpty, id)
            XCTAssertGreaterThanOrEqual(b.frame.width, 44, id)
            XCTAssertGreaterThanOrEqual(b.frame.height, 44, id)
        }
        XCTAssertEqual(app.buttons["stop"].label, "Stop")
        for b in app.buttons.allElementsBoundByIndex where b.isHittable {
            XCTAssertFalse(b.label.isEmpty, "a button without a label: \(b.identifier)")
        }
    }

    /// At every size, the title keeps clear of the buttons beside it.
    func testALongTitleStaysBetweenTheButtons() {
        for size in ["UICTContentSizeCategoryL", "UICTContentSizeCategoryAccessibilityXXXL"] {
            let app = XCUIApplication.paired(extra: ["-UIPreferredContentSizeCategoryName", size])
            FakeRemote.control("/title?session=s-3", body: ["title": "Dark theme for code blocks and for everything else too"])
            app.openSession("s-3")
            let title = app.descendants(matching: .any)["sessionMenu"].firstMatch
            XCTAssertTrue(title.waitForExistence(timeout: 10))
            XCTAssertTrue(app.buttons["seeChanges"].waitForExistence(timeout: 5))
            // Round, 44 points wide, whatever iOS reports of the icon in them.
            let back = app.navigationBars.buttons.firstMatch.frame.midX + 22, changes = app.buttons["seeChanges"].frame.midX - 22
            XCTAssertGreaterThanOrEqual(title.frame.minX, back, size)
            XCTAssertLessThanOrEqual(title.frame.maxX, changes, size)
        }
    }
}
