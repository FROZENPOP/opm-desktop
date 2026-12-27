import XCTest

/// Settings, About: the privacy policy and the help page, which open outside the app.
@MainActor
final class AboutUITests: RemoteTestCase {
    private func settings(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication.fresh(extra: extra)
        app.launch()
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.buttons["settings"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["settings"].firstMatch.tap()
        XCTAssertTrue(app.buttons["settingsDone"].waitForExistence(timeout: 5))
        return app
    }

    /// The page's row, scrolled to where all of it can be seen.
    private func row(_ id: String, in app: XCUIApplication) -> XCUIElement {
        let row = app.descendants(matching: .any)[id].firstMatch
        for _ in 0..<8 where !row.exists || row.frame.maxY > app.frame.maxY - 20 { app.swipeUp(velocity: .slow) }
        app.rest(row)
        return row
    }

    func testBothPagesOpenInTheBrowser() {
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        for (id, title) in [("about-privacy", "Privacy policy"), ("about-support", "Help")] {
            let app = settings()
            let row = row(id, in: app)
            XCTAssertEqual(row.label, title)
            row.tap()
            XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20), title)
            safari.terminate()
        }
    }

    func testAccessibility() throws {
        let app = settings()
        _ = row("about-support", in: app)
        try auditAccessibility(app, "settings")
    }

    func testNothingIsCutAtTheLargestText() {
        let app = settings(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        for id in ["about-privacy", "about-support"] {
            let row = row(id, in: app)
            XCTAssertTrue(row.isHittable, id)
            XCTAssertGreaterThanOrEqual(row.frame.minX, 0)
            XCTAssertLessThanOrEqual(row.frame.maxX, app.frame.maxX)
        }
    }
}
