import XCTest

/// The app against OPM Desktop's own server instead of the fake one. Skipped unless `TEST_RUNNER_REMOTE_CODE_FILE` names
/// the file it writes its pairing code to; ios/README.md says how to start it and what session it needs.
@MainActor
final class RealHostTests: RemoteTestCase {
    func testPairListOpenStreamSendSteerStopAndApprove() throws {
        guard let path = ProcessInfo.processInfo.environment["REMOTE_CODE_FILE"] else {
            throw XCTSkip("Set TEST_RUNNER_REMOTE_CODE_FILE to run against OPM Desktop")
        }
        continueAfterFailure = false
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair(code: try freshCode(path))
        app.waitForSessions()
        XCTAssertTrue(text(containing: "Connected to", in: app).waitForExistence(timeout: 5))

        // A saved session opens at its end.
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-' AND label CONTAINS 'Real question'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the seeded session")
        row.tap()
        XCTAssertTrue(app.scrollViews["transcript"].waitForExistence(timeout: 20))
        let last = text(containing: "Real question 120", in: app)
        _ = last.waitForExistence(timeout: 10)
        XCTAssertFalse(app.buttons["jumpToLatest"].exists, "at its end")
        // Another of these tests may have left an answer under it that fills the page.
        for _ in 0..<8 where !last.exists { app.transcript.swipeDown() }
        XCTAssertTrue(last.exists)

        // Older history.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.01)).tap()
        let first = app.descendants(matching: .any).matching(NSPredicate(format: "label ENDSWITH 'Real question 1'")).firstMatch
        for _ in 0..<6 where !first.waitForExistence(timeout: 1.5) {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.01)).tap()
        }
        XCTAssertTrue(first.exists, "the first message, from history")
        app.buttons["jumpToLatest"].tap()

        // A message and its answer, with a tool.
        say("hello there", app)
        XCTAssertTrue(text(containing: "README and a src directory", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(text(containing: "Ready", in: app).waitForExistence(timeout: 10))

        // A long answer: steer it, then stop it.
        say("slow: count", app)
        XCTAssertTrue(app.buttons["stop"].waitForExistence(timeout: 10))
        XCTAssertTrue(text(containing: "word20", in: app).waitForExistence(timeout: 15))
        say("and be brief", app)
        XCTAssertTrue(app.descendants(matching: .any)["queue"].waitForExistence(timeout: 5)
            || text(containing: "Steering", in: app).waitForExistence(timeout: 5), "the queued steering message")
        app.buttons["stop"].tap()
        XCTAssertTrue(waitGone(app.buttons["stop"], 15), "stopped")
        // What was still queued is back in the box, in sight. It isn't sent; here it is wiped.
        XCTAssertEqual(app.messageField.value as? String, "and be brief")
        app.messageField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12))

        // Pi asks, in the words of the permission extension; the phone answers, and Pi goes on with that answer.
        say("select: x", app)
        XCTAssertTrue(app.askCard.waitForExistence(timeout: 15))
        app.scrollCard(to: "allowOnce").tap()
        XCTAssertTrue(waitGone(app.askCard, 10))
        XCTAssertTrue(text(containing: "Allow once", in: app).waitForExistence(timeout: 10), "what Pi got")
        XCTAssertTrue(text(containing: "Ready", in: app).waitForExistence(timeout: 10))

        // A new session in that folder, with a first message.
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["newSession"].tap()
        let folder = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'folder-'")).firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 15), "the computer's folders")
        XCTAssertTrue(folder.isSelected)
        let first1 = app.descendants(matching: .any)["firstMessage"].firstMatch
        first1.tap()
        first1.typeText("hello from a new session")
        app.buttons["startSession"].tap()
        XCTAssertTrue(text(containing: "You: hello from a new session", in: app).waitForExistence(timeout: 60), "it opened, and the message went out")
        XCTAssertTrue(text(containing: "README and a src directory", in: app).waitForExistence(timeout: 20))
    }

    /// The link drops when the computer has the stop and before its answer: what waited is in the box again, not sent.
    /// Needs lost-stop.mjs between the two, on the port in `TEST_RUNNER_LOST_STOP_PORT`.
    func testAStopWhoseAnswerIsLostGivesBackWhatWaited() throws {
        let env = ProcessInfo.processInfo.environment
        guard let path = env["REMOTE_CODE_FILE"], let port = env["LOST_STOP_PORT"] else {
            throw XCTSkip("Set TEST_RUNNER_REMOTE_CODE_FILE and TEST_RUNNER_LOST_STOP_PORT to run against OPM Desktop")
        }
        continueAfterFailure = false
        let app = XCUIApplication.fresh()
        app.launch()
        let code = try freshCode(path).replacing(/"port":\s*\d+/, with: "\"port\":\(port)")
        app.pair(code: code)
        app.waitForSessions()
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-' AND label CONTAINS 'Real question'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the seeded session")
        row.tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 20))
        say("slow: count", app)
        XCTAssertTrue(app.buttons["stop"].waitForExistence(timeout: 10))
        XCTAssertTrue(text(containing: "word20", in: app).waitForExistence(timeout: 15))
        say("first of two", app)
        XCTAssertTrue(text(containing: "first of two", in: app).waitForExistence(timeout: 5))
        say("second of two", app)
        XCTAssertTrue(text(containing: "second of two", in: app).waitForExistence(timeout: 5))
        app.buttons["stop"].tap()
        let back = NSPredicate(format: "value == %@", "first of two\n\nsecond of two")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: back, object: app.messageField)], timeout: 20), .completed,
                       "\(app.messageField.value ?? "")")
        XCTAssertTrue(waitGone(app.buttons["stop"], 10), "it did stop")
        Thread.sleep(forTimeInterval: 5)
        XCTAssertEqual(app.messageField.value as? String, "first of two\n\nsecond of two", "once")
        XCTAssertFalse(text(containing: "You: first of two", in: app).exists, "and not sent")
    }

    /// What an edit changed, in a file with Windows' line ends; a photo sent and shown; and one far over the limit, which
    /// goes in the size the computer takes. Needs a README.md that holds "Hello" in the seeded session's folder.
    func testWhatAnEditChangedAndPhotos() throws {
        guard let path = ProcessInfo.processInfo.environment["REMOTE_CODE_FILE"] else {
            throw XCTSkip("Set TEST_RUNNER_REMOTE_CODE_FILE to run against OPM Desktop")
        }
        continueAfterFailure = false
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_CAMERA"] = "large"
        app.launch()
        app.pair(code: try freshCode(path))
        app.waitForSessions()
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-' AND label CONTAINS 'Real question'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the seeded session")
        row.tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 20))
        say("edit: x", app)
        XCTAssertTrue(text(containing: "Both files are updated", in: app).waitForExistence(timeout: 20))
        let edit = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'edit-' AND label CONTAINS 'README.md'")).firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        edit.tap()
        XCTAssertTrue(app.buttons["file-0"].waitForExistence(timeout: 10))
        for label in ["Line 3, removed, Hello", "Line 3, added, Hello, world", "Line 5, More text."] {
            XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch.waitForExistence(timeout: 3), label)
        }
        XCTAssertTrue(app.buttons["file-1"].label.contains("notes.txt"))
        app.navigationBars.buttons.firstMatch.tap()

        for (i, use) in ["Use Photo", "Use large photo"].enumerated() {
            app.buttons["addPhoto"].tap()
            app.buttons["Take a photo"].firstMatch.tap()
            app.buttons[use].tap()
            XCTAssertTrue(app.buttons["boxPhoto-0"].waitForExistence(timeout: 10))
            let ready = NSPredicate(format: "enabled == true")
            XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: ready, object: app.buttons["boxPhoto-0"])], timeout: 60), .completed)
            say("photo number \(i + 1)", app)
            XCTAssertTrue(app.buttons["boxPhoto-0"].waitForNonExistence(timeout: 30), "it went")
            let got = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'I received 1 image (image/jpeg'"))
            XCTAssertTrue(got.element(boundBy: i).waitForExistence(timeout: 20), "what Pi got")
            print("PI GOT \(got.element(boundBy: i).label)")
            XCTAssertTrue(text(containing: "Ready", in: app).waitForExistence(timeout: 10))
        }
        let photo = app.buttons.matching(identifier: "photo").allElementsBoundByIndex.last!
        XCTAssertTrue(photo.waitForExistence(timeout: 10), "loaded from the computer")
        photo.tap()
        XCTAssertTrue(app.descendants(matching: .any)["fullPhoto"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["closePhoto"].tap()
    }

    /// Photos without a word that wait: a stop hands back their empty texts, and the phone puts the photos in the box.
    /// Named to run last: its long answer pushes the seeded messages out of sight.
    func testWithoutWordsPhotosComeBackAfterAStop() throws {
        guard let path = ProcessInfo.processInfo.environment["REMOTE_CODE_FILE"] else {
            throw XCTSkip("Set TEST_RUNNER_REMOTE_CODE_FILE to run against OPM Desktop")
        }
        continueAfterFailure = false
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_CAMERA"] = "works"
        app.launch()
        app.pair(code: try freshCode(path))
        app.waitForSessions()
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-' AND label CONTAINS 'Real question'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the seeded session")
        row.tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 20))
        // The saved session names a model without eyes, until Pi runs with its own.
        say("hello there", app)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Fake Model'")).firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(text(containing: "Ready", in: app).waitForExistence(timeout: 20))
        say("slow: count", app)
        XCTAssertTrue(app.buttons["stop"].waitForExistence(timeout: 10))
        for mode in ["Steer", "Queue"] {
            app.buttons["addPhoto"].tap()
            app.buttons["Take a photo"].firstMatch.tap()
            app.buttons["Use Photo"].tap()
            let photo = app.buttons["boxPhoto-0"]
            XCTAssertTrue(photo.waitForExistence(timeout: 10))
            XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: photo)], timeout: 10), .completed)
            if mode == "Queue" {
                app.buttons.matching(NSPredicate(format: "label CONTAINS 'When to send' OR label == 'Steer'")).firstMatch.tap()
                app.buttons["Queue"].firstMatch.tap()
            }
            app.buttons["send"].tap()
            XCTAssertTrue(photo.waitForNonExistence(timeout: 10), "it waits on the computer")
        }
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(app.buttons["stop"].exists, "still at work")
        app.buttons["stop"].tap()
        XCTAssertTrue(app.buttons["boxPhoto-1"].waitForExistence(timeout: 15), "both are back")
        XCTAssertFalse(app.buttons["boxPhoto-2"].exists)
        XCTAssertTrue(waitGone(app.buttons["stop"], 10), "it did stop")
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(app.buttons["boxPhoto-1"].exists, "and stay")
        XCTAssertFalse(text(containing: "I received", in: app).exists, "and Pi never got them")
    }

    /// Renames, archives, brings back and deletes a saved session of its own, and looks at a subagent.
    func testManageASessionAndSeeASubagent() throws {
        guard let path = ProcessInfo.processInfo.environment["REMOTE_CODE_FILE"] else {
            throw XCTSkip("Set TEST_RUNNER_REMOTE_CODE_FILE to run against OPM Desktop")
        }
        continueAfterFailure = false
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair(code: try freshCode(path))
        app.waitForSessions()
        func row(_ title: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-' AND label CONTAINS %@", title)).firstMatch
        }
        XCTAssertTrue(row("Spare question").waitForExistence(timeout: 10), "the second seeded session")
        let id = String(row("Spare question").identifier.dropFirst("session-".count))

        // Renamed on the computer: its next list has the name.
        XCTAssertEqual(app.menu(id), ["Rename", "Archive", "Delete…"])
        app.buttons["menu-rename"].firstMatch.tap()
        XCTAssertTrue(app.alerts["Rename session"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.8)
        app.alerts.textFields.firstMatch.typeText("Spare renamed")
        app.alerts.buttons["Save"].tap()
        XCTAssertTrue(row("Spare renamed").waitForExistence(timeout: 10))

        // Archived and back.
        app.swipeRowFully(id)
        XCTAssertTrue(app.buttons["undo"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["archived"].waitForExistence(timeout: 5))
        app.openArchived()
        XCTAssertTrue(row("Spare renamed").waitForExistence(timeout: 5))
        app.swipeRowFully(id)
        XCTAssertTrue(app.staticTexts["No archived sessions."].waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(row("Spare renamed").waitForExistence(timeout: 5))

        // A subagent, while it works and after, and its page.
        row("Spare renamed").tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 20))
        say("busy: x", app)
        let agent = app.buttons["subagent-0"]
        XCTAssertTrue(agent.waitForExistence(timeout: 30))
        XCTAssertTrue(agent.label.contains("Find the entry point"), agent.label)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'subagent-0' AND label BEGINSWITH 'Scout, done'")).firstMatch.waitForExistence(timeout: 60), agent.label)
        agent.tap()
        let task = app.descendants(matching: .any)["subagentTask"].firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 10))
        XCTAssertTrue(task.label.contains("Find the entry point"))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(text(containing: "Ready", in: app).waitForExistence(timeout: 20))
        app.navigationBars.buttons.firstMatch.tap()

        // Deleted, after asking.
        XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
        app.swipeRow(id)
        app.buttons["Delete"].firstMatch.tap()
        let alert = app.alerts["Delete “Spare renamed”?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        alert.buttons["Delete"].tap()
        XCTAssertTrue(waitGone(row("Spare renamed"), 15))
    }

    /// A code pairs one phone. The next one comes within a minute.
    /// Kept on the simulator: after a failure the next test can run in a new process.
    private static var used: String? {
        get { UserDefaults.standard.string(forKey: "used-code") }
        set { UserDefaults.standard.set(newValue, forKey: "used-code") }
    }

    private func freshCode(_ path: String) throws -> String {
        for _ in 0..<90 {
            let code = try String(contentsOfFile: path, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
            if !code.isEmpty, code != Self.used { Self.used = code; return code }
            Thread.sleep(forTimeInterval: 1)
        }
        XCTFail("no new pairing code")
        return ""
    }

    private func say(_ text: String, _ app: XCUIApplication) {
        let field = app.textFields["messageField"].firstMatch.exists ? app.textFields["messageField"] : app.textViews["messageField"]
        field.tap()
        field.typeText(text)
        XCTAssertEqual(field.value as? String, text, "nothing else goes with it")
        app.buttons["send"].tap()
    }
}
