import XCTest

/// Starting a session and changing its model, against test/fake-remote.
@MainActor
final class NewSessionUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        FakeRemote.control("/reset")
    }

    private func openNew(_ app: XCUIApplication) {
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["folder-f-1"].waitForExistence(timeout: 10))
    }

    private func type(_ text: String, _ app: XCUIApplication) {
        let field = app.descendants(matching: .any)["firstMessage"].firstMatch
        field.tap()
        field.typeText(text)
    }

    // MARK: 6. New session

    /// What can't be seen in a folder's name is spelled out, and said.
    func testAFoldersNameHidesNothing() {
        FakeRemote.control("/folder?id=f-1", body: ["name": "safe\u{202E}gnihton", "path": "~/Projects/safe\u{202E}gnihton"])
        FakeRemote.control("/folder?id=f-2", body: ["name": "Clean\u{200B}up", "path": "~/Projects/Clean\u{200B}up"])
        FakeRemote.control("/folder?id=f-3", body: ["name": "ישן", "path": "~/Projects/תמונות/ישן"])
        let app = XCUIApplication.paired()
        openNew(app)
        for (id, code) in [("f-1", "U+202E"), ("f-2", "U+200B")] {
            let said = app.buttons["folder-\(id)"].label
            XCTAssertEqual(said.components(separatedBy: "hidden character \(code)").count, 3, "in the name and in the path: \(said)")
        }
        XCTAssertTrue(app.buttons["folder-f-3"].label.contains("~/Projects/תמונות/ישן"))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "folders"
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testStartsInTheChosenFolderWithTheChosenModel() {
        FakeRemote.control("/models?n=60")
        let app = XCUIApplication.paired()
        openNew(app)
        // The folders as the computer lists them, and its current model chosen.
        let folders = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'folder-'")).allElementsBoundByIndex
        XCTAssertEqual(folders.map(\.identifier), ["folder-f-1", "folder-f-2", "folder-f-3"])
        XCTAssertTrue(folders[0].label.contains("~/Projects/weather-cli"))
        XCTAssertTrue(app.buttons["model-m-1"].isSelected)
        app.buttons["folder-f-2"].tap()
        XCTAssertTrue(app.buttons["folder-f-2"].isSelected)
        XCTAssertFalse(app.buttons["folder-f-1"].isSelected)

        // Search among all sixty.
        let all = app.buttons["allModels"]
        for _ in 0..<5 where !(all.exists && all.isHittable) { app.scrollViews.firstMatch.swipeUp() }
        XCTAssertTrue(all.label.contains("60"))
        all.tap()
        let search = app.searchFields.matching(NSPredicate(format: "placeholderValue == 'Search models'")).firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("model-57")
        app.buttons["model-m-57"].tap()
        XCTAssertTrue(app.buttons["startSession"].waitForExistence(timeout: 5))

        type("Sort them by month", app)
        app.buttons["startSession"].tap()
        // It opens when ready, and the message goes out.
        XCTAssertTrue(text(containing: "You: Sort them by month", in: app).waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["startSession"].exists)
        let start = FakeRemote.requests("start")
        XCTAssertEqual(start.count, 1)
        XCTAssertEqual(start.first?["folder"] as? String, "f-2")
        XCTAssertEqual(start.first?["model"] as? String, "m-57")
        XCTAssertEqual(FakeRemote.requests("send").compactMap { $0["text"] as? String }, ["Sort them by month"])
    }

    func testADoubleTapStartsOneSession() {
        let app = XCUIApplication.paired()
        FakeRemote.control("/slow?t=start&ms=2500")
        openNew(app)
        app.buttons["startSession"].doubleTap()
        XCTAssertTrue(app.descendants(matching: .any)["startProgress"].waitForExistence(timeout: 5), "a slow start shows progress")
        XCTAssertTrue(app.scrollViews["transcript"].waitForExistence(timeout: 15))
        XCTAssertEqual(FakeRemote.requests("start").count, 1)
    }

    func testASlowStartCanBeLeft() {
        let app = XCUIApplication.paired()
        FakeRemote.control("/slow?t=start&ms=5000")
        let before = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-'")).count
        openNew(app)
        type("Later", app)
        app.buttons["startSession"].tap()
        let leave = app.buttons["leaveStart"]
        XCTAssertTrue(leave.waitForExistence(timeout: 5))
        leave.tap()
        XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
        // It comes to the list by itself, and opens nothing over what the person does now.
        let more = NSPredicate { _, _ in
            MainActor.assumeIsolated { app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-'")).count > before }
        }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: more, object: nil)], timeout: 15), .completed)
        XCTAssertFalse(app.scrollViews["transcript"].exists)
        XCTAssertEqual(FakeRemote.requests("send").count, 0, "the message waits in its box")
    }

    func testTheComputersSentenceForEachProblem() {
        let app = XCUIApplication.paired()
        openNew(app)
        for (code, said) in [("too-many", "A session is already starting."), ("not-found", "That folder is gone."), ("failed", "Pi could not start.")] {
            FakeRemote.control("/fail?t=start&code=\(code)&message=\(said.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!)")
            app.buttons["startSession"].tap()
            let problem = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'startProblem' AND label == %@", said)).firstMatch
            XCTAssertTrue(problem.waitForExistence(timeout: 8), code)
        }
        app.buttons["startSession"].tap()
        XCTAssertTrue(app.scrollViews["transcript"].waitForExistence(timeout: 15), "and then it starts")
    }

    // MARK: 7. The model, from the conversation

    func testChangesTheModelFromTheConversation() {
        let app = XCUIApplication.paired()
        app.openSession("s-3")
        let change = app.buttons["changeModel"]
        XCTAssertTrue(change.waitForExistence(timeout: 10))
        XCTAssertTrue(change.label.contains("qwen3:8b"), change.label)
        change.tap()
        XCTAssertTrue(app.buttons["model-m-1"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["model-m-1"].isSelected)
        // The computer says no: its sentence, and the model stays.
        FakeRemote.control("/fail?t=setModel&message=That%20model%20did%20not%20load.")
        app.buttons["model-m-2"].tap()
        let problem = app.descendants(matching: .any)["modelProblem"].firstMatch
        XCTAssertTrue(problem.waitForExistence(timeout: 5))
        XCTAssertEqual(problem.label, "That model did not load.")
        XCTAssertTrue(app.buttons["model-m-1"].isSelected)
        // Then yes.
        app.buttons["model-m-2"].tap()
        XCTAssertTrue(waitGone(app.buttons["model-m-2"], 5))
        let changed = app.buttons.matching(NSPredicate(format: "identifier == 'changeModel' AND label CONTAINS 'Glimmer 1.5'")).firstMatch
        XCTAssertTrue(changed.waitForExistence(timeout: 5))
    }

    // MARK: 8. For everyone, and without a computer

    func testAccessibilityAuditOfNewSessionAndModels() throws {
        let app = XCUIApplication.paired()
        openNew(app) // few enough choices that no row is cut by the edge
        try auditAccessibility(app, "new session")
        app.buttons["newSessionClose"].tap()
        app.openSession("s-3")
        XCTAssertTrue(app.buttons["changeModel"].waitForExistence(timeout: 10))
        app.buttons["changeModel"].tap()
        XCTAssertTrue(app.buttons["model-m-1"].waitForExistence(timeout: 5))
        try auditAccessibility(app, "models")
    }

    func testTheDemoStartsASessionAndChangesItsModel() {
        let app = XCUIApplication.fresh(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.launch()
        for _ in 0..<5 where !app.buttons["tryDemo"].isHittable { app.swipeUp() }
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 10))
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["startSession"].waitForExistence(timeout: 10))
        let enabled = NSPredicate(format: "isEnabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: enabled, object: app.buttons["startSession"])], timeout: 10), .completed)
        app.buttons["startSession"].tap()
        let change = app.buttons["changeModel"]
        XCTAssertTrue(change.waitForExistence(timeout: 15))
        let old = change.label
        change.tap()
        let other = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'model-' AND isSelected == false")).firstMatch
        XCTAssertTrue(other.waitForExistence(timeout: 5))
        other.tap()
        XCTAssertTrue(waitGone(other, 5))
        XCTAssertNotEqual(app.buttons["changeModel"].label, old)
        XCTAssertTrue(FakeRemote.requests().isEmpty, "nothing left the phone")
    }
}
