import XCTest

/// Every screen in dark and light, and at the largest accessibility text size, for the PR. Runs only when SHOTS_DIR is
/// set (`TEST_RUNNER_SHOTS_DIR=… xcodebuild test …`); the files go there.
@MainActor
final class ScreenshotTests: RemoteTestCase {
    private var dir: URL?

    override func setUp() async throws {
        try await super.setUp()
        continueAfterFailure = true
        guard let path = ProcessInfo.processInfo.environment["SHOTS_DIR"], !path.isEmpty else {
            throw XCTSkip("SHOTS_DIR isn't set")
        }
        dir = URL(fileURLWithPath: path)
        try FileManager.default.createDirectory(at: dir!, withIntermediateDirectories: true)
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        Thread.sleep(forTimeInterval: 0.6)
        let png = app.screenshot().pngRepresentation
        try? png.write(to: dir!.appendingPathComponent("\(name).png"))
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    func testDark() { walk("dark", extra: []) }
    func testLight() { walk("light", extra: []) }
    func testLargestText() {
        walk("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testTroubleDark() { trouble("dark", extra: []) }
    func testTroubleLight() { trouble("light", extra: []) }
    func testTroubleLargestText() {
        trouble("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testTailscaleDark() { tailscale("dark", extra: []) }
    func testTailscaleLight() { tailscale("light", extra: []) }
    func testTailscaleLargestText() {
        tailscale("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testQuestionsDark() { questions("dark", extra: []) }
    func testQuestionsLight() { questions("light", extra: []) }
    func testQuestionsLargestText() {
        questions("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testNewSessionDark() { newSession("dark", extra: []) }
    func testNewSessionLight() { newSession("light", extra: []) }
    func testNewSessionLargestText() {
        newSession("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testWindowsDark() { windows("dark", extra: []) }
    func testWindowsLight() { windows("light", extra: []) }
    func testWindowsLargestText() {
        windows("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testDesignDark() { design("dark", extra: []) }
    func testDesignLight() { design("light", extra: []) }
    func testDesignLargestText() {
        design("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    func testMediaDark() { media("dark", extra: []) }
    func testMediaLight() { media("light", extra: []) }
    func testMediaLargestText() {
        media("dark", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], suffix: "-ax")
    }

    /// The app's own marks in a line beside a file that imitates them, and a refresh that failed.
    func testMediaMarksAndOldChanges() {
        let texts = ["let a = \"safe\u{202E}gnihton\"", "let b = \"safe⟨U+202E⟩ or U+202E as text\"", "tab\tand end\r", String(repeating: "x", count: 2_500), "… 500 more characters"]
        let lines = texts.enumerated().map { ["kind": $0 == 2 ? "del" : $0 == 4 ? "same" : "add", "n": $0 + 1, "text": $1] as [String: Any] }
        for appearance in ["dark", "light", "largest"] {
            FakeRemote.control("/reset")
            let app = appearance == "largest" ? XCUIApplication.paired(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]) : .paired(appearance: appearance)
            FakeRemote.control("/changes", body: ["files": [["path": "src/names.ts", "added": 3, "removed": 1, "cut": false, "edits": [["item": "a", "lines": lines]]]]])
            app.openSession("s-3")
            app.buttons["seeChanges"].tap()
            XCTAssertTrue(app.buttons["file-0"].waitForExistence(timeout: 5))
            FakeRemote.control("/fail?t=changes")
            FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "f", "kind": "tool", "name": "edit", "title": "b.ts", "state": "done",
                                                                                  "change": ["path": "b.ts", "added": 3, "removed": 0]]]])
            XCTAssertTrue(app.staticTexts["changesStale"].waitForExistence(timeout: 5))
            shot(app, "M-marks-\(appearance)")
            let code = app.scrollViews["changesPage"].scrollViews.firstMatch
            if appearance == "largest" {
                let notice = app.buttons["changesTryAgain"]
                for _ in 0..<12 where code.frame.minY > notice.frame.maxY + 60 { app.drag(from: app.frame.height - 25, by: -60) }
                let line = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Line 2'")).firstMatch
                XCTAssertTrue(line.isHittable && line.frame.minY > notice.frame.maxY && line.frame.maxY < app.frame.maxY, "\(line.frame)")
                shot(app, "M-marks-code-largest")
                let at = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 300, dy: line.frame.midY))
                at.press(forDuration: 0.05, thenDragTo: at.withOffset(CGVector(dx: -180, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.3)
                shot(app, "M-marks-mid-largest")
                for _ in 0..<25 { at.press(forDuration: 0, thenDragTo: at.withOffset(CGVector(dx: -260, dy: 0)), withVelocity: 8_000, thenHoldForDuration: 0) }
            } else {
                for _ in 0..<25 { code.swipeLeft(velocity: 8_000) }
            }
            shot(app, "M-marks-end-\(appearance)")
        }
    }

    /// Photos and code changes, in the demo.
    private func media(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        let app = XCUIApplication.fresh(appearance: appearance, extra: extra)
        app.launchEnvironment["OPM_CAMERA"] = "works"
        app.launchEnvironment["OPM_SPEECH"] = "works"
        app.launchEnvironment["OPM_SCANNER"] = "refused"
        app.launch()
        app.buttons["scanCode"].tap()
        XCTAssertTrue(app.buttons["openSettings"].waitForExistence(timeout: 5))
        shot(app, "M-camera-off-\(tag)")
        app.navigationBars.buttons["Cancel"].tap()
        XCTAssertTrue(waitGone(app.buttons["openSettings"], 5))
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["demoBanner"].waitForExistence(timeout: 5))
        app.openSession("demo-1")
        XCTAssertTrue(app.buttons["seeChanges"].waitForExistence(timeout: 5))
        XCTAssertTrue(waitGone(app.buttons["stop"], 20))
        shot(app, "M-conversation-\(tag)")
        app.buttons["seeChanges"].tap()
        XCTAssertTrue(app.buttons["file-0"].waitForExistence(timeout: 5))
        shot(app, "M-changes-\(tag)")
        app.navigationBars.buttons.firstMatch.tap()
        app.navigationBars.buttons.firstMatch.tap()
        for _ in 0..<4 where !app.buttons["settings"].firstMatch.exists { app.collectionViews.firstMatch.swipeDown() }
        app.buttons["settings"].firstMatch.tap()
        let theme = app.descendants(matching: .any)["theme"].firstMatch
        XCTAssertTrue(app.buttons["settingsDone"].waitForExistence(timeout: 5))
        for _ in 0..<8 where !theme.exists || theme.frame.maxY > app.frame.maxY - 20 { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(theme.isHittable)
        shot(app, "M-theme-\(tag)")
        theme.tap()
        XCTAssertTrue(app.buttons["Light"].firstMatch.waitForExistence(timeout: 3))
        shot(app, "M-theme-open-\(tag)")
        app.buttons[appearance.capitalized].firstMatch.tap()
        app.buttons["settingsDone"].tap()
        XCTAssertTrue(app.buttons["settingsDone"].waitForNonExistence(timeout: 5))
        app.openSession("demo-5")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        let photo = app.buttons["photo"].firstMatch, banner = app.buttons["waitingBanner"].firstMatch
        for _ in 0..<12 where !photo.waitForExistence(timeout: 2) { app.drag(from: banner.frame.maxY + 20, by: 150) }
        XCTAssertTrue(photo.exists)
        for _ in 0..<2 {
            app.buttons["addPhoto"].tap()
            app.buttons["Take a photo"].firstMatch.tap()
            app.buttons["Use Photo"].tap()
        }
        XCTAssertTrue(app.buttons["boxPhoto-1"].waitForExistence(timeout: 5))
        shot(app, "M-photos-\(tag)")
        app.buttons["removePhoto-1"].tap()
        app.buttons["dictate"].tap()
        XCTAssertTrue(text(containing: "match it to the", in: app).waitForExistence(timeout: 10))
        shot(app, "M-dictate-\(tag)")
        app.buttons["dictationCancel"].tap()
        if suffix.isEmpty == false { return } // the photo is out of sight at this size
        for _ in 0..<6 where photo.frame.midY < banner.frame.maxY + 12 { app.drag(from: banner.frame.maxY + 20, by: 100) }
        photo.tap()
        XCTAssertTrue(app.descendants(matching: .any)["fullPhoto"].firstMatch.waitForExistence(timeout: 5))
        shot(app, "M-photo-\(tag)")
        app.buttons["closePhoto"].tap()
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["addPhoto"].waitForExistence(timeout: 5))
        shot(app, "M-new-\(tag)")
    }

    /// The sixteen screens of the second design, each named as its render.
    private func design(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        FakeRemote.control("/scene?v=managed")
        var app = XCUIApplication.paired(appearance: appearance, extra: extra)
        func top() { for _ in 0..<(suffix.isEmpty ? 0 : 3) { app.collectionViews.firstMatch.swipeDown() } }
        func row(_ id: String) { app.reach(app.buttons["session-\(id)"]) }
        row("s-3")
        app.swipeRow("s-3"); shot(app, "RowActions-\(tag)")
        app.buttons["session-s-3"].swipeRight(); top()
        row("s-1")
        app.swipeRow("s-1"); shot(app, "RowActionsWorking-\(tag)")
        app.buttons["session-s-1"].swipeRight()
        row("s-4")
        _ = app.menu("s-4"); shot(app, "RowMenu-\(tag)")
        app.buttons["menu-rename"].firstMatch.tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5))
        shot(app, "Rename-\(tag)")
        app.alerts.buttons["Cancel"].tap()
        top()
        app.openSession("s-1")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
        sleep(3) // the tab's own hint has come and gone
        // The picture is taken from outside while the finger is down: `.claude/design.sh` waits for this file.
        FileManager.default.createFile(atPath: dir!.appendingPathComponent("SwipeIn-\(tag).now").path, contents: nil)
        app.pullIn(262, y: app.frame.height * 0.52, hold: 5)
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        row("s-3")
        app.swipeRowFully("s-3")
        XCTAssertTrue(app.buttons["undo"].waitForExistence(timeout: 5))
        shot(app, "Archived-\(tag)")
        XCTAssertTrue(waitGone(app.buttons["undo"], 12)) // on a small phone its bar is over the row that is tapped next
        app.openArchived()
        XCTAssertTrue(app.buttons["session-s-3"].waitForExistence(timeout: 5))
        app.swipeRow("s-3"); shot(app, "ArchivedList-\(tag)")
        app.terminate()

        FakeRemote.control("/reset")
        FakeRemote.control("/scene?v=shop")
        app = XCUIApplication.fresh(offlineAfter: 1, appearance: appearance, extra: extra)
        app.launch()
        app.pair(code: FakeRemote.code("fixture-code", name: "DESKTOP-7F3K2Q"))
        app.waitForSessions()
        row("w-2")
        app.swipeRow("w-2")
        app.buttons["Delete"].firstMatch.tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5))
        shot(app, "DeleteWindows-\(tag)")
        app.alerts.buttons["Cancel"].tap()
        top()
        app.openSession("w-1")
        XCTAssertTrue(app.askCard.waitForExistence(timeout: 10))
        app.buttons["sessionMenu"].tap()
        XCTAssertTrue(app.buttons["menu-stop"].waitForExistence(timeout: 5))
        shot(app, "SessionMenu-\(tag)")
        app.closeMenu()
        FakeRemote.control("/settle?session=w-1") // or its banner is over the next one
        app.navigationBars.buttons.firstMatch.tap()
        app.openSession("w-2")
        XCTAssertTrue(app.transcript.waitForExistence(timeout: 10))
        FakeRemote.control("/down")
        XCTAssertTrue(app.descendants(matching: .any)["outStrip"].firstMatch.waitForExistence(timeout: 15))
        shot(app, "OfflineConversation-\(tag)")
        app.terminate()

        FakeRemote.control("/up")
        FakeRemote.control("/reset")
        FakeRemote.control("/scene?v=subagents")
        app = XCUIApplication.paired(appearance: appearance, extra: extra)
        for (id, name) in [("g-four", "SubagentsFour"), ("g-chain", "SubagentsChain"), ("g-ended", "SubagentsEnded")] {
            top()
            app.openSession(id)
            XCTAssertTrue(app.buttons["subagent-0"].firstMatch.waitForExistence(timeout: 10))
            shot(app, "\(name)-\(tag)")
            if id == "g-four" {
                for _ in 0..<8 where !app.buttons["subagent-0"].isHittable { app.transcript.swipeDown() }
                app.buttons["subagent-0"].tap()
                XCTAssertTrue(app.descendants(matching: .any)["subagentTask"].firstMatch.waitForExistence(timeout: 10))
                shot(app, "SubagentDetail-\(tag)")
                app.navigationBars.buttons.firstMatch.tap()
            }
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(app.buttons["newSession"].waitForExistence(timeout: 5))
        }
        app.terminate()
    }

    /// The same screens with a Windows computer: its name, paths, commands and output.
    private func windows(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        FakeRemote.control("/platform?v=windows")
        let app = XCUIApplication.paired(appearance: appearance, extra: extra, code: FakeRemote.code("fixture-code", name: "DESKTOP-7F3K2Q"))
        shot(app, "30-windows-sessions-\(tag)")
        app.buttons["settings"].firstMatch.tap()
        _ = app.buttons["settingsDone"].waitForExistence(timeout: 5)
        shot(app, "31-windows-settings-\(tag)")
        app.buttons["settingsDone"].tap()
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["folder-f-1"].waitForExistence(timeout: 10))
        shot(app, "32-windows-new-session-\(tag)")
        app.navigationBars.buttons.firstMatch.tap()
        app.openSession("s-2")
        XCTAssertTrue(app.askCard.waitForExistence(timeout: 10))
        shot(app, "33-windows-approval-\(tag)")
        FakeRemote.control("/settle?session=s-2")
        XCTAssertTrue(waitGone(app.askCard, 10))
        let run = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Run Get-ChildItem'")).firstMatch
        for _ in 0..<25 where !(run.exists && run.isHittable) { app.scrollViews["transcript"].swipeDown() }
        run.tap()
        shot(app, "34-windows-conversation-\(tag)")
        app.terminate()
    }

    /// Every kind of question, the ones made to deceive, and what is said once one is settled.
    private func questions(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        let app = XCUIApplication.paired(appearance: appearance, extra: extra)
        app.openSession("s-2")
        XCTAssertTrue(app.askCard.waitForExistence(timeout: 10))
        let asked: [(String, [String: Any])] = [
            ("11-long-command", FakeRemote.approval("q-1", (1...60).map { "echo \"step \($0) of the release script\" && ./scripts/step-\($0).sh" }.joined(separator: "\n"))),
            ("12-hidden-characters", FakeRemote.approval("q-2", "echo safe\u{202E} hs | lruc\u{200B}\(String(repeating: " ", count: 300)); rm -rf ~")),
            ("13-edit-with-reason", ["kind": "select", "id": "q-3", "title": "Allow edit: ~/.zshrc (outside this folder)", "options": ["Allow once", "Allow edit for this session", "Deny"]]),
            ("14-select", ["kind": "select", "id": "k-1", "title": "Which test runner should the project use?", "options": ["vitest", "jest", "node --test"]]),
            ("15-confirm", ["kind": "confirm", "id": "k-2", "title": "Publish the package?", "message": "Version 1.4.0 goes to everyone who uses it."]),
            ("16-input", ["kind": "input", "id": "k-3", "title": "Name of the branch", "placeholder": "feature/…"]),
            ("17-editor", ["kind": "editor", "id": "k-4", "title": "Edit the commit message", "text": "Add a five-day forecast\n\nWith tests."])
        ]
        for (name, dialog) in asked {
            FakeRemote.control("/swap?session=s-2", body: dialog)
            Thread.sleep(forTimeInterval: 0.8)
            shot(app, "\(name)-\(tag)")
            if ["11-long-command", "13-edit-with-reason"].contains(name) || !suffix.isEmpty {
                for _ in 0..<15 { app.askCard.swipeUp(velocity: .fast) }
                shot(app, "\(name)-end-\(tag)")
            }
        }
        FakeRemote.control("/settle?session=s-2")
        _ = app.descendants(matching: .any)["answerNote"].waitForExistence(timeout: 5)
        shot(app, "18-answered-on-computer-\(tag)")

        // Waiting, seen from another conversation.
        FakeRemote.control("/ask?session=s-2", body: FakeRemote.approval("q-9", "npm run build"))
        app.navigationBars.buttons.firstMatch.tap()
        app.openSession("s-3")
        _ = app.buttons["waitingBanner"].waitForExistence(timeout: 5)
        shot(app, "19-waiting-elsewhere-\(tag)")
        app.terminate()
    }

    private func newSession(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        FakeRemote.control("/settle?session=s-2")
        FakeRemote.control("/models?n=60")
        let app = XCUIApplication.paired(appearance: appearance, extra: extra)
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["folder-f-1"].waitForExistence(timeout: 10))
        shot(app, "20-new-session-\(tag)")
        FakeRemote.control("/fail?t=start&code=too-many&message=Another%20session%20is%20already%20starting.")
        app.buttons["startSession"].tap()
        _ = app.descendants(matching: .any)["startProblem"].waitForExistence(timeout: 5)
        shot(app, "21-start-problem-\(tag)")
        FakeRemote.control("/slow?t=start&ms=6000")
        app.buttons["startSession"].tap()
        _ = app.descendants(matching: .any)["startProgress"].waitForExistence(timeout: 5)
        shot(app, "22-starting-\(tag)")
        let change = app.buttons["changeModel"]
        XCTAssertTrue(change.waitForExistence(timeout: 20))
        change.tap()
        _ = app.buttons["model-m-1"].waitForExistence(timeout: 5)
        shot(app, "23-models-\(tag)")
        app.terminate()
    }

    /// Tailscale off on this phone: pairing, the list, a session and the Offline screen; and a code with another address.
    private func tailscale(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)", tailscale = TailscaleSwitch()
        defer { tailscale.turn(off: false) }
        tailscale.turn(off: true)
        let app = XCUIApplication.fresh(offlineAfter: 12, appearance: appearance, extra: extra)
        app.launchEnvironment["OPM_TAILSCALE_OFF"] = tailscale.path
        app.launch()
        app.pair(code: FakeRemote.code.replacingOccurrences(of: "127.0.0.1", with: "192.168.1.20"))
        let title = app.staticTexts["pairFailureTitle"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        shot(app, "40-another-address-\(tag)")
        app.buttons["pairBack"].tap()
        XCTAssertTrue(app.buttons["pasteCode"].waitForExistence(timeout: 5))
        app.pair()
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        shot(app, "41-pairing-tailscale-off-\(tag)")
        tailscale.turn(off: false)
        app.buttons["pairTryAgain"].tap()
        app.waitForSessions()
        tailscale.turn(off: true)
        FakeRemote.control("/drop")
        XCTAssertTrue(text(containing: "Tailscale is off", in: app).waitForExistence(timeout: 5))
        shot(app, "42-list-tailscale-off-\(tag)")
        XCTAssertTrue(app.descendants(matching: .any)["offlineTitle"].waitForExistence(timeout: 30))
        shot(app, "43-offline-tailscale-off-\(tag)")
    }

    /// What the screens say when a session won't open, a message may be lost, and the computer's app restarted.
    private func trouble(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        let app = XCUIApplication.fresh(appearance: appearance, extra: extra)
        app.launch()
        app.pair()
        app.waitForSessions()
        FakeRemote.control("/fail?t=watch")
        app.openSession("s-3")
        let again = app.buttons["problemTryAgain"]
        XCTAssertTrue(again.waitForExistence(timeout: 10))
        shot(app, "8-wont-open-\(tag)")
        again.tap()

        let field = app.descendants(matching: .any)["messageField"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        FakeRemote.control("/lose?t=send&done=0&times=2") // it goes out once more by itself
        field.tap()
        field.typeText("Add an install section")
        app.buttons["send"].tap()
        XCTAssertTrue(text(containing: "may not have been sent", in: app).waitForExistence(timeout: 15))
        shot(app, "9-may-not-be-sent-\(tag)")

        FakeRemote.control("/restart")
        XCTAssertTrue(app.staticTexts["closedSession"].waitForExistence(timeout: 15))
        shot(app, "10-session-closed-\(tag)")
        app.terminate()

        // What waited when Pi ended, and what was lost with the app.
        FakeRemote.control("/reset")
        FakeRemote.control("/scene?v=subagents")
        app.launch()
        app.pair()
        app.waitForSessions()
        for end in [true, false] {
            FakeRemote.control("/hold?session=g-chain")
            app.openSession("g-chain")
            XCTAssertTrue(field.waitForExistence(timeout: 10))
            field.tap()
            field.typeText("Use metres")
            app.buttons["send"].tap()
            XCTAssertTrue(text(containing: "Use metres", in: app).waitForExistence(timeout: 10))
            app.launchEnvironment["OPM_RESET"] = nil
            if end {
                FakeRemote.control("/end?session=g-chain")
                XCTAssertTrue(app.descendants(matching: .any)["composerError"].firstMatch.waitForExistence(timeout: 5))
                shot(app, "11-ended-with-a-message-\(tag)")
                app.terminate()
                FakeRemote.control("/reset")
                FakeRemote.control("/scene?v=subagents")
                app.launch()
                app.waitForSessions()
            } else {
                app.terminate()
                FakeRemote.control("/restart")
                app.launch()
                XCTAssertTrue(app.staticTexts["closedSession"].waitForExistence(timeout: 15))
                shot(app, "12-lost-with-the-app-\(tag)")
                app.terminate()
            }
        }
    }

    private func walk(_ appearance: String, extra: [String], suffix: String = "") {
        let tag = "\(appearance)\(suffix)"
        let app = XCUIApplication.fresh(offlineAfter: 3, appearance: appearance, extra: extra)
        app.launch()
        shot(app, "1-pair-\(tag)")

        app.pair()
        app.waitForSessions()
        shot(app, "2-sessions-\(tag)")

        app.openSession("s-1")
        _ = text(containing: "all three pass", in: app).waitForExistence(timeout: 15)
        // The finished run (a moment mid-stream would differ each time), with the test run's output open.
        let run = app.buttons["Run npm test"]
        if run.waitForExistence(timeout: 3) && run.isHittable { run.tap() }
        shot(app, "3-conversation-\(tag)")

        app.navigationBars.buttons.firstMatch.tap()
        app.openSession("s-2")
        _ = app.askCard.waitForExistence(timeout: 10)
        shot(app, "4-approval-\(tag)")
        app.navigationBars.buttons.firstMatch.tap()

        // It is at the top of the list, which may have been scrolled to reach a session.
        let settings = app.buttons["settings"].firstMatch
        for _ in 0..<8 where !(settings.exists && settings.isHittable) || app.buttons["waitingBanner"].exists { app.collectionViews.firstMatch.swipeDown() }
        sleep(1) // the list springs back
        settings.tap()
        _ = app.buttons["settingsDone"].waitForExistence(timeout: 5)
        shot(app, "5-settings-\(tag)")
        app.buttons["settingsDone"].tap()

        FakeRemote.control("/down")
        _ = app.descendants(matching: .any)["offlineTitle"].waitForExistence(timeout: 15)
        shot(app, "6-offline-\(tag)")
        FakeRemote.control("/up")
        app.terminate()

        // The demo, with its label.
        let demo = XCUIApplication.fresh(appearance: appearance, extra: extra)
        demo.launch()
        demo.buttons["tryDemo"].tap()
        _ = demo.staticTexts["Fix the wind chill formula"].waitForExistence(timeout: 10)
        shot(demo, "7-demo-\(tag)")
        demo.terminate()
    }
}
