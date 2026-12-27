import XCTest

/// Criteria 3, 4 and 9: losing and regaining the connection, the Offline screen, pairing's failures, against
/// test/fake-remote.
@MainActor
final class ConnectionUITests: RemoteTestCase {
    override func tearDown() {
        FakeRemote.control("/up")
    }

    private func field(_ app: XCUIApplication) -> XCUIElement {
        app.textFields["messageField"].firstMatch.exists ? app.textFields["messageField"] : app.textViews["messageField"]
    }

    func testLoseAndRegainTheConnectionMidStream() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-1")
        XCTAssertTrue(text(containing: "Wind chill is wrong", in: app).waitForExistence(timeout: 10))

        // The network goes for three seconds while the answer streams.
        FakeRemote.control("/down?ms=3000")
        let banner = app.descendants(matching: .any)["connectionBanner"]
        XCTAssertTrue(banner.waitForExistence(timeout: 5), "the loss shows")
        XCTAssertTrue(banner.label.contains("Reconnecting"))
        // It comes back by itself and catches up: the whole answer, once.
        XCTAssertTrue(text(containing: "all three pass", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(waitGone(banner, 10), "the banner goes once connected")
        let answer = text(containing: "The formula only holds", in: app)
        XCTAssertEqual(answer.label.components(separatedBy: "The formula only holds").count, 2, "no doubled text")

        // And sending works again.
        field(app).tap()
        field(app).typeText("Thanks, that works")
        app.buttons["send"].tap()
        XCTAssertTrue(text(containing: "You said", in: app).waitForExistence(timeout: 10))
    }

    /// F4: an open conversation stays when the computer is out of reach, and so does what was typed in it.
    func testAnOpenConversationStaysWhenOutOfReach() throws {
        let app = XCUIApplication.fresh(offlineAfter: 3)
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "Write the README", in: app).waitForExistence(timeout: 10))

        FakeRemote.control("/down")
        field(app).tap()
        field(app).typeText("Add an install section")
        // Offline after three seconds unreachable.
        let strip = app.descendants(matching: .any)["outStrip"].firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 20))
        XCTAssertTrue(strip.label.contains("Can’t reach Studio Mac"), strip.label)
        XCTAssertTrue(strip.label.contains("Last connected less than a minute ago"), strip.label)
        XCTAssertTrue(text(containing: "the tests pass", in: app).exists, "it can still be read")
        XCTAssertFalse(app.descendants(matching: .any)["offlineTitle"].exists)
        XCTAssertFalse(app.buttons["sessionMenu"].exists, "nothing is offered")
        XCTAssertFalse(app.buttons["send"].isEnabled)
        try auditAccessibility(app, "an open conversation out of reach")
        // A tap on Try again shows, even when it fails at once.
        let again = app.buttons["stripTryAgain"]
        again.tap()
        XCTAssertTrue(app.staticTexts["Trying…"].exists || again.label.contains("Trying"), again.label)
        XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 10))

        // Back on the list it is the Offline screen, and nothing behind it is there for VoiceOver.
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["offlineTitle"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Pair another computer"].exists)
        XCTAssertFalse(app.buttons["session-s-3"].exists || app.buttons["newSession"].exists, app.debugDescription)
        FakeRemote.control("/up")
        app.buttons["offlineTryAgain"].tap()
        XCTAssertTrue(waitGone(app.descendants(matching: .any)["offlineTitle"], 15), "back from Offline")
        app.openSession("s-3")
        XCTAssertTrue(field(app).waitForExistence(timeout: 10))
        // The message is still in the box, and sends now.
        XCTAssertEqual(field(app).value as? String, "Add an install section")
        app.buttons["send"].tap()
        XCTAssertTrue(text(containing: "You said", in: app).waitForExistence(timeout: 10))
    }

    func testBackgroundAndBackReconnects() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair()
        app.waitForSessions()
        let before = hellos()
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        XCTAssertTrue(text(containing: "Connected to Studio Mac", in: app).waitForExistence(timeout: 5))
        XCTAssertGreaterThan(hellos(), before, "said hello again after the background")
    }

    private func hellos() -> Int { FakeRemote.requests().filter { $0["t"] as? String == "hello" }.count }

    /// The conversation starts over under the same id, numbered anew and with other item ids: it shows its end.
    func testAConversationThatStartsOverReturnsAtItsEnd() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-big")
        XCTAssertTrue(app.scrollViews["transcript"].waitForExistence(timeout: 10))
        for scrolledUp in [false, true] {
            if scrolledUp {
                app.scrollViews["transcript"].swipeDown()
                XCTAssertTrue(app.buttons["jumpToLatest"].waitForExistence(timeout: 3))
            }
            let before = hellos()
            FakeRemote.control("/renumber?session=s-big")
            let back = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                MainActor.assumeIsolated { self.hellos() > before }
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [back], timeout: 10), .completed)
            sleep(2)
            XCTAssertFalse(app.buttons["jumpToLatest"].exists, "at the end again")
            let last = app.scrollViews["transcript"].staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'word'")).firstMatch
            XCTAssertTrue(last.exists && last.isHittable, "the streaming answer is in view")
        }
    }

    /// OPM Desktop restarts, so the session's id is gone: back to the list, which says so and keeps the message.
    func testAfterARestartTheListSaysTheSessionWasClosed() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair()
        app.waitForSessions()
        // From a list scrolled down: the card at its top has to come into view.
        app.collectionViews.firstMatch.swipeUp()
        app.buttons["session-s-3"].tap()
        XCTAssertTrue(text(containing: "the tests pass", in: app).waitForExistence(timeout: 10))
        field(app).tap()
        field(app).typeText("Add an install section")
        FakeRemote.control("/restart")
        let card = app.staticTexts["closedSession"]
        XCTAssertTrue(card.waitForExistence(timeout: 15))
        XCTAssertTrue(card.isHittable, "in view")
        XCTAssertEqual(card.label, "“Write the README” was closed on the computer.")
        XCTAssertEqual(app.staticTexts["unsentMessage"].label, "Add an install section")
        XCTAssertTrue(app.buttons["copyUnsent"].exists)
        app.buttons["dismissClosed"].tap()
        XCTAssertTrue(waitGone(card, 5))
        app.openSession("s-3-r1")
        XCTAssertTrue(text(containing: "the tests pass", in: app).waitForExistence(timeout: 10))
    }

    func testASessionThatWontOpenSaysWhyAndOpensOnTryAgain() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair()
        app.waitForSessions()
        FakeRemote.control("/fail?t=watch")
        app.openSession("s-3")
        XCTAssertTrue(app.staticTexts["Pi stopped responding. Try again in a moment."].waitForExistence(timeout: 10))
        app.buttons["problemTryAgain"].tap()
        XCTAssertTrue(text(containing: "the tests pass", in: app).waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["problemTryAgain"].exists)
    }

    /// `not-found` because the project folder was deleted: the session is still listed, so it isn't called closed.
    func testASessionWithoutItsFolderSaysSo() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair()
        app.waitForSessions()
        FakeRemote.control("/fail?t=watch&code=not-found&message=That%20folder%20is%20no%20longer%20on%20the%20computer.")
        app.openSession("s-3")
        XCTAssertTrue(app.staticTexts["That folder is no longer on the computer."].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["problemTryAgain"].exists)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["session-s-3"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["closedSession"].exists)
    }

    /// The answer to Send is lost with the connection, after the computer took the message.
    func testAMessageWithALostAnswerIsNotLeftInTheBox() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "the tests pass", in: app).waitForExistence(timeout: 10))
        FakeRemote.control("/lose?t=send&done=1")
        field(app).tap()
        field(app).typeText("Add an install section")
        app.buttons["send"].tap()
        XCTAssertTrue(text(containing: "You said", in: app).waitForExistence(timeout: 15))
        // Empty, the box shows a placeholder: which one depends on whether the answer is still running.
        XCTAssertTrue(["Message", "Steer this run…"].contains(field(app).value as? String ?? ""), "\(field(app).value ?? "")")
        XCTAssertEqual(FakeRemote.requests().filter { $0["t"] as? String == "send" }.count, 1)
    }

    func testPairingFromTheDemoStaysWithTheRealComputer() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.buttons["session-demo-1"].waitForExistence(timeout: 10))
        // Twice: pairing with the same computer again also ends on its list.
        for _ in 0..<2 {
            app.buttons["settings"].tap()
            app.buttons["pairAnother"].tap()
            XCTAssertTrue(app.buttons["pasteCode"].waitForExistence(timeout: 5))
            app.pair()
            XCTAssertTrue(app.buttons["session-s-3"].waitForExistence(timeout: 15))
            XCTAssertTrue(waitGone(app.buttons["scanCode"], 5), "the pairing sheet closes")
        }
        let before = hellos()
        FakeRemote.control("/drop")
        let back = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            MainActor.assumeIsolated { self.hellos() > before }
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [back], timeout: 10), .completed)
        XCTAssertTrue(app.buttons["session-s-3"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["session-demo-1"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["demoBanner"].exists)
    }

    /// Sending from further up goes to the end, where the message and its answer appear.
    func testSendingGoesToTheEnd() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-big")
        XCTAssertTrue(app.scrollViews["transcript"].waitForExistence(timeout: 10))
        app.scrollViews["transcript"].swipeDown()
        XCTAssertTrue(app.buttons["jumpToLatest"].waitForExistence(timeout: 3))
        field(app).tap()
        field(app).typeText("Shorter please")
        XCTAssertTrue(app.buttons["jumpToLatest"].exists, "typing alone doesn't move it")
        app.buttons["send"].tap()
        XCTAssertTrue(waitGone(app.buttons["jumpToLatest"], 5))
    }

    /// On the smallest phone the steps don't fit above the buttons.
    func testPasteACodeIsInSightFromTheStart() {
        let app = XCUIApplication.fresh()
        app.launch()
        let paste = app.buttons["pasteCode"]
        XCTAssertTrue(paste.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertTrue(paste.isHittable)
        XCTAssertGreaterThanOrEqual(paste.frame.height, 44)
        for id in ["scanCode", "tryDemo"] { XCTAssertFalse(paste.frame.insetBy(dx: 0, dy: 1).intersects(app.buttons[id].frame), id) }
        paste.tap()
        XCTAssertTrue(app.descendants(matching: .any)["codeField"].firstMatch.waitForExistence(timeout: 5))
    }

    // MARK: Pairing's failures, each with its own message and a way on

    private func failure(_ code: String) -> (XCUIApplication, String) {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair(code: code)
        let title = app.staticTexts["pairFailureTitle"]
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        return (app, title.label)
    }

    func testExpiredCode() {
        let (app, title) = failure(FakeRemote.code("expired-code"))
        XCTAssertEqual(title, "This code has expired")
        XCTAssertEqual(app.staticTexts["pairFailureMessage"].label, "Get a new one in OPM Desktop, Settings, Remote control.")
        // The way on, by the way it came: a new code works.
        app.buttons["pairTryAgain"].tap()
        let field = app.textFields["codeField"].firstMatch.exists ? app.textFields["codeField"] : app.textViews["codeField"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(FakeRemote.code)
        app.buttons["connectCode"].tap()
        app.waitForSessions()
    }

    func testDenied() {
        let (app, title) = failure(FakeRemote.code("denied-code"))
        XCTAssertEqual(title, "Not allowed on Studio Mac")
        XCTAssertTrue(app.staticTexts["pairFailureMessage"].label.contains("choose Allow"))
    }

    func testUnreachable() {
        let (app, title) = failure(FakeRemote.code("fixture-code", port: 47699))
        XCTAssertEqual(title, "Can’t reach Studio Mac")
        XCTAssertTrue(app.staticTexts["pairFailureMessage"].label.contains("Tailscale"))
        XCTAssertTrue(app.buttons["pairTryAgain"].exists)
    }

    func testACodeWithAnotherAddress() {
        let (app, title) = failure(FakeRemote.code.replacingOccurrences(of: "127.0.0.1", with: "192.168.1.20"))
        XCTAssertEqual(title, "That isn’t a Tailscale address")
        XCTAssertTrue(app.staticTexts["pairFailureMessage"].label.contains("only through Tailscale"))
        app.buttons["pairTryAgain"].tap()
        XCTAssertTrue(app.buttons["connectCode"].waitForExistence(timeout: 5), "it takes another code")
    }

    func testPairingWithTailscaleOff() throws {
        let tailscale = TailscaleSwitch()
        defer { tailscale.turn(off: false) }
        tailscale.turn(off: true)
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_TAILSCALE_OFF"] = tailscale.path
        app.launch()
        app.pair()
        XCTAssertTrue(app.staticTexts["pairFailureTitle"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["pairFailureTitle"].label, "Tailscale is off on this phone")
        XCTAssertEqual(app.staticTexts["pairFailureMessage"].label, "Open the Tailscale app and connect it, then try again.")
        try auditAccessibility(app, "pairing with Tailscale off")
        // The code was never sent, so the same one still works.
        XCTAssertTrue(FakeRemote.requests("pair").isEmpty)
        tailscale.turn(off: false)
        app.buttons["pairTryAgain"].tap()
        app.waitForSessions()
    }

    func testTailscaleOffIsSaidAndTheAppIsBackAtOnce() throws {
        let tailscale = TailscaleSwitch()
        defer { tailscale.turn(off: false) }
        let app = XCUIApplication.fresh(offlineAfter: 5)
        app.launchEnvironment["OPM_TAILSCALE_OFF"] = tailscale.path
        app.launch()
        app.pair()
        app.waitForSessions()
        app.openSession("s-3")
        XCTAssertTrue(text(containing: "the tests pass", in: app).waitForExistence(timeout: 10))
        let sentence = "Tailscale is off on this phone. Open the Tailscale app and connect it."
        tailscale.turn(off: true)
        FakeRemote.control("/drop")
        // In a session, while it reconnects and after; on the list the Offline screen.
        let banner = app.descendants(matching: .any)["connectionBanner"].firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        XCTAssertEqual(banner.label, sentence)
        let strip = app.descendants(matching: .any)["outStrip"].firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 20))
        XCTAssertTrue(strip.label.contains(sentence), strip.label)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["offlineTitle"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts[sentence].isHittable)
        try auditAccessibility(app, "offline with Tailscale off")
        // Over to the Tailscale app and back.
        let before = hellos()
        XCUIDevice.shared.press(.home)
        sleep(2)
        tailscale.turn(off: false)
        sleep(1)
        XCTAssertEqual(hellos(), before)
        app.activate()
        XCTAssertTrue(text(containing: "Connected to Studio Mac", in: app).waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts[sentence].exists)
    }

    /// F8: from each failure there is another try, and a way back to the demo.
    func testEveryFailureHasAnotherTryAndAWayBack() {
        let app = XCUIApplication.fresh()
        app.launch()
        for code in [FakeRemote.code("expired-code"), FakeRemote.code("denied-code"), FakeRemote.code("fixture-code", port: 47699),
                     FakeRemote.code("fixture-code", v: 2), "a shopping list"] {
            app.pair(code: code)
            XCTAssertTrue(app.staticTexts["pairFailureTitle"].waitForExistence(timeout: 15), code)
            XCTAssertTrue(app.buttons["pairTryAgain"].isHittable, code)
            app.buttons["pairBack"].tap()
            XCTAssertTrue(app.buttons["tryDemo"].waitForExistence(timeout: 5), code)
        }
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.buttons["session-demo-1"].waitForExistence(timeout: 10))
    }

    /// F6: the same session again, with what was typed; when it can't be opened, the reason, and the way stays.
    func testASessionThatEndedOpensAgain() throws {
        let app = XCUIApplication.paired()
        app.openSession("s-3")
        XCTAssertTrue(field(app).waitForExistence(timeout: 10))
        field(app).tap()
        field(app).typeText("Add an install section")
        FakeRemote.control("/end?session=s-3")
        let again = app.buttons["openAgain"]
        XCTAssertTrue(again.waitForExistence(timeout: 5))
        XCTAssertFalse(field(app).exists)
        XCTAssertTrue(app.staticTexts["sessionEnded"].exists)
        XCTAssertGreaterThan(app.scrollViews["transcript"].staticTexts.firstMatch.frame.minY, app.navigationBars.firstMatch.frame.maxY + 8, "room under the header")
        try auditAccessibility(app, "an ended session")
        FakeRemote.control("/fail?t=watch")
        again.tap()
        XCTAssertTrue(app.descendants(matching: .any)["problem"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(again.exists)
        again.tap()
        XCTAssertTrue(field(app).waitForExistence(timeout: 10))
        XCTAssertEqual(field(app).value as? String, "Add an install section")
    }

    /// What waited when Pi ended is said where the box was, and still after the page was left before anyone could read it.
    func testAnEndedSessionSaysWhatPiDidNotGet() {
        FakeRemote.control("/scene?v=subagents")
        let app = XCUIApplication.paired()
        FakeRemote.control("/hold?session=g-chain")
        app.openSession("g-chain")
        XCTAssertTrue(field(app).waitForExistence(timeout: 10))
        field(app).tap()
        field(app).typeText("Use metres")
        app.buttons["send"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Use metres'")).firstMatch.waitForExistence(timeout: 5))
        FakeRemote.control("/end?session=g-chain")
        XCTAssertTrue(app.buttons["openAgain"].waitForExistence(timeout: 5))
        let sentence = app.descendants(matching: .any)["composerError"].firstMatch
        XCTAssertTrue(sentence.waitForExistence(timeout: 3))
        XCTAssertTrue(sentence.label.contains("Pi didn’t get your message"), sentence.label)
        app.buttons["openAgain"].tap()
        XCTAssertTrue(field(app).waitForExistence(timeout: 10))
        XCTAssertEqual(field(app).value as? String, "Use metres")
    }

    /// iOS ends the app while a message waits, and it is stopped in the window: the app keeps no text, so it says so.
    func testAMessageLostWithTheAppIsSaid() {
        FakeRemote.control("/scene?v=subagents")
        let app = XCUIApplication.paired()
        FakeRemote.control("/hold?session=g-chain")
        app.openSession("g-chain")
        XCTAssertTrue(field(app).waitForExistence(timeout: 10))
        field(app).tap()
        field(app).typeText("Use metres")
        app.buttons["send"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Use metres'")).firstMatch.waitForExistence(timeout: 5))
        app.terminate()
        FakeRemote.control("/halt?session=g-chain")
        app.launchEnvironment["OPM_RESET"] = nil
        app.launch()
        app.openSession("g-chain")
        let sentence = app.descendants(matching: .any)["composerError"].firstMatch
        XCTAssertTrue(sentence.waitForExistence(timeout: 10))
        XCTAssertTrue(sentence.label.contains("A message you sent before the app was closed didn’t reach Pi. It is no longer in this app."), sentence.label)
        // Seen, it isn't said again.
        app.terminate()
        app.launch()
        app.openSession("g-chain")
        XCTAssertTrue(field(app).waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertFalse(sentence.exists)
    }

    func testWrongVersionSaysWhichAppToUpdate() {
        let (app, title) = failure(FakeRemote.code("fixture-code", v: 2))
        XCTAssertEqual(title, "Update OPM Remote")
        app.buttons["pairBack"].tap()
        XCTAssertTrue(app.buttons["pasteCode"].waitForExistence(timeout: 5))

        FakeRemote.control("/protocol?v=0")
        app.pair()
        let t = app.staticTexts["pairFailureTitle"]
        XCTAssertTrue(t.waitForExistence(timeout: 15))
        XCTAssertEqual(t.label, "Update OPM Desktop")
    }

    func testRemovedOnTheComputerGoesBackToPairing() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.pair()
        app.waitForSessions()
        FakeRemote.control("/close?code=4002")
        let notice = app.descendants(matching: .any)["pairNotice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 10))
        XCTAssertTrue(notice.label.contains("removed this phone"))
    }
}

@MainActor
func waitGone(_ element: XCUIElement, _ seconds: Double) -> Bool {
    let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
    return XCTWaiter.wait(for: [gone], timeout: seconds) == .completed
}
