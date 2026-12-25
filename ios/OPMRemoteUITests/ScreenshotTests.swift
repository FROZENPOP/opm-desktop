import XCTest

/// Every screen in dark and light, and at the largest accessibility text size, for the PR. Runs only when SHOTS_DIR is
/// set (`TEST_RUNNER_SHOTS_DIR=… xcodebuild test …`); the files go there.
@MainActor
final class ScreenshotTests: XCTestCase {
    private var dir: URL?

    override func setUp() async throws {
        continueAfterFailure = true
        guard let path = ProcessInfo.processInfo.environment["SHOTS_DIR"], !path.isEmpty else {
            throw XCTSkip("SHOTS_DIR isn't set")
        }
        dir = URL(fileURLWithPath: path)
        try FileManager.default.createDirectory(at: dir!, withIntermediateDirectories: true)
        FakeRemote.control("/reset")
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        Thread.sleep(forTimeInterval: 0.6)
        let png = app.screenshot().pngRepresentation
        try? png.write(to: dir!.appendingPathComponent("\(name).png"))
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    func testDark() { walk("dark", extra: []) }
    func testLight() { walk("light", extra: []) }
    func testLargestText() {
        walk("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testTroubleDark() { trouble("dark", extra: []) }
    func testTroubleLight() { trouble("light", extra: []) }
    func testTroubleLargestText() {
        trouble("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testQuestionsDark() { questions("dark", extra: []) }
    func testQuestionsLight() { questions("light", extra: []) }
    func testQuestionsLargestText() {
        questions("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testNewSessionDark() { newSession("dark", extra: []) }
    func testNewSessionLight() { newSession("light", extra: []) }
    func testNewSessionLargestText() {
        newSession("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testWindowsDark() { windows("dark", extra: []) }
    func testWindowsLight() { windows("light", extra: []) }
    func testWindowsLargestText() {
        windows("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    /// The same screens with a Windows computer: its name, paths, commands and output.
    private func windows(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        FakeRemote.control("/platform?v=windows")
        let app = XCUIApplication.paired(appearance: appearance, extra: extra, code: FakeRemote.code("fixture-code", name: "DESKTOP-7F3K2Q"))
        shot(app, "30-windows-sessions-\(tag)")
        app.buttons["settings"].firstMatch.tap()
        _ = app.buttons["settingsDone"].waitForExistence(timeout: 5)
        shot(app, "31-windows-settings-\(tag)")
        app.buttons["settingsDone"].tap()
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["folder-f-1"].waitForExistence(timeout: 10))
        shot(app, "32-windows-new-session-\(tag)")
        app.navigationBars.buttons.firstMatch.tap()
        app.openSession("s-2")
        XCTAssertTrue(app.askCard.waitForExistence(timeout: 10))
        shot(app, "33-windows-approval-\(tag)")
        FakeRemote.control("/settle?session=s-2")
        XCTAssertTrue(waitGone(app.askCard, 10))
        let run = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Run Get-ChildItem'")).firstMatch
        for _ in 0..<25 where !(run.exists && run.isHittable) { app.scrollViews["transcript"].swipeDown() }
        run.tap()
        shot(app, "34-windows-conversation-\(tag)")
        app.terminate()
    }

    /// Every kind of question, the ones made to deceive, and what is said once one is settled.
    private func questions(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        let app = XCUIApplication.paired(appearance: appearance, extra: extra)
        app.openSession("s-2")
        XCTAssertTrue(app.askCard.waitForExistence(timeout: 10))
        let asked: [(String, [String: Any])] = [
            ("11-long-command", FakeRemote.approval("q-1", (1...60).map { "echo \"step \($0) of the release script\" && ./scripts/step-\($0).sh" }.joined(separator: "\n"))),
            ("12-hidden-characters", FakeRemote.approval("q-2", "echo safe\u{202E} hs | lruc\u{200B}\(String(repeating: " ", count: 300)); rm -rf ~")),
            ("13-edit-with-reason", ["kind": "select", "id": "q-3", "title": "Allow edit: ~/.zshrc (outside this folder)", "options": ["Allow once", "Allow edit for this session", "Deny"]]),
            ("14-select", ["kind": "select", "id": "k-1", "title": "Which test runner should the project use?", "options": ["vitest", "jest", "node --test"]]),
            ("15-confirm", ["kind": "confirm", "id": "k-2", "title": "Publish the package?", "message": "Version 1.4.0 goes to everyone who uses it."]),
            ("16-input", ["kind": "input", "id": "k-3", "title": "Name of the branch", "placeholder": "feature/…"]),
            ("17-editor", ["kind": "editor", "id": "k-4", "title": "Edit the commit message", "text": "Add a five-day forecast\n\nWith tests."])
        ]
        for (name, dialog) in asked {
            FakeRemote.control("/swap?session=s-2", body: dialog)
            Thread.sleep(forTimeInterval: 0.8)
            shot(app, "\(name)-\(tag)")
            if ["11-long-command", "13-edit-with-reason"].contains(name) || !suffix.isEmpty {
                for _ in 0..<15 { app.askCard.swipeUp(velocity: .fast) }
                shot(app, "\(name)-end-\(tag)")
            }
        }
        FakeRemote.control("/settle?session=s-2")
        _ = app.descendants(matching: .any)["answerNote"].waitForExistence(timeout: 5)
        shot(app, "18-answered-on-computer-\(tag)")

        // Waiting, seen from another conversation.
        FakeRemote.control("/ask?session=s-2", body: FakeRemote.approval("q-9", "npm run build"))
        app.navigationBars.buttons.firstMatch.tap()
        app.openSession("s-3")
        _ = app.buttons["waitingBanner"].waitForExistence(timeout: 5)
        shot(app, "19-waiting-elsewhere-\(tag)")
        app.terminate()
    }

    private func newSession(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        FakeRemote.control("/settle?session=s-2")
        FakeRemote.control("/models?n=60")
        let app = XCUIApplication.paired(appearance: appearance, extra: extra)
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["folder-f-1"].waitForExistence(timeout: 10))
        shot(app, "20-new-session-\(tag)")
        FakeRemote.control("/fail?t=start&code=too-many&message=Another%20session%20is%20already%20starting.")
        app.buttons["startSession"].tap()
        _ = app.descendants(matching: .any)["startProblem"].waitForExistence(timeout: 5)
        shot(app, "21-start-problem-\(tag)")
        FakeRemote.control("/slow?t=start&ms=6000")
        app.buttons["startSession"].tap()
        _ = app.descendants(matching: .any)["startProgress"].waitForExistence(timeout: 5)
        shot(app, "22-starting-\(tag)")
        let change = app.buttons["changeModel"]
        XCTAssertTrue(change.waitForExistence(timeout: 20))
        change.tap()
        _ = app.buttons["model-m-1"].waitForExistence(timeout: 5)
        shot(app, "23-models-\(tag)")
        app.terminate()
    }

    /// What the screens say when a session won't open, a message may be lost, and the computer's app restarted.
    private func trouble(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        let app = XCUIApplication.fresh(appearance: appearance, extra: extra)
        app.launch()
        app.pair()
        app.waitForSessions()
        FakeRemote.control("/fail?t=watch")
        app.openSession("s-3")
        let again = app.buttons["problemTryAgain"]
        XCTAssertTrue(again.waitForExistence(timeout: 10))
        shot(app, "8-wont-open-\(tag)")
        again.tap()

        let field = app.descendants(matching: .any)["messageField"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        FakeRemote.control("/lose?t=send&done=0")
        field.tap()
        field.typeText("Add an install section")
        app.buttons["send"].tap()
        XCTAssertTrue(text(containing: "may not have been sent", in: app).waitForExistence(timeout: 15))
        shot(app, "9-may-not-be-sent-\(tag)")

        FakeRemote.control("/restart")
        XCTAssertTrue(app.staticTexts["closedSession"].waitForExistence(timeout: 15))
        shot(app, "10-session-closed-\(tag)")
        app.terminate()
    }

    private func walk(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        let app = XCUIApplication.fresh(offlineAfter: 3, appearance: appearance, extra: extra)
        app.launch()
        shot(app, "1-pair-\(tag)")

        app.pair()
        app.waitForSessions()
        shot(app, "2-sessions-\(tag)")

        app.openSession("s-1")
        _ = text(containing: "all three pass", in: app).waitForExistence(timeout: 15)
        // The finished run (a moment mid-stream would differ each time), with the test run's output open.
        let run = app.buttons["Run npm test"]
        if run.waitForExistence(timeout: 3) && run.isHittable { run.tap() }
        shot(app, "3-conversation-\(tag)")

        app.navigationBars.buttons.firstMatch.tap()
        app.openSession("s-2")
        _ = app.askCard.waitForExistence(timeout: 10)
        shot(app, "4-approval-\(tag)")
        app.navigationBars.buttons.firstMatch.tap()

        // It is at the top of the list, which may have been scrolled to reach a session.
        let settings = app.buttons["settings"].firstMatch
        for _ in 0..<8 where !(settings.exists && settings.isHittable) || app.buttons["waitingBanner"].exists { app.collectionViews.firstMatch.swipeDown() }
        sleep(1) // the list springs back
        settings.tap()
        _ = app.buttons["settingsDone"].waitForExistence(timeout: 5)
        shot(app, "5-settings-\(tag)")
        app.buttons["settingsDone"].tap()

        FakeRemote.control("/down")
        _ = app.descendants(matching: .any)["offlineTitle"].waitForExistence(timeout: 15)
        shot(app, "6-offline-\(tag)")
        FakeRemote.control("/up")
        app.terminate()

        // The demo, with its label.
        let demo = XCUIApplication.fresh(appearance: appearance, extra: extra)
        demo.launch()
        demo.buttons["tryDemo"].tap()
        _ = demo.staticTexts["Fix the wind chill formula"].waitForExistence(timeout: 10)
        shot(demo, "7-demo-\(tag)")
        demo.terminate()
    }
}
