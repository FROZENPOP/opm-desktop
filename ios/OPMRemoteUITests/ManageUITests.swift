import XCTest

/// Sections A to D of the second design: swiping out and back in, and what a row, its menu and the title offer. Against
/// test/fake-remote's scenes.
@MainActor
final class ManageUITests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        FakeRemote.control("/reset")
    }

    override func tearDown() async throws { FakeRemote.control("/up") }

    private func managed(extra: [String] = [], offlineAfter: Double = 30) -> XCUIApplication {
        FakeRemote.control("/scene?v=managed")
        return .paired(offlineAfter: offlineAfter, extra: extra)
    }

    private func changes() -> [String] {
        FakeRemote.requests().compactMap { $0["t"] as? String }.filter { ["archive", "unarchive", "delete", "rename", "stop", "answer"].contains($0) }
    }

    private func list(_ app: XCUIApplication) -> Bool { app.buttons["newSession"].waitForExistence(timeout: 5) }

    // MARK: A. Swiping out

    func testSwipingOutWorksWhereverItStarts() {
        let app = managed()
        app.openSession("s-3")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "wide", "kind": "text", "markdown":
            "Some plain text to start from, over the whole width of the page.\n\n```\n" + String(repeating: "a very long line of code ", count: 12) + "\n```"]]])
        let code = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Code'")).firstMatch
        XCTAssertTrue(code.waitForExistence(timeout: 10))
        let left = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
        func edge(_ y: CGFloat) { left.withOffset(CGVector(dx: 1, dy: y)).press(forDuration: 0.05, thenDragTo: left.withOffset(CGVector(dx: 330, dy: y))) }

        // In the code, scrolled along: to the right scrolls it back and stays on the page.
        let y = code.frame.midY
        let middle = left.withOffset(CGVector(dx: 300, dy: y))
        middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: -200, dy: 0)))
        let back = left.withOffset(CGVector(dx: 120, dy: y))
        back.press(forDuration: 0.05, thenDragTo: back.withOffset(CGVector(dx: 120, dy: 0)))
        XCTAssertTrue(app.transcript.exists && !app.buttons["newSession"].exists)

        // From the edge over that code, however it is scrolled.
        edge(y)
        XCTAssertTrue(list(app), "from the edge, over code")

        // From plain text, in the middle of the page.
        app.openSession("s-3")
        let plain = text(containing: "Some plain text", in: app)
        XCTAssertTrue(plain.waitForExistence(timeout: 10))
        for _ in 0..<4 where !plain.isHittable { app.transcript.swipeDown() }
        // Slowly, as a drag that stops dead halfway may stay: iOS decides that, on every page.
        let start = left.withOffset(CGVector(dx: 90, dy: plain.frame.midY))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 270, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.3)
        XCTAssertTrue(list(app), "from plain text")

        // And with a flick.
        app.openSession("s-3")
        XCTAssertTrue(plain.waitForExistence(timeout: 10))
        start.press(forDuration: 0, thenDragTo: start.withOffset(CGVector(dx: 270, dy: 0)))
        XCTAssertTrue(list(app), "a flick from plain text")

        // With the keyboard up, the draft is kept.
        app.openSession("s-3")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        app.messageField.tap()
        app.messageField.typeText("Half a thought")
        edge(300)
        XCTAssertTrue(list(app), "with the keyboard up")
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        app.openSession("s-3")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        XCTAssertEqual(app.messageField.value as? String, "Half a thought")
    }

    func testSwipingOutOverAnApprovalNeverAnswersIt() {
        let app = managed()
        app.openSession("s-2")
        app.waitForQuestion("npm")
        for id in ["allowOnce", "allowSession", "deny"] {
            let button = app.buttons[id].firstMatch
            guard button.exists, button.isHittable else { continue }
            let y = button.frame.midY
            let zero = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
            for x: CGFloat in [1, 60] {
                if !app.askCard.exists { app.openSession("s-2"); app.waitForQuestion("npm") }
                zero.withOffset(CGVector(dx: x, dy: y)).press(forDuration: 0.05, thenDragTo: zero.withOffset(CGVector(dx: x + 260, dy: y)))
                Thread.sleep(forTimeInterval: 0.8)
                XCTAssertEqual(FakeRemote.answers(), [], "\(id) from \(x)")
            }
        }
        if !app.askCard.exists { app.openSession("s-2") }
        XCTAssertTrue(app.askCard.waitForExistence(timeout: 5), "still asked")
    }

    // MARK: B. Swiping in

    func testPullingInFromTheEdgeGoesBackToTheLastSession() {
        let app = managed()
        // Nothing to go back to yet.
        app.pullIn(200, y: 400)
        Thread.sleep(forTimeInterval: 0.6)
        XCTAssertTrue(app.buttons["newSession"].exists)

        app.openSession("s-1")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(list(app))
        let row = app.buttons["session-s-3"].frame
        // Too short does nothing, and neither opens the row under it nor its actions.
        app.pullIn(40, y: row.midY)
        Thread.sleep(forTimeInterval: 0.6)
        XCTAssertTrue(app.buttons["newSession"].exists && !app.buttons["Archive"].exists)
        // From a little further in it is the row's own swipe.
        app.pullIn(200, from: 12, y: row.midY)
        XCTAssertTrue(app.buttons["Archive"].firstMatch.waitForExistence(timeout: 3))
        XCTAssertFalse(app.transcript.exists)
        // With a row open the edge is the row's.
        app.pullIn(120, y: app.buttons["session-s-6"].frame.midY)
        XCTAssertFalse(app.transcript.waitForExistence(timeout: 1.5))
        app.collectionViews.firstMatch.swipeDown() // closes it
        XCTAssertTrue(waitGone(app.buttons["Archive"].firstMatch, 3))

        app.pullIn(120, y: row.midY)
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["sessionMenu"].label.contains("Fix the wind chill formula"), app.buttons["sessionMenu"].label)
        XCTAssertEqual(changes(), [])

        // Archived meanwhile: nothing to go back to.
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(list(app))
        app.openSession("s-3")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(list(app))
        app.swipeRowFully("s-3")
        XCTAssertTrue(app.buttons["undo"].waitForExistence(timeout: 5))
        app.pullIn(200, y: row.midY)
        XCTAssertFalse(app.transcript.waitForExistence(timeout: 1.5))
        XCTAssertEqual(changes(), ["archive"])
    }

    func testPullingInIsOffWhileSearchingAndOnArchived() {
        let app = managed()
        app.openSession("s-3")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(list(app))
        app.textFields["searchSessions"].tap()
        app.pullIn(200, y: 330)
        XCTAssertFalse(app.transcript.waitForExistence(timeout: 1.5))
        XCTAssertFalse(app.buttons["newSession"].exists, "it makes room while searching")
        app.textFields["searchSessions"].typeText("photos\n")
        XCTAssertTrue(app.buttons["session-s-4"].exists && !app.buttons["session-s-3"].exists)
        app.buttons["Clear search"].tap()
        if app.keyboards.firstMatch.exists { app.collectionViews.firstMatch.swipeUp() }
        app.openArchived()
        XCTAssertTrue(app.buttons["session-a-1"].waitForExistence(timeout: 5))
        app.pullIn(200, y: 500)
        XCTAssertFalse(app.transcript.waitForExistence(timeout: 1.5))
        XCTAssertTrue(app.buttons["session-a-1"].exists)
    }

    // MARK: C. What a row offers

    func testEachRowOffersWhatItMayAndAFullSwipeOnlyWhatCanBeUndone() {
        let app = managed()
        func closed(_ id: String) { app.collectionViews.firstMatch.swipeDown(); Thread.sleep(forTimeInterval: 0.6) }
        XCTAssertEqual(app.offered("s-3"), ["Delete", "Archive"]); closed("s-3")
        XCTAssertEqual(app.offered("s-1"), ["Stop"]); closed("s-1")
        XCTAssertEqual(app.offered("s-2"), ["Stop"]); closed("s-2")
        XCTAssertEqual(app.menu("s-3"), ["Rename", "Archive", "Delete…"]); app.closeMenu()
        XCTAssertEqual(app.menu("s-1"), ["Stop", "Rename"]); app.closeMenu()
        // Across the whole row of one that works or waits: nothing.
        app.swipeRowFully("s-1"); closed("s-1")
        app.swipeRowFully("s-2"); closed("s-2")
        XCTAssertEqual(changes(), [])
        XCTAssertTrue(app.buttons["newSession"].exists, "and nothing was opened")

        // The other side has nothing.
        let row = app.buttons["session-s-3"]
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).press(forDuration: 0.05, thenDragTo: row.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertFalse(app.buttons["Archive"].exists || app.buttons["Delete"].exists)
        Thread.sleep(forTimeInterval: 0.8)
        XCTAssertTrue(app.buttons["newSession"].exists, "a finger going sideways opens nothing")

        app.openArchived()
        XCTAssertTrue(app.buttons["session-a-1"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.offered("a-1"), ["Delete", "Unarchive"])
        app.collectionViews.firstMatch.swipeDown()
        XCTAssertEqual(app.menu("a-1"), ["Rename", "Unarchive", "Delete…"]); app.closeMenu()
        app.swipeRowFully("a-1")
        XCTAssertTrue(waitGone(app.buttons["session-a-1"], 5))
        XCTAssertEqual(changes(), ["unarchive"])
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["session-a-1"].waitForExistence(timeout: 5))
    }

    /// An older computer lists no features; out of touch, nothing is offered at all.
    func testNothingIsOfferedThatTheComputerCantDo() {
        FakeRemote.control("/scene?v=managed")
        FakeRemote.control("/old")
        var app = XCUIApplication.paired()
        XCTAssertEqual(app.offered("s-3"), [])
        XCTAssertTrue(app.buttons["newSession"].exists, "and nothing opens")
        XCTAssertEqual(app.offered("s-1"), ["Stop"])
        app.terminate()

        FakeRemote.control("/reset")
        app = managed()
        FakeRemote.control("/down")
        XCTAssertTrue(text(containing: "Reconnecting to", in: app).waitForExistence(timeout: 10))
        XCTAssertEqual(app.offered("s-3"), [])
        app.buttons["session-s-3"].press(forDuration: 1)
        XCTAssertFalse(app.buttons["menu-rename"].waitForExistence(timeout: 1.5))
        XCTAssertEqual(changes(), [])
    }

    func testArchivingAndUndo() {
        let app = managed()
        let before = app.buttons["session-s-3"].frame
        app.swipeRowFully("s-3")
        XCTAssertTrue(app.staticTexts["Archived “Write the README”"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["session-s-3"].exists)
        XCTAssertEqual(app.buttons["archived"].value as? String, "5 sessions")
        XCTAssertGreaterThanOrEqual(app.buttons["undo"].frame.height, 44)
        app.buttons["undo"].tap()
        XCTAssertTrue(app.buttons["session-s-3"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(app.buttons["session-s-3"].frame.minY, before.minY, accuracy: 2, "in its place")
        XCTAssertEqual(changes(), ["archive", "unarchive"])
        XCTAssertFalse(app.buttons["undo"].exists)
        // A second one takes the first one's bar, which goes by itself.
        app.swipeRowFully("s-3")
        XCTAssertTrue(app.buttons["undo"].waitForExistence(timeout: 5))
        app.swipeRowFully("s-4")
        XCTAssertTrue(app.staticTexts["Archived “Group photos by month”"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.staticTexts["Archived “Write the README”"].exists)
        XCTAssertTrue(waitGone(app.buttons["undo"], 9))
    }

    func testDeleteAlwaysAsksAndCancelSendsNothing() {
        for (scene, id, title, text) in [("managed", "s-3", "Write the README", "It moves to the Trash on Studio Mac."),
                                         ("shop", "w-2", "Export orders to Excel", "It moves to the Recycle Bin on DESKTOP-7F3K2Q.")] {
            FakeRemote.control("/reset")
            FakeRemote.control("/scene?v=\(scene)")
            let app = XCUIApplication.paired()
            app.swipeRow(id)
            app.buttons["Delete"].firstMatch.tap()
            let alert = app.alerts["Delete “\(title)”?"]
            XCTAssertTrue(alert.waitForExistence(timeout: 5))
            XCTAssertTrue(alert.staticTexts[text].exists, alert.debugDescription)
            alert.buttons["Cancel"].tap()
            XCTAssertTrue(waitGone(alert, 3) && app.buttons["session-\(id)"].exists)
            XCTAssertEqual(changes(), [])

            // From the menu too. The row stays until it is done.
            FakeRemote.control("/slow?t=delete&ms=2500")
            _ = app.menu(id)
            app.buttons["menu-delete"].firstMatch.tap()
            XCTAssertTrue(alert.waitForExistence(timeout: 5))
            alert.buttons["Delete"].tap()
            Thread.sleep(forTimeInterval: 1)
            XCTAssertTrue(app.buttons["session-\(id)"].exists, "until the computer says so")
            XCTAssertTrue(waitGone(app.buttons["session-\(id)"], 6))
            XCTAssertEqual(changes(), ["delete"])
            XCTAssertFalse(app.staticTexts["closedSession"].exists)
            app.terminate()
        }
    }

    func testTheDeleteQuestionHidesNothingInTheTitle() {
        FakeRemote.control("/title?session=s-3", body: ["title": "safe\u{202E}gnihton"])
        let app = XCUIApplication.paired()
        app.swipeRow("s-3")
        app.buttons["Delete"].firstMatch.tap()
        let alert = app.alerts["Delete “safe⟨U+202E⟩gnihton”?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5), app.alerts.firstMatch.label)
        alert.buttons["Cancel"].tap()
        XCTAssertEqual(changes(), [])
    }

    func testRenaming() {
        let app = managed()
        func ask() -> XCUIElement {
            _ = app.menu("s-4")
            app.buttons["menu-rename"].firstMatch.tap()
            let alert = app.alerts["Rename session"]
            XCTAssertTrue(alert.waitForExistence(timeout: 5))
            Thread.sleep(forTimeInterval: 0.8)
            return alert
        }
        var alert = ask()
        let field = alert.textFields.firstMatch
        XCTAssertEqual(field.value as? String, "Group photos by month")
        XCTAssertTrue(alert.buttons["Save"].isEnabled)
        // All of it is selected, so typing replaces it.
        field.typeText("   ")
        XCTAssertFalse(alert.buttons["Save"].isEnabled, "only spaces")
        field.typeText("Sort photos")
        alert.buttons["Save"].tap()
        let renamed = app.buttons.matching(NSPredicate(format: "identifier == 'session-s-4' AND label CONTAINS 'Sort photos'")).firstMatch
        XCTAssertTrue(renamed.waitForExistence(timeout: 5))

        // Return saves, and the end of a very long name is cut.
        alert = ask()
        alert.textFields.firstMatch.typeText(String(repeating: "long name ", count: 21) + "\n")
        XCTAssertTrue(waitGone(alert, 3))
        Thread.sleep(forTimeInterval: 0.8)
        let names = FakeRemote.requests("rename").compactMap { $0["name"] as? String }
        XCTAssertEqual(names.first, "Sort photos")
        XCTAssertEqual(names.count, 2)
        XCTAssertLessThanOrEqual(names.last?.count ?? 999, 200)

        alert = ask()
        alert.buttons["Cancel"].tap()
        XCTAssertEqual(changes(), ["rename", "rename"])
    }

    func testStoppingFromTheListPutsWhatWasQueuedInTheBox() {
        FakeRemote.control("/scene?v=subagents")
        let app = XCUIApplication.paired()
        app.openSession("g-chain")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        FakeRemote.control("/hold?session=g-chain")
        for text in ["Use metres", "Then the docs"] {
            app.messageField.tap()
            app.messageField.typeText(text)
            app.buttons["send"].tap()
            XCTAssertTrue(OPMRemoteUITests.text(containing: text, in: app).waitForExistence(timeout: 5))
            Thread.sleep(forTimeInterval: 0.4)
        }
        app.messageField.typeText("and a draft")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(list(app))
        app.swipeRow("g-chain")
        app.buttons["Stop"].firstMatch.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'session-g-chain' AND label CONTAINS 'Stopped'")).firstMatch.waitForExistence(timeout: 5))
        app.openSession("g-chain")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        XCTAssertEqual(app.messageField.value as? String, "Use metres\n\nThen the docs\n\nand a draft")
    }

    /// Send comes where Stop was, and the queued message comes back into the box: tapping Stop twice sends nothing.
    func testTappingStopTwiceSendsNothing() {
        FakeRemote.control("/scene?v=subagents")
        let app = XCUIApplication.paired()
        app.openSession("g-chain")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        FakeRemote.control("/hold?session=g-chain")
        app.messageField.tap()
        app.messageField.typeText("Use metres")
        app.buttons["send"].tap()
        XCTAssertTrue(OPMRemoteUITests.text(containing: "Use metres", in: app).waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.5)
        app.buttons["stop"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).doubleTap()
        XCTAssertTrue(waitGone(app.buttons["stop"], 5))
        XCTAssertEqual(app.messageField.value as? String, "Use metres", "in sight, in the box")
        XCTAssertEqual(FakeRemote.requests("send").count, 1)
        XCTAssertEqual(FakeRemote.requests("stop").count, 1)
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertTrue(app.buttons["send"].isEnabled)
    }

    /// Stop, and the phone goes to its Home Screen before the answer: what waited is in the box when the app is back.
    func testAStopCutOffByTheHomeScreenLosesNothing() {
        FakeRemote.control("/scene?v=subagents")
        let app = XCUIApplication.paired()
        app.openSession("g-chain")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        FakeRemote.control("/hold?session=g-chain")
        for text in ["Use metres", "Then the docs"] {
            app.messageField.tap()
            app.messageField.typeText(text)
            app.buttons["send"].tap()
            XCTAssertTrue(OPMRemoteUITests.text(containing: text, in: app).waitForExistence(timeout: 5))
            Thread.sleep(forTimeInterval: 0.4)
        }
        FakeRemote.control("/slow?t=stop&ms=4000")
        app.buttons["stop"].tap()
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 5)
        app.activate()
        let back = NSPredicate(format: "value == %@", "Use metres\n\nThen the docs")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: back, object: app.messageField)], timeout: 15), .completed,
                       "\(app.messageField.value ?? "")")
        XCTAssertTrue(OPMRemoteUITests.text(containing: "didn’t confirm the stop", in: app).exists)
        XCTAssertEqual(FakeRemote.requests("send").count, 2)
        // Sending them is up to the person, and works.
        Thread.sleep(forTimeInterval: 1.5)
        app.buttons["send"].tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(FakeRemote.requests("send").last?["text"] as? String, "Use metres\n\nThen the docs")
    }

    // MARK: D. Archived

    /// Deleted on the computer while a finger is swiping its page away: one page goes, whichever of the two took it.
    func testDeletedInTheMiddleOfASwipeOutLandsOnArchived() {
        let app = managed()
        app.collectionViews.firstMatch.swipeUp()
        app.openArchived()
        for (id, across) in [("a-1", 260.0), ("a-2", 60.0)] {
            app.buttons["session-\(id)"].tap()
            XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
            // The phone hears of it as it comes back from a dropped link.
            FakeRemote.control("/remove?session=\(id)")
            FakeRemote.control("/drop?ms=1000")
            let edge = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 1, dy: 400))
            edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: across, dy: 0)), withVelocity: 300, thenHoldForDuration: 5)
            XCTAssertTrue(app.buttons["session-\(id)"].waitForNonExistence(timeout: 5), "gone from the list")
            Thread.sleep(forTimeInterval: 1)
            XCTAssertTrue(app.buttons["session-a-3"].isHittable, "on Archived, \(across) points across")
            XCTAssertFalse(app.buttons["newSession"].exists)
            XCTAssertFalse(app.messageField.exists)
        }
    }

    func testArchivedSessions() {
        let app = managed()
        app.textFields["searchSessions"].tap()
        app.textFields["searchSessions"].typeText("city")
        XCTAssertTrue(app.staticTexts["Archived"].waitForExistence(timeout: 3), "the last group")
        XCTAssertTrue(app.buttons["session-a-1"].exists)
        app.buttons["Clear search"].tap()
        app.collectionViews.firstMatch.swipeUp()
        app.openArchived()
        XCTAssertTrue(app.buttons["session-a-1"].waitForExistence(timeout: 5))
        let y = ["a-1", "a-2", "a-3", "a-4"].map { app.buttons["session-\($0)"].frame.minY }
        XCTAssertEqual(y, y.sorted(), "newest first")
        XCTAssertTrue(app.buttons["session-a-1"].label.contains("weather-cli"))
        XCTAssertTrue(app.staticTexts["archivedFooter"].exists)

        // Reading leaves it there; a message brings it back.
        app.buttons["session-a-1"].tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        app.buttons["sessionMenu"].tap()
        XCTAssertEqual(app.menuWords(), ["Rename", "Unarchive", "Delete…"])
        app.closeMenu()
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["session-a-1"].waitForExistence(timeout: 5))
        app.buttons["session-a-1"].tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        app.messageField.tap()
        app.messageField.typeText("Go on")
        app.buttons["send"].tap()
        XCTAssertTrue(text(containing: "You said", in: app).waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["session-a-2"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["session-a-1"].exists)

        for id in ["a-2", "a-3", "a-4"] {
            app.swipeRowFully(id)
            XCTAssertTrue(waitGone(app.buttons["session-\(id)"], 5))
        }
        XCTAssertTrue(app.staticTexts["No archived sessions."].waitForExistence(timeout: 3))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(list(app))
        XCTAssertFalse(app.buttons["archived"].exists, "not there when there are none")
    }

    // MARK: F5. The title

    func testTheTitleOffersTheSame() {
        let app = managed()
        app.openSession("s-2")
        app.waitForQuestion("npm")
        app.buttons["sessionMenu"].tap()
        XCTAssertEqual(app.menuWords(), ["Stop", "Rename"])
        app.buttons["menu-stop"].firstMatch.tap()
        XCTAssertTrue(waitGone(app.askCard, 5), "the question went with the run")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 5))
        XCTAssertEqual(FakeRemote.answers(), [])

        app.buttons["sessionMenu"].tap()
        XCTAssertEqual(app.menuWords(), ["Rename", "Archive", "Delete…"])
        app.buttons["menu-rename"].firstMatch.tap()
        XCTAssertTrue(app.alerts["Rename session"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.8)
        app.alerts.textFields.firstMatch.typeText("Forecast")
        app.alerts.buttons["Save"].tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'sessionMenu' AND label CONTAINS 'Forecast'")).firstMatch.waitForExistence(timeout: 5))

        app.buttons["sessionMenu"].tap()
        app.buttons["menu-archive"].firstMatch.tap()
        XCTAssertTrue(app.buttons["undo"].waitForExistence(timeout: 5))
        XCTAssertTrue(list(app) && !app.buttons["session-s-2"].exists)

        app.openSession("s-3")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        app.buttons["sessionMenu"].tap()
        app.buttons["menu-delete"].firstMatch.tap()
        XCTAssertTrue(app.alerts.staticTexts["It moves to the Trash on Studio Mac."].waitForExistence(timeout: 5))
        app.alerts.buttons["Delete"].tap()
        XCTAssertTrue(list(app))
        XCTAssertTrue(waitGone(app.buttons["session-s-3"], 5))
        XCTAssertFalse(app.staticTexts["closedSession"].exists, "nobody needs telling")
        XCTAssertEqual(changes(), ["stop", "rename", "archive", "delete"])
    }

    /// The open menu isn't drawn again with everything a run changes: a tap would get lost.
    func testTheTitlesMenuTakesTapsWhileTheSessionWorks() {
        FakeRemote.control("/scene?v=subagents")
        let app = XCUIApplication.paired()
        app.openSession("g-four")
        XCTAssertTrue(app.buttons["stop"].waitForExistence(timeout: 10))
        FakeRemote.control("/pulse?session=g-four&ms=100")
        func choose(_ id: String) {
            app.buttons["sessionMenu"].tap()
            XCTAssertTrue(app.buttons[id].firstMatch.waitForExistence(timeout: 3), id)
            Thread.sleep(forTimeInterval: 0.6)
            app.buttons[id].firstMatch.tap()
        }
        for round in 1...4 {
            choose("menu-rename")
            XCTAssertTrue(app.alerts["Rename session"].waitForExistence(timeout: 3), "tap \(round)")
            app.alerts.buttons["Cancel"].tap()
            XCTAssertTrue(waitGone(app.alerts.firstMatch, 3))
        }
        choose("menu-stop")
        XCTAssertTrue(waitGone(app.buttons["stop"], 5))
        XCTAssertEqual(changes(), ["stop"])
    }

    // MARK: At the largest text, and for VoiceOver

    func testNothingIsCutAtTheLargestText() throws {
        let app = managed(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.reach(app.buttons["session-s-3"])
        app.swipeRow("s-3", by: app.frame.width * 0.5) // a longer one is a full swipe, which archives
        for word in ["Archive", "Delete"] {
            let b = app.buttons[word].firstMatch
            XCTAssertTrue(b.waitForExistence(timeout: 3) && b.isHittable, word)
            XCTAssertTrue(app.frame.insetBy(dx: -1, dy: 0).contains(b.frame), "\(word) \(b.frame)")
        }
        app.buttons["Archive"].firstMatch.tap()
        let undo = app.buttons["undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 5))
        XCTAssertTrue(undo.isHittable && app.frame.contains(undo.frame))
        XCTAssertLessThanOrEqual(undo.frame.maxY, app.buttons["newSession"].frame.minY)
        let last = app.buttons["archived"]
        for _ in 0..<24 where !(last.exists && last.isHittable) { app.flingDown() }
        app.reach(last)
        XCTAssertGreaterThan(last.frame.height, 60, "it grows")
    }

    func testTheNewPagesPassTheAudit() throws {
        let app = managed()
        try auditAccessibility(app, "sessions with archived ones")
        app.swipeRowFully("s-3")
        XCTAssertTrue(app.buttons["undo"].waitForExistence(timeout: 5))
        try auditAccessibility(app, "archived just now")
        app.openArchived()
        XCTAssertTrue(app.buttons["session-a-1"].waitForExistence(timeout: 5))
        try auditAccessibility(app, "archived")
    }

    /// The demo has all of it, with nothing outside the phone.
    func testTheDemoManagesSessions() {
        FakeRemote.control("/down")
        let app = XCUIApplication.fresh()
        app.launch()
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.buttons["session-demo-3"].waitForExistence(timeout: 10))
        app.swipeRowFully("demo-3")
        XCTAssertTrue(app.buttons["undo"].waitForExistence(timeout: 5))
        app.buttons["undo"].tap()
        XCTAssertTrue(app.buttons["session-demo-3"].waitForExistence(timeout: 5))
        app.swipeRow("demo-3")
        app.buttons["Delete"].firstMatch.tap()
        XCTAssertTrue(app.alerts.staticTexts["It moves to the trash on Demo computer."].waitForExistence(timeout: 5))
        app.alerts.buttons["Delete"].tap()
        XCTAssertTrue(waitGone(app.buttons["session-demo-3"], 5))
        app.openSession("demo-6")
        XCTAssertTrue(app.buttons["subagent-3"].waitForExistence(timeout: 10))
        app.buttons["subagent-0"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["subagentTask"].firstMatch.waitForExistence(timeout: 5))
    }
}
