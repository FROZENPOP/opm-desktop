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
