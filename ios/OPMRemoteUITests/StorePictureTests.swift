import XCTest

/// The pictures for the App Store and the guide, from the demo, in light and dark. Runs only when STORE_DIR is set
/// (`TEST_RUNNER_STORE_DIR=… xcodebuild test …`); the files go there, in the phone's own size.
@MainActor
final class StorePictureTests: XCTestCase {
    private var dir: URL?

    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        guard let path = ProcessInfo.processInfo.environment["STORE_DIR"], !path.isEmpty else { throw XCTSkip("STORE_DIR isn't set") }
        dir = URL(fileURLWithPath: path)
        try FileManager.default.createDirectory(at: dir!, withIntermediateDirectories: true)
    }

    func testLight() throws { try walk("light") }
    func testDark() throws { try walk("dark") }

    private func walk(_ appearance: String) throws {
        let app = XCUIApplication.fresh(appearance: appearance)
        func shot(_ name: String) throws {
            Thread.sleep(forTimeInterval: 1)
            try app.screenshot().pngRepresentation.write(to: dir!.appendingPathComponent("\(name)-\(appearance).png"))
        }
        func back() {
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
            for _ in 0..<3 { app.collectionViews.firstMatch.swipeDown() }
        }
        app.launch()
        XCTAssertTrue(app.buttons["tryDemo"].waitForExistence(timeout: 10))
        try shot("pair")
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.buttons["session-demo-2"].waitForExistence(timeout: 10))
        try shot("sessions")
        app.openSession("demo-2")
        XCTAssertTrue(app.askCard.waitForExistence(timeout: 10))
        try shot("approval")
        // Answered, so that no page after this has its banner.
        app.scrollCard(to: "deny").tap()
        XCTAssertTrue(text(containing: "won’t run them", in: app).waitForExistence(timeout: 10))
        back()
        app.openSession("demo-1")
        XCTAssertTrue(text(containing: "all three pass", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["stop"].waitForNonExistence(timeout: 10))
        try shot("conversation")
        app.buttons["seeChanges"].tap()
        XCTAssertTrue(app.buttons["file-0"].waitForExistence(timeout: 5))
        try shot("changes")
        app.navigationBars.buttons.firstMatch.tap()
        back()
        app.openSession("demo-6")
        XCTAssertTrue(app.buttons["subagent-0"].firstMatch.waitForExistence(timeout: 10))
        try shot("subagents")
        back()
        app.openSession("demo-5")
        XCTAssertTrue(app.buttons["photo"].firstMatch.waitForExistence(timeout: 10))
        try shot("photo")
        back()
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["folder-f-1"].waitForExistence(timeout: 10))
        try shot("new")
    }
}
