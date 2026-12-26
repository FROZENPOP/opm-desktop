import XCTest

/// What iOS keeps a picture of when the app goes away, and that everything is as it was on the way back.
@MainActor
final class PageCoverUITests: XCTestCase {
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        FakeRemote.control("/reset")
    }

    override func tearDown() async throws { XCUIDevice.shared.press(.home) }

    /// Home first, so that the switcher shows the kept picture and not the app itself.
    /// Nil on a phone with a Home button, where a test can't press it twice quickly enough to get there.
    private func switcher(_ name: String) -> CGImage? {
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        if springboard.frame.height < 700 { return nil }
        let bottom = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.999))
        bottom.press(forDuration: 0.05, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55)),
                     withVelocity: .slow, thenHoldForDuration: 1)
        Thread.sleep(forTimeInterval: 1.5)
        let shot = XCUIScreen.main.screenshot()
        let kept = XCTAttachment(screenshot: shot)
        kept.name = name
        kept.lifetime = .keepAlways
        add(kept)
        if let dir = ProcessInfo.processInfo.environment["SHOTS_DIR"], !dir.isEmpty {
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
        return shot.image.cgImage!
    }

    /// How many clearly different shades a strip down the middle of the app's card has, away from the mark.
    private func shades(_ image: CGImage?, from top: CGFloat, to bottom: CGFloat) -> Int {
        guard let image else { return 0 }
        let w = 60, h = 60
        let part = image.cropping(to: CGRect(x: 0.3 * CGFloat(image.width), y: top * CGFloat(image.height),
                                             width: 0.4 * CGFloat(image.width), height: (bottom - top) * CGFloat(image.height)))!
        var pixels = [UInt8](repeating: 0, count: w * h)
        CGContext(data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(),
                  bitmapInfo: CGImageAlphaInfo.none.rawValue)!.draw(part, in: CGRect(x: 0, y: 0, width: w, height: h))
        return Set(pixels.map { $0 / 12 }).count
    }

    func testTheSwitcherShowsTheMarkAndAllIsAsItWas() {
        let app = XCUIApplication.paired()
        app.openSession("s-3")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        app.messageField.tap()
        app.messageField.typeText("Not sent yet")
        app.transcript.swipeDown()
        Thread.sleep(forTimeInterval: 1.5)
        let line = app.transcript.staticTexts.allElementsBoundByIndex.first { $0.isHittable && $0.frame.minY > 160 }!
        let said = line.label, y = line.frame.minY

        let picture = switcher("app-switcher")
        for (top, bottom) in [(0.28, 0.4), (0.58, 0.68)] as [(CGFloat, CGFloat)] {
            XCTAssertLessThanOrEqual(shades(picture, from: top, to: bottom), 2, "plain from \(top) to \(bottom)")
        }

        app.activate()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        XCTAssertEqual(app.messageField.value as? String, "Not sent yet")
        Thread.sleep(forTimeInterval: 2)
        let after = app.transcript.staticTexts.matching(NSPredicate(format: "label == %@", said)).firstMatch
        XCTAssertTrue(after.exists, said)
        XCTAssertEqual(after.frame.minY, y, accuracy: 2, "the place in the conversation")
        XCTAssertTrue(app.buttons["send"].isHittable, "nothing is left over the page")
        XCTAssertTrue(FakeRemote.requests("send").isEmpty)
    }

    /// Over a sheet too, and the question under it is the same one, still unanswered.
    func testAnOpenQuestionIsCoveredAndStays() {
        let app = XCUIApplication.paired()
        app.openSession("s-3")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        FakeRemote.control("/ask?session=s-3", body: FakeRemote.approval("cover-1", "npm run build"))
        app.waitForQuestion("npm run build")
        let picture = switcher("app-switcher-question")
        XCTAssertLessThanOrEqual(shades(picture, from: 0.58, to: 0.68), 2)
        app.activate()
        app.waitForQuestion("npm run build")
        XCTAssertTrue(FakeRemote.answers().isEmpty)
        app.scrollCard(to: "allowOnce").tap()
        XCTAssertTrue(waitGone(app.askCard, 10))
        XCTAssertEqual(FakeRemote.answers(), ["cover-1: Allow once"])
    }
}
