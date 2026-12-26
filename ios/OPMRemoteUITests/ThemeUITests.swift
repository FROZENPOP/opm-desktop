import XCTest

/// Settings, Theme: System, Light and Dark against both settings of the phone, at once and after a relaunch.
@MainActor
final class ThemeUITests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        FakeRemote.control("/reset")
    }

    override func tearDown() async throws { XCUIDevice.shared.appearance = .light }

    /// How light one point of the screen is, from 0 to 1. The place is a part of the window.
    private func light(_ x: CGFloat, _ y: CGFloat) -> Double {
        let image = XCUIScreen.main.screenshot().image.cgImage!
        let part = image.cropping(to: CGRect(x: x * CGFloat(image.width), y: y * CGFloat(image.height), width: 2, height: 2))!
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(part, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return pixel.prefix(3).reduce(0) { $0 + Double($1) } / 765
    }

    /// Within a second or so: the change of the phone's own setting fades.
    private func shows(dark: Bool, _ what: String, at x: CGFloat = 0.012, _ y: CGFloat = 0.7, line: UInt = #line) {
        for _ in 0..<15 where (light(x, y) < 0.35) != dark { Thread.sleep(forTimeInterval: 0.1) }
        XCTAssertEqual(light(x, y) < 0.35, dark, "\(what): \(light(x, y))", line: line)
    }

    private func choose(_ theme: String, _ app: XCUIApplication) {
        app.descendants(matching: .any)["theme"].firstMatch.tap()
        let item = app.buttons[theme].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 3), theme)
        item.tap()
        XCTAssertTrue(item.waitForNonExistence(timeout: 3) || app.descendants(matching: .any)["theme"].firstMatch.isHittable)
    }

    func testEachChoiceAgainstBothSettingsAndARelaunch() {
        XCUIDevice.shared.appearance = .light
        let app = XCUIApplication.paired()
        for (theme, dark) in [("System", nil), ("Dark", true), ("Light", false), ("System", nil)] as [(String, Bool?)] {
            app.buttons["settings"].tap()
            XCTAssertTrue(app.buttons["settingsDone"].waitForExistence(timeout: 5))
            choose(theme, app)
            // The open sheet, at once, and while the phone's own setting changes under it.
            for phoneIsDark in [false, true, false] {
                XCUIDevice.shared.appearance = phoneIsDark ? .dark : .light
                shows(dark: dark ?? phoneIsDark, "\(theme), sheet, phone dark: \(phoneIsDark)")
            }
            app.buttons["settingsDone"].tap()
            XCTAssertTrue(app.buttons["settingsDone"].waitForNonExistence(timeout: 5))
            for phoneIsDark in [true, false] {
                XCUIDevice.shared.appearance = phoneIsDark ? .dark : .light
                shows(dark: dark ?? phoneIsDark, "\(theme), list, phone dark: \(phoneIsDark)")
            }
            // Kept, and there again after a relaunch, against the opposite setting of the phone.
            app.terminate()
            app.launchEnvironment["OPM_RESET"] = nil
            XCUIDevice.shared.appearance = dark == true ? .light : .dark
            app.launch()
            app.waitForSessions()
            shows(dark: dark ?? true, "\(theme), after a relaunch")
            XCUIDevice.shared.appearance = .light
        }
    }

    /// A menu and a question that are open while the phone's setting changes, with System; and with a choice, they have it.
    func testOpenMenusAndQuestionsHaveItToo() {
        XCUIDevice.shared.appearance = .light
        let app = XCUIApplication.paired()
        app.openSession("s-3")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        func menu(dark: Bool, _ what: String) {
            let item = app.buttons["Rename"].firstMatch
            XCTAssertTrue(item.waitForExistence(timeout: 3))
            let frame = item.frame, window = app.windows.firstMatch.frame
            shows(dark: dark, what, at: (frame.maxX - 6) / window.width, frame.midY / window.height)
        }
        app.buttons["sessionMenu"].tap()
        menu(dark: false, "the menu, light")
        XCUIDevice.shared.appearance = .dark
        menu(dark: true, "the open menu, after the phone went dark")
        app.closeMenu()

        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["settings"].tap()
        choose("Light", app)
        app.buttons["settingsDone"].tap()
        app.openSession("s-3")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        app.buttons["sessionMenu"].tap()
        menu(dark: false, "the menu, Light on a dark phone")
    }
}
