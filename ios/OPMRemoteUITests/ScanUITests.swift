import XCTest

/// Scanning the pairing code with a stand-in for the camera, and what the sheet says without one.
@MainActor
final class ScanUITests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        FakeRemote.control("/reset")
    }

    private func scan(_ kind: String?, extra: [String] = [], appearance: String? = nil) -> XCUIApplication {
        let app = XCUIApplication.fresh(appearance: appearance, extra: extra)
        app.launchEnvironment["OPM_SCANNER"] = kind
        app.launchEnvironment["OPM_SCANNED"] = FakeRemote.code
        app.launch()
        app.buttons["scanCode"].tap()
        return app
    }

    private func says(_ title: String, _ app: XCUIApplication, line: UInt = #line) {
        let shown = app.staticTexts.matching(NSPredicate(format: "identifier == 'scanProblem' AND label == %@", title)).firstMatch
        XCTAssertTrue(shown.waitForExistence(timeout: 5), title, line: line)
    }

    func testTheFirstScanPairs() {
        let app = scan("allowed")
        let camera = app.buttons["standInCamera"]
        XCTAssertTrue(camera.waitForExistence(timeout: 5))
        camera.tap()
        app.waitForSessions()
    }

    /// Off: how to turn it on, and back from the Settings app it scans, in the same sheet.
    func testTheCameraIsOffUntilTheSettingsApp() throws {
        let app = scan("refused")
        says("The camera is off", app)
        try auditAccessibility(app, "the camera is off")
        XCTAssertTrue(app.buttons["pasteInstead"].isHittable)
        app.buttons["openSettings"].tap()
        XCTAssertTrue(XCUIApplication(bundleIdentifier: "com.apple.Preferences").wait(for: .runningForeground, timeout: 15))
        app.activate()
        XCTAssertTrue(app.buttons["standInCamera"].waitForExistence(timeout: 10), "without opening the sheet again")
    }

    func testACameraThatDoesntStartSaysSoAndIsTriedAgain() {
        let app = scan("broken")
        says("The camera didn’t start", app)
        app.buttons["scanAgain"].tap()
        XCTAssertTrue(app.buttons["standInCamera"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["scanProblem"].waitForExistence(timeout: 1))
    }

    /// The simulator itself: it can't scan, and pasting is the way on.
    func testWithoutACameraThereIsPasting() {
        let app = scan(nil)
        says("No camera here", app)
        app.buttons["pasteInstead"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["codeField"].firstMatch.waitForExistence(timeout: 5))
    }

    func testTheCameraIsOffAtTheLargestText() {
        let app = scan("refused", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        says("The camera is off", app)
        for id in ["openSettings", "pasteInstead"] {
            XCTAssertTrue(app.buttons[id].isHittable, id)
            XCTAssertLessThanOrEqual(app.buttons[id].frame.maxY, app.frame.maxY, id)
        }
    }
}
