import XCTest

/// Section E of the second design, and the repairs that show in a conversation. Against test/fake-remote's scenes.
@MainActor
final class SubagentUITests: RemoteTestCase {
    override func setUp() async throws {
        try await super.setUp()
        FakeRemote.control("/scene?v=subagents")
    }

    override func tearDown() async throws { FakeRemote.control("/up") }

    private func heading(_ app: XCUIApplication) -> String { app.descendants(matching: .any)["subagents"].firstMatch.label }
    private func rows(_ app: XCUIApplication) -> [String] {
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'subagent-'")).allElementsBoundByIndex.map(\.label)
    }

    private func open(_ app: XCUIApplication, _ id: String) {
        if !app.buttons["newSession"].exists { app.navigationBars.buttons.firstMatch.tap() }
        XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
        app.openSession(id)
        XCTAssertTrue(app.descendants(matching: .any)["subagents"].firstMatch.waitForExistence(timeout: 10), id)
    }

    func testEveryStateReadsAsDesigned() throws {
        let app = XCUIApplication.paired()
        open(app, "g-four")
        XCTAssertTrue(heading(app).hasPrefix("4 subagents"), heading(app))
        XCTAssertNotNil(heading(app).firstMatch(of: /\d+s/), heading(app))
        XCTAssertEqual(rows(app), [
            "Scout, done. Find where photos are read from disk. src/import.ts (lines 10-62): opens each photo.",
            "Scout, running. Check how duplicates are detected. Read src/hash.ts.",
            "Scout, running. Look at how thumbnails are made. Grep sharp( in src.",
            "Researcher, failed. Explain how the exifr package reads a file. It ended unexpectedly."
        ])
        for i in 0..<4 {
            let r = app.buttons["subagent-\(i)"].frame
            XCTAssertGreaterThanOrEqual(r.height, 55.5)
            XCTAssertTrue(app.buttons["subagent-\(i)"].isHittable, "all four are on the page")
        }
        try auditAccessibility(app, "four subagents")

        open(app, "g-chain")
        XCTAssertTrue(heading(app).hasPrefix("3 subagents in a row, Step 2 of 3 · 1m"), heading(app))
        XCTAssertEqual(rows(app)[2], "Scout. Find where our code uses them. Waiting for step 2.")

        open(app, "g-ended")
        let all = app.descendants(matching: .any).matching(identifier: "subagents").allElementsBoundByIndex.map(\.label)
        XCTAssertTrue(all.contains("1 subagent, 34s") && all.contains("2 subagents, Stopped after 21s"), "\(all)")
        XCTAssertTrue(rows(app).contains("Scout, stopped. Find the tests that touch the cache. Read src/cache.test.ts."), "\(rows(app))")
        app.transcript.swipeDown() // nothing half under the header
        try auditAccessibility(app, "ended subagents")

        open(app, "g-failed")
        XCTAssertEqual(rows(app), ["Researcher, failed. Measure the first library. It couldn’t start.", "Researcher, not run. Measure the second library."])
        open(app, "g-none")
        XCTAssertEqual(rows(app).filter { $0.hasPrefix("Researcher, failed.") }.count, 4)
        open(app, "g-start")
        XCTAssertEqual(heading(app), "Subagents, Starting")
        XCTAssertEqual(rows(app), [])
    }

    func testThePageOfOneFollowsWhileItRuns() throws {
        let app = XCUIApplication.paired()
        open(app, "g-four")
        app.buttons["subagent-0"].tap()
        let task = app.descendants(matching: .any)["subagentTask"].firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 5))
        XCTAssertTrue(task.label.hasSuffix("whether any read could be skipped."), "in full")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == 'Scout'")).firstMatch.exists || text(containing: "Speed up the photo import · Done", in: app).exists)
        XCTAssertTrue(app.descendants(matching: .any)["step-2"].firstMatch.label.contains("src/exif.ts"))
        XCTAssertEqual(app.staticTexts["subagentFacts"].label, "qwen3:8b · 6 turns · 18k tokens read. Subagents can look at files but not change them.")
        try auditAccessibility(app, "a subagent")
        app.navigationBars.buttons.firstMatch.tap()

        app.buttons["subagent-3"].tap()
        XCTAssertTrue(app.staticTexts["subagentReason"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["subagentReason"].label.contains("model not found"))
        app.navigationBars.buttons.firstMatch.tap()

        // It finishes while its page is open; the conversation below went on meanwhile.
        app.buttons["subagent-1"].tap()
        XCTAssertTrue(app.staticTexts["subagentNoResult"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["subagentNoResult"].label, "Not finished yet")
        XCTAssertTrue(app.staticTexts["subagentCut"].exists)
        let before = FakeRemote.requests("subagent").count
        FakeRemote.control("/put?session=g-four", body: [["op": "put", "item": ["id": "g4-3", "kind": "tool", "name": "subagent", "title": "", "state": "running", "startedAgo": 60,
            "subagents": ["mode": "parallel", "list": [["kind": "scout", "task": "A", "state": "done"], ["kind": "scout", "task": "Check how duplicates are detected", "state": "done", "line": "By size"]]]]]])
        XCTAssertTrue(text(containing: "Speed up the photo import · Done", in: app).waitForExistence(timeout: 5))
        XCTAssertGreaterThan(FakeRemote.requests("subagent").count, before)
        XCTAssertEqual(FakeRemote.requests("unwatch").count, 0, "still watching underneath")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["subagent-1"].label.contains("By size"))

        open(app, "g-chain")
        app.buttons["subagent-2"].tap()
        XCTAssertTrue(app.staticTexts["subagentNoResult"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["subagentNoResult"].label, "Waiting for step 2")
        XCTAssertTrue(app.descendants(matching: .any)["subagentTask"].firstMatch.label.hasPrefix("Find where our code uses them. Say which files"))
        app.navigationBars.buttons.firstMatch.tap()
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
        XCTAssertGreaterThan(FakeRemote.requests("unwatch").count, 0)
    }

    /// Drawn where the reader is, however long: the page answers at once, and scrolls without a stop.
    func testAVeryLongResultOpensAtOnce() throws {
        FakeRemote.control("/long?n=6000")
        let log = NSTemporaryDirectory() + "long-result.txt"
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_FRAME_LOG"] = log
        app.launch()
        app.pair()
        app.waitForSessions()
        open(app, "g-four")
        let start = CACurrentMediaTime()
        app.buttons["subagent-0"].tap()
        XCTAssertTrue(text(containing: "Paragraph 1 says", in: app).waitForExistence(timeout: 10))
        for _ in 0..<4 { app.scrollViews["subagentPage"].swipeUp(velocity: .fast) }
        Thread.sleep(forTimeInterval: 1)
        XCTAssertFalse(text(containing: "Paragraph 1 says", in: app).isHittable)
        let gaps = try String(contentsOfFile: log, encoding: .utf8).split(separator: "\n").compactMap { line -> Double? in
            let f = line.split(separator: " ").compactMap { Double($0) }
            return f.count == 2 && f[0] >= start ? f[1] : nil
        }
        print("FRAMES a result of 6,000 paragraphs: \(gaps.count) frames, longest \(Int(gaps.max() ?? 0)) ms, \(gaps.filter { $0 > 34 }.count) over 34 ms")
        XCTAssertLessThan(gaps.max() ?? 0, 500)
    }

    /// A conversation that fits on the page opens at its start, not pushed up under the header.
    func testAConversationThatFitsShowsAllOfItself() {
        let app = XCUIApplication.paired()
        // On the smallest phone the longer one doesn't fit, and opens at its end as any other.
        let (id, start) = app.frame.height < 700 ? ("g-chain", "You: What would break") : ("g-ended", "You: Which parts")
        for _ in 0..<2 {
            open(app, id)
            Thread.sleep(forTimeInterval: 1)
            let first = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
            XCTAssertTrue(first.exists)
            XCTAssertGreaterThanOrEqual(first.frame.minY, app.navigationBars.firstMatch.frame.maxY)
        }
    }

    func testFourSubagentsScrollAtTheLargestText() throws {
        let app = XCUIApplication.paired(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.openSession("g-four")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        for i in (0..<4).reversed() {
            let r = app.buttons["subagent-\(i)"]
            for _ in 0..<10 where !(r.exists && r.isHittable) { app.transcript.swipeDown(velocity: .slow) }
            XCTAssertTrue(r.isHittable, "\(i)")
            XCTAssertLessThanOrEqual(r.frame.maxX, app.frame.maxX)
        }
        app.buttons["subagent-0"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["subagentTask"].firstMatch.waitForExistence(timeout: 5))
        let facts = app.staticTexts["subagentFacts"]
        for _ in 0..<20 where !(facts.exists && facts.isHittable) { app.scrollViews["subagentPage"].swipeUp() }
        XCTAssertTrue(facts.isHittable, "to the end of the page")
    }

    // MARK: Repairs in the conversation

    private func pasteboardSays(_ app: XCUIApplication) -> String {
        app.messageField.tap()
        app.messageField.press(forDuration: 1.2)
        let paste = app.menuItems["Paste"].firstMatch
        if !paste.waitForExistence(timeout: 2) { app.messageField.tap(); _ = paste.waitForExistence(timeout: 3) }
        paste.tap()
        Thread.sleep(forTimeInterval: 0.6)
        return app.messageField.value as? String ?? ""
    }

    /// F9
    func testCopyingAnAnswerAMessageAndCode() {
        let app = XCUIApplication.paired()
        app.openSession("g-ended")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        FakeRemote.control("/put?session=g-ended", body: [["op": "put", "item": ["id": "md", "kind": "text", "markdown": "Use **bold** and\n\n```sh\nnpm run build\n```"]]])
        let copy = app.buttons["copyCode"]
        XCTAssertTrue(copy.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(copy.frame.width, 43.9)
        XCTAssertGreaterThanOrEqual(copy.frame.height, 43.9)
        copy.tap()
        XCTAssertEqual(pasteboardSays(app), "npm run build")
        app.transcript.swipeDown()
        for _ in 0..<4 where !text(containing: "Use bold and", in: app).isHittable { app.transcript.swipeUp() }

        app.rest(text(containing: "Use bold and", in: app))
        text(containing: "Use bold and", in: app).press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["copyText"].waitForExistence(timeout: 3))
        app.buttons["copyText"].tap()
        let said = pasteboardSays(app)
        XCTAssertTrue(said.contains("Use **bold** and") && said.contains("```sh"), said)

        let mine = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'You: Check the cache and its tests.'")).firstMatch
        // By little: on a small phone the keyboard and the message box leave less of the page than a swipe goes by.
        for _ in 0..<20 where !mine.isHittable { app.drag(from: app.transcript.frame.minY + 20, by: 80) }
        app.rest(mine)
        mine.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["copyText"].waitForExistence(timeout: 3))
        app.buttons["copyText"].tap()
        XCTAssertTrue(pasteboardSays(app).contains("Check the cache and its tests."))
    }

    /// F10 and F14
    func testAToolKeepsItsTimeAndAStoppedOneIsNotAFailure() {
        let app = XCUIApplication.paired()
        app.openSession("g-start")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        FakeRemote.control("/put?session=g-start", body: [["op": "put", "item": ["id": "run", "kind": "tool", "name": "bash", "title": "npm test", "state": "running", "startedAgo": 90]]])
        func time() -> String { app.staticTexts.matching(NSPredicate(format: "label MATCHES '1m [0-9]+s'")).firstMatch.label }
        XCTAssertTrue(app.buttons["Run npm test, running"].waitForExistence(timeout: 5))
        func seconds(_ clock: String) -> Int {
            let n = clock.split(separator: " ").compactMap { Int($0.dropLast()) }
            return n.count == 2 ? n[0] * 60 + n[1] : -1
        }
        let before = seconds(time())
        XCTAssertGreaterThanOrEqual(before, 90)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
        app.openSession("g-start")
        XCTAssertTrue(app.buttons["Run npm test, running"].waitForExistence(timeout: 5))
        XCTAssertGreaterThan(seconds(time()), before, "it went on meanwhile")
        app.buttons["stop"].tap()
        XCTAssertTrue(app.buttons["Run npm test, stopped"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Run npm test, failed"].exists)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'session-g-start' AND label CONTAINS 'Stopped'")).firstMatch.waitForExistence(timeout: 5))
    }

    /// F13: an approval and a question read apart in the list, the header and the banner.
    func testAnApprovalAndAQuestionReadApart() {
        FakeRemote.control("/reset")
        let app = XCUIApplication.paired()
        for (dialog, words, line) in [(FakeRemote.approval("q-1", "npm run build"), "Needs approval", "wants to run npm run build"),
                                      (["kind": "select", "id": "q-2", "title": "Which test runner?", "options": ["vitest", "jest"]] as [String: Any], "Has a question", "Which test runner?")] {
            FakeRemote.control("/swap?session=s-2", body: dialog)
            let row = app.buttons.matching(NSPredicate(format: "identifier == 'session-s-2' AND label CONTAINS %@ AND label CONTAINS %@", words, line)).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 5), words)
            app.openSession("s-3")
            let banner = app.buttons["waitingBanner"].firstMatch
            XCTAssertTrue(banner.waitForExistence(timeout: 5))
            XCTAssertTrue(banner.label.contains(words) && banner.label.contains(line), banner.label)
            banner.tap()
            let title = app.buttons.matching(NSPredicate(format: "identifier == 'sessionMenu' AND label CONTAINS %@", words)).firstMatch
            XCTAssertTrue(title.waitForExistence(timeout: 5), words)
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
        }
    }

    /// F16: the list looks the same the first time and after coming back.
    func testTheLargeTitleIsThereFromTheStart() {
        let app = XCUIApplication.paired()
        let title = app.staticTexts["Sessions"].firstMatch
        let first = title.frame
        app.openSession("g-ended")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.6)
        XCTAssertEqual(title.frame, first)
        XCTAssertGreaterThan(first.height, 34)
    }

    /// F18 and F19: one line for the demo at the largest text; a banner on the model page; Paste is large enough.
    func testSmallThings() {
        FakeRemote.control("/reset")
        var app = XCUIApplication.fresh(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.launch()
        app.buttons["tryDemo"].tap()
        let exit = app.buttons["exitDemo"]
        XCTAssertTrue(exit.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Demo"].exists)
        XCTAssertEqual(app.staticTexts["Demo"].frame.midY, exit.frame.midY, accuracy: 6, "on one line")
        app.terminate()

        app = XCUIApplication.fresh()
        app.launch()
        app.buttons["pasteCode"].tap()
        let paste = app.buttons["Paste"].firstMatch
        XCTAssertTrue(paste.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(paste.frame.height, 43.9)
        app.navigationBars.buttons["Cancel"].tap()
        FakeRemote.control("/models?n=60")
        app.pair()
        app.waitForSessions()
        app.buttons["newSession"].tap()
        let all = app.buttons["allModels"]
        XCTAssertTrue(app.buttons["folder-f-1"].waitForExistence(timeout: 10))
        for _ in 0..<5 where !(all.exists && all.isHittable) { app.scrollViews.firstMatch.swipeUp() }
        all.tap()
        XCTAssertTrue(app.navigationBars["Model"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["waitingBanner"].allElementsHittable)
    }
}

private extension XCUIElement {
    var allElementsHittable: Bool { exists && isHittable }
}
