import XCTest

/// Against test/fake-remote: pair by pasted code, list, open, stream, send, stop, lose and regain the connection.
@MainActor
final class LiveSessionUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        FakeRemote.control("/reset")
    }

    func testPairListOpenStreamSendStop() {
        let app = XCUIApplication.fresh()
        app.launch()

        app.pair()
        app.waitForSessions()
        XCTAssertTrue(text(containing: "Connected to Studio Mac", in: app).exists)
        XCTAssertTrue(app.staticTexts["weather-cli"].exists || text(containing: "weather-cli", in: app).exists)

        // Open the live session: the snapshot, then text streaming in.
        app.buttons["session-s-1"].tap()
        XCTAssertTrue(text(containing: "Wind chill is wrong below 5 km/h", in: app).waitForExistence(timeout: 10))
        XCTAssertTrue(text(containing: "all three pass", in: app).waitForExistence(timeout: 15), "the streamed answer")
        XCTAssertTrue(text(containing: "Ready", in: app).waitForExistence(timeout: 10), "idle after the run")

        // Send a message: it appears and its answer streams back.
        let field = app.textFields["messageField"].firstMatch.exists ? app.textFields["messageField"] : app.textViews["messageField"]
        field.tap()
        field.typeText("Please add a test for 10 km/h")
        app.buttons["send"].tap()
        XCTAssertTrue(text(containing: "You said", in: app).waitForExistence(timeout: 10))
        XCTAssertTrue(text(containing: "Run the tests", in: app).waitForExistence(timeout: 15))

        // Send again and stop it while it runs.
        field.tap()
        field.typeText("Now write a long answer")
        app.buttons["send"].tap()
        let stop = app.buttons["stop"]
        XCTAssertTrue(stop.waitForExistence(timeout: 5))
        stop.tap()
        XCTAssertTrue(text(containing: "Stopped.", in: app).waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["stop"].waitForExistence(timeout: 1))
        let sent = FakeRemote.requests().filter { $0["t"] as? String == "send" }.compactMap { $0["text"] as? String }
        XCTAssertEqual(sent, ["Please add a test for 10 km/h", "Now write a long answer"])
    }
}
