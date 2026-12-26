import XCTest

/// Dictation on screen, with a stand-in that speaks: the simulator recognises nothing.
@MainActor
final class DictationUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        FakeRemote.control("/reset")
    }

    private func start(_ speech: String?, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication.fresh(extra: extra)
        if let speech { app.launchEnvironment["OPM_SPEECH"] = speech }
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-3")
        XCTAssertTrue(app.buttons["dictate"].waitForExistence(timeout: 10))
        return app
    }

    private func said(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'dictatedText' AND label CONTAINS %@", s)).firstMatch
    }

    func testWordsComeInAndNothingIsSent() throws {
        let app = start("works")
        XCTAssertGreaterThanOrEqual(app.buttons["dictate"].frame.width, 44)
        app.messageField.tap()
        app.messageField.typeText("Look:")
        app.buttons["dictate"].tap()
        XCTAssertTrue(said(app, "Look: The inline").waitForExistence(timeout: 5))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        XCTAssertFalse(app.buttons["send"].exists, "nothing to send with while it listens")
        XCTAssertTrue(said(app, "match it to the").waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["Your phone turns speech into text. No audio is sent."].exists)
        try auditAccessibility(app, "dictation")
        app.buttons["dictationDone"].tap()
        XCTAssertTrue(app.buttons["dictate"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.messageField.value as? String, "Look: The inline code in this screenshot is still too light, can you match it to the page?")
        XCTAssertTrue(FakeRemote.requests("send").isEmpty)
        app.buttons["send"].tap()
        XCTAssertTrue(text(containing: "match it to the page?", in: app).waitForExistence(timeout: 5))
        XCTAssertEqual(FakeRemote.requests("send").count, 1)
    }

    func testCancelTheBackgroundAndACallKeepTheWords() {
        let app = start("works")
        app.buttons["dictate"].tap()
        XCTAssertTrue(said(app, "The inline code").waitForExistence(timeout: 5))
        app.buttons["dictationCancel"].tap()
        XCTAssertTrue(app.buttons["dictate"].waitForExistence(timeout: 3))
        XCTAssertTrue((app.messageField.value as? String ?? "").hasPrefix("The inline code"))
        app.buttons["dictate"].tap()
        XCTAssertTrue(app.buttons["dictationDone"].waitForExistence(timeout: 3))
        XCTAssertTrue(said(app, "The inline code").waitForExistence(timeout: 5))
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 5))
        app.activate()
        XCTAssertTrue(app.buttons["dictate"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["dictationDone"].exists)
        XCTAssertTrue((app.messageField.value as? String ?? "").hasPrefix("The inline code"))
        XCTAssertTrue(FakeRemote.requests("send").isEmpty)
    }

    func testACallTakesTheMicrophone() {
        let app = start("taken")
        app.buttons["dictate"].tap()
        XCTAssertTrue(app.staticTexts["dictationProblem"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["dictationProblem"].label.contains("something else needed the microphone"))
        XCTAssertEqual(app.messageField.value as? String, "The inline code in")
    }

    func testARefusalSaysHowToChangeIt() {
        let app = start("refused")
        app.buttons["dictate"].tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.alerts.buttons["Open Settings"].exists)
        app.alerts.buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["dictate"].waitForExistence(timeout: 3))
    }

    func testALanguageThePhoneDoesntHave() {
        var app = start("language")
        app.buttons["dictate"].tap()
        XCTAssertTrue(app.staticTexts["dictationProblem"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["dictationProblem"].label.hasPrefix("This iPhone can’t turn Welsh into text by itself"))
        app.terminate()
        FakeRemote.control("/reset")
        app = start("slow")
        app.buttons["dictate"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["dictationPreparing"].firstMatch.waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["dictationDone"].isEnabled)
        XCTAssertTrue(said(app, "The inline").waitForExistence(timeout: 8))
    }

    /// What the simulator itself says, with the app's own recogniser. Where the language is set up it knows at once that
    /// it can't work, else after iOS's question; it touches no microphone either way.
    func testTheRealOneWhereNothingIsRecognised() {
        let app = start(nil)
        app.buttons["dictate"].tap()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["Allow"].firstMatch
        if !app.staticTexts["dictationProblem"].waitForExistence(timeout: 3), allow.exists { allow.tap() }
        XCTAssertTrue(app.staticTexts["dictationProblem"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["dictationProblem"].label.contains("into text by itself"), app.staticTexts["dictationProblem"].label)
    }

    func testANewSessionsFirstMessageAndTheLargestText() {
        let app = start("works", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["dictate"].waitForExistence(timeout: 5))
        app.buttons["dictate"].tap()
        XCTAssertTrue(said(app, "The inline code").waitForExistence(timeout: 5))
        for b in ["dictationCancel", "dictationDone"] {
            XCTAssertTrue(app.buttons[b].isHittable, b)
            XCTAssertLessThanOrEqual(app.buttons[b].frame.maxY, app.frame.height)
        }
        app.buttons["dictationDone"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["firstMessage"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue((app.descendants(matching: .any)["firstMessage"].firstMatch.value as? String ?? "").hasSuffix("page?"))
    }
}
