import XCTest

/// The code changes: from an edit's row and the header, long files, the reader's place while a run goes on.
@MainActor
final class ChangesUITests: RemoteTestCase {
    private func line(_ app: XCUIApplication, _ start: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    private func lines(_ n: Int, from first: Int = 1, _ text: String = "const value = compute()") -> [[String: Any]] {
        (0..<n).map { ["kind": $0 % 7 == 3 ? "del" : "add", "n": first + $0, "text": "\(text) // \(first + $0)"] }
    }

    private func file(_ path: String, _ edits: [(String, [[String: Any]])], cut: Bool = false) -> [String: Any] {
        ["path": path, "added": edits.reduce(0) { $0 + $1.1.count }, "removed": 0, "cut": cut, "edits": edits.map { ["item": $0.0, "lines": $0.1] }]
    }

    private func open(_ app: XCUIApplication, _ session: String = "s-3") {
        app.openSession(session)
        XCTAssertTrue(app.buttons["seeChanges"].waitForExistence(timeout: 10))
        app.buttons["seeChanges"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["changesTitle"].waitForExistence(timeout: 5))
    }

    private var page: (XCUIApplication) -> XCUIElement { { $0.scrollViews["changesPage"] } }

    func testFromAnEditsRowAndFromTheHeader() throws {
        let app = XCUIApplication.paired()
        app.openSession("s-1")
        let row = app.buttons["edit-i-4"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertEqual(row.label, "Edit src/chill.ts, 4 lines added, 1 removed")
        row.tap()
        XCTAssertTrue(line(app, "Line 15, removed,   const v = windKmh ** 0.16").waitForExistence(timeout: 5))
        XCTAssertTrue(line(app, "Line 14, ): number {").exists)
        XCTAssertTrue(line(app, "Line 17, added, empty line").exists)
        XCTAssertEqual(app.descendants(matching: .any)["changesTitle"].firstMatch.label, "Changes, 1 file · +4 −1")
        let file = app.buttons["file-0"]
        XCTAssertEqual(file.label, "src/chill.ts, 4 lines added, 1 removed")
        XCTAssertGreaterThanOrEqual(file.frame.height, 44)
        try auditAccessibility(app, "changes")
        file.tap()
        XCTAssertTrue(line(app, "Line 15, removed").waitForNonExistence(timeout: 3))
        XCTAssertEqual(file.value as? String, "Hidden")
        file.tap()
        XCTAssertTrue(line(app, "Line 15, removed").waitForExistence(timeout: 3))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 5))
        // iOS reports the icon; its round button around it takes the tap, 44 points wide.
        app.buttons["seeChanges"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: -20, dy: 0)).tap()
        XCTAssertTrue(file.waitForExistence(timeout: 5))
    }

    /// With the keyboard up: back from a page, the box is in sight and whole, with what was typed.
    func testTheBoxIsThereAfterAPageOpenedWhileTyping() {
        let app = XCUIApplication.fresh()
        app.launchEnvironment["OPM_SPEECH"] = "works"
        app.launch()
        app.pair()
        app.waitForSessions()
        open(app)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 5))
        app.messageField.tap()
        app.messageField.typeText("Half a mess")
        app.buttons["seeChanges"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["changesTitle"].waitForExistence(timeout: 5))
        XCTAssertTrue(waitGone(app.keyboards.firstMatch, 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["dictate"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1.5)
        let keyboard = app.keyboards.firstMatch
        XCTAssertLessThanOrEqual(app.buttons["dictate"].frame.maxY, keyboard.exists ? keyboard.frame.minY : app.frame.maxY)
        app.buttons["dictate"].tap()
        XCTAssertTrue(app.buttons["dictationCancel"].waitForExistence(timeout: 5))
        app.buttons["dictationCancel"].tap()
        XCTAssertTrue(app.buttons["send"].waitForExistence(timeout: 5))
        XCTAssertTrue((app.messageField.value as? String ?? "").hasPrefix("Half a mess"))
    }

    func testNothingChangedAndAProblem() {
        let app = XCUIApplication.paired()
        FakeRemote.control("/changes", body: ["files": []])
        open(app)
        XCTAssertTrue(app.descendants(matching: .any)["noChanges"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        FakeRemote.control("/fail?t=changes")
        app.buttons["seeChanges"].tap()
        XCTAssertTrue(app.buttons["problemTryAgain"].waitForExistence(timeout: 5))
        app.buttons["problemTryAgain"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["noChanges"].waitForExistence(timeout: 5))
    }

    /// A Windows computer's paths and line ends, and names that try to pass for others.
    func testPathsAndLinesShowWhatTheyHold() {
        let app = XCUIApplication.paired()
        FakeRemote.control("/changes", body: ["files": [
            file("src\\chill.ts", [("a", [["kind": "del", "n": 1, "text": "one\r"], ["kind": "add", "n": 1, "text": "two\r"]])]),
            file("a\u{202E}st.exe", [("b", [["kind": "add", "n": 1, "text": "x = \"\u{202E}evil\""]])])
        ]])
        open(app)
        XCTAssertTrue(app.buttons["file-0"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["file-0"].label.hasPrefix("src\\chill.ts,"))
        XCTAssertEqual(line(app, "Line 1, removed").label, "Line 1, removed, one")
        XCTAssertTrue(app.buttons["file-1"].label.contains("⟨U+202E⟩"), app.buttons["file-1"].label)
        XCTAssertEqual(line(app, "Line 1, added, x").label, "Line 1, added, x = \", hidden character U+202E, evil\"")
    }

    /// Asked again and refused: what is there stays, and is called old, until an answer comes.
    func testARefreshThatFailsIsSaid() throws {
        let app = XCUIApplication.paired()
        FakeRemote.control("/changes", body: ["files": [file("a.ts", [("e", lines(10))])]])
        open(app)
        XCTAssertTrue(line(app, "Line 1, added").waitForExistence(timeout: 5))
        FakeRemote.control("/changes", body: ["files": [file("a.ts", [("e", lines(10))]), file("b.ts", [("f", lines(3))])]])
        FakeRemote.control("/fail?t=changes")
        FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "f", "kind": "tool", "name": "edit", "title": "b.ts", "state": "done",
                                                                              "change": ["path": "b.ts", "added": 3, "removed": 0]]]])
        let said = app.staticTexts["changesStale"]
        XCTAssertTrue(said.waitForExistence(timeout: 5))
        XCTAssertEqual(said.label, "Couldn’t refresh, so the latest changes may be missing. Pi stopped responding. Try again in a moment.")
        XCTAssertTrue(line(app, "Line 1, added").exists)
        XCTAssertFalse(app.buttons["file-1"].exists)
        try auditAccessibility(app, "changes that may be old")
        app.buttons["changesTryAgain"].tap()
        XCTAssertTrue(app.buttons["file-1"].waitForExistence(timeout: 5))
        XCTAssertFalse(said.exists)
    }

    /// Ten files of 5,000 lines: opens at once, a long file on demand, and says what isn't there.
    func testThousandsOfLines() {
        let app = XCUIApplication.paired()
        FakeRemote.control("/changes", body: ["files": (0..<10).map { file("src/file\($0).ts", [("e\($0)", lines(5_000))], cut: true) }])
        open(app)
        XCTAssertTrue(app.buttons["file-0"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons["file-0"].value as? String, "Hidden", "long files wait to be opened")
        let began = Date()
        app.buttons["file-0"].tap()
        XCTAssertTrue(line(app, "Line 1, added").waitForExistence(timeout: 5))
        XCTAssertLessThan(Date().timeIntervalSince(began), 4)
        for _ in 0..<6 { page(app).swipeUp(velocity: .fast) }
        // Its name stays above its lines.
        XCTAssertTrue(app.buttons["file-0"].isHittable)
        XCTAssertFalse(line(app, "Line 1, added, const").isHittable)
        app.buttons["file-0"].tap()
        XCTAssertTrue(app.buttons["file-1"].waitForExistence(timeout: 5))
        // Closed from far down, it is still there, with the next one below it.
        let names = ["file-0", "file-1"].map { app.buttons[$0] }
        for name in names { XCTAssertTrue(name.isHittable, name.identifier) }
    }

    func testWhatIsLeftOutIsSaid() {
        let app = XCUIApplication.paired()
        FakeRemote.control("/changes", body: ["files": [file("a.ts", [("e", lines(10))], cut: true)]])
        open(app)
        XCTAssertTrue(app.staticTexts["changesCut"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["changesCut"].label.contains("5,000 lines"))
    }

    /// All of a file's lines move to the side together, and those that come into sight later are there too.
    func testLongLinesAreReadSideways() {
        let app = XCUIApplication.paired()
        let long = lines(60, "let a = " + String(repeating: "wide ", count: 40))
        FakeRemote.control("/changes", body: ["files": [file("a.ts", [("e", long)]), file("b.ts", [("f", lines(3))])]])
        open(app)
        let first = line(app, "Line 1, added")
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(first.frame.width, app.frame.width)
        let from = first.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 300, dy: 40))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -200, dy: 0)), withVelocity: .default, thenHoldForDuration: 0.2)
        app.rest(first)
        let x = first.frame.minX
        XCTAssertLessThan(x, -100)
        page(app).swipeUp()
        app.rest(line(app, "Line 40, "))
        XCTAssertEqual(line(app, "Line 40, ").frame.minX, x, accuracy: 1, "moved with the others")
    }

    /// The run goes on in a file above: what is being read stays where it is.
    func testTheReadersPlaceStays() {
        let app = XCUIApplication.paired()
        let second = file("b.ts", [("e2", lines(200, from: 1000))])
        FakeRemote.control("/changes", body: ["files": [file("a.ts", [("e1", lines(30))]), second]])
        open(app)
        XCTAssertTrue(line(app, "Line 1, added").waitForExistence(timeout: 5))
        page(app).swipeUp()
        page(app).swipeUp(velocity: .slow)
        let all = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Line 1'")).allElementsBoundByIndex
        let read = all.first { $0.frame.minY > app.frame.height * 0.45 && $0.isHittable }
        guard let label = read?.label else { return XCTFail("a line in the middle") }
        app.rest(line(app, label))
        let y = line(app, label).frame.minY
        FakeRemote.control("/changes", body: ["files": [file("a.ts", [("e1", lines(30)), ("e3", lines(80, from: 300))]), second, file("c.ts", [("e4", lines(5))])]])
        let asked = FakeRemote.requests("changes").count
        FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "e3", "kind": "tool", "name": "edit", "title": "a.ts", "state": "done",
                                                                              "change": ["path": "a.ts", "added": 80, "removed": 0]]]])
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'changesTitle' AND label CONTAINS '3 files'")).firstMatch.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(FakeRemote.requests("changes").count, asked)
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(line(app, label).frame.minY, y, accuracy: 2, label)
    }

    /// Another session waits, a refresh failed and the file's path is long: the code itself can still be read.
    func testTheCodeIsReadAtTheLargestTextUnderTheNotices() throws {
        let app = XCUIApplication.paired(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        let files = [file("packages/weather-station/src/components/forecast/FiveDayForecastTable.tsx", [("e", lines(40))])]
        FakeRemote.control("/changes", body: ["files": files])
        open(app)
        let banner = app.buttons["waitingBanner"].firstMatch, said = app.staticTexts["changesStale"], again = app.buttons["changesTryAgain"]
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        /// The lines that are whole on screen, below everything that stays at the top.
        func whole() -> [XCUIElement] {
            let top = max(banner.frame.maxY, again.exists ? max(again.frame.maxY, said.frame.maxY) : 0)
            let name = app.buttons["file-0"].exists ? app.buttons["file-0"].frame : .zero
            return app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Line '")).allElementsBoundByIndex
                .filter { $0.frame.minY >= top - 1 && $0.frame.maxY <= app.frame.maxY + 1 && $0.frame.minY >= name.maxY - 1 }
        }
        func read(_ when: String) {
            for _ in 0..<15 where whole().count < 3 { app.drag(from: app.frame.height - 25, by: -110) }
            let seen = whole()
            XCTAssertGreaterThanOrEqual(seen.count, 3, "whole lines \(when)")
            XCTAssertTrue(seen.first?.isHittable ?? false, when)
        }
        read("below the banner")
        FakeRemote.control("/fail?t=changes")
        FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "f", "kind": "tool", "name": "edit", "title": "b.ts", "state": "done",
                                                                              "change": ["path": "b.ts", "added": 3, "removed": 0]]]])
        XCTAssertTrue(said.waitForExistence(timeout: 5))
        XCTAssertEqual(said.label, "Couldn’t refresh, so the latest changes may be missing. Pi stopped responding. Try again in a moment.")
        // From the top: the audit reads poor contrast into a name of which the notice covers half a line.
        // Only as far as that: a longer pull asks for the changes again.
        for _ in 0..<8 where app.buttons["file-0"].frame.minY < again.frame.maxY - 4 { app.drag(from: again.frame.maxY + 30, by: min(200, again.frame.maxY - app.buttons["file-0"].frame.minY + 12)) }
        try auditAccessibility(app, "changes that may be old")
        read("below the banner and the notice")
        // A finger that feels for them finds them, not what scrolled away above.
        for e in [banner, said, again] { XCTAssertTrue(e.isHittable, e.label) }
        XCTAssertGreaterThanOrEqual(again.frame.height, 44)
        again.tap()
        XCTAssertTrue(waitGone(said, 5))
        XCTAssertGreaterThanOrEqual(whole().count, 3, "what is read stays in sight")
    }

    func testTheDemoAtTheLargestText() {
        let app = XCUIApplication.fresh(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.launch()
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["demoBanner"].waitForExistence(timeout: 5))
        app.openSession("demo-1")
        XCTAssertTrue(app.buttons["seeChanges"].waitForExistence(timeout: 5))
        app.buttons["seeChanges"].tap()
        XCTAssertTrue(line(app, "Line 11, export function windChill(").waitForExistence(timeout: 5))
        let file = app.buttons["file-0"]
        XCTAssertTrue(file.isHittable)
        XCTAssertLessThanOrEqual(file.frame.maxX, app.frame.width)
        let first = line(app, "Line 11"), changed = line(app, "Line 15, removed")
        XCTAssertGreaterThan(first.frame.height, 40, "the lines grow with the text, 15 points at the usual size")
        for _ in 0..<4 where !changed.isHittable { page(app).swipeUp(velocity: .slow) }
        XCTAssertGreaterThan(changed.frame.height, 40)
        XCTAssertGreaterThan(changed.frame.width, app.frame.width, "its words too: this line fits the screen at the usual size")
        XCTAssertTrue(FakeRemote.requests().isEmpty)
    }
}
