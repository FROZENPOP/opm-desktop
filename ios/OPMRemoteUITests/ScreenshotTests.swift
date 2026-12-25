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
        _ = app.descendants(matching: .any)["waitingApproval"].waitForExistence(timeout: 10)
        shot(app, "4-waiting-approval-\(tag)")
        app.navigationBars.buttons.firstMatch.tap()

        app.buttons["settings"].firstMatch.tap()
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
