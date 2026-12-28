import XCTest

/// The fake remote-control server the scheme starts for tests (test/fake-remote, ports 47625 and 47626).
/// `TEST_RUNNER_FAKE_REMOTE_PORT` picks another one, so suites can run side by side; its control port is the next one.
enum FakeRemote {
    static let port = ProcessInfo.processInfo.environment["FAKE_REMOTE_PORT"].flatMap(Int.init) ?? 47625
    static let controlPort = port + 1
    static let code = code("fixture-code")

    static func code(_ secret: String, v: Int = 1, port: Int = FakeRemote.port, name: String = "Studio Mac") -> String {
        #"{"v":\#(v),"host":"127.0.0.1","port":\#(port),"name":"\#(name)","code":"\#(secret)"}"#
    }

    /// POSTs to the control port, with `body` as JSON, and waits for the answer.
    @discardableResult
    static func control(_ path: String, body: Any? = nil) -> Data? {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(controlPort)\(path)")!)
        request.httpMethod = ["/requests", "/asked"].contains(path) ? "GET" : "POST"
        if let body { request.httpBody = try? JSONSerialization.data(withJSONObject: body) }
        let done = XCTestExpectation(description: path)
        nonisolated(unsafe) var out: Data?
        URLSession.shared.dataTask(with: request) { data, _, _ in
            out = data
            done.fulfill()
        }.resume()
        _ = XCTWaiter.wait(for: [done], timeout: 10)
        return out
    }

    /// More words at the end of an item, as they stream in. It doesn't wait, and may be called from anywhere.
    nonisolated static func append(_ session: String, _ id: String, _ text: String) {
        let port = (ProcessInfo.processInfo.environment["FAKE_REMOTE_PORT"].flatMap(Int.init) ?? 47625) + 1
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/put?session=\(session)")!)
        request.httpMethod = "POST"
        request.httpBody = try? JSONSerialization.data(withJSONObject: [["op": "append", "id": id, "text": text]])
        URLSession.shared.dataTask(with: request).resume()
    }

    /// Every request the server got, newest last.
    static func requests() -> [[String: Any]] {
        guard let data = control("/requests"), let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
        return list
    }

    static func requests(_ t: String) -> [[String: Any]] {
        requests().filter { $0["t"] as? String == t }
    }

    /// The answers the phone sent, as "dialog: answer".
    static func answers() -> [String] {
        requests("answer").map { r in
            let a = r["answer"] as? [String: Any] ?? [:]
            let said = (a["value"] as? String) ?? (a["confirmed"] as? Bool).map { $0 ? "yes" : "no" } ?? "cancelled"
            return "\(r["dialog"] as? String ?? "?"): \(said)"
        }
    }

    /// Pi's permission question for a command, as the computer words it.
    static func approval(_ id: String, _ command: String, tool: String = "bash") -> [String: Any] {
        ["kind": "select", "id": id, "title": "Allow \(tool): \(command)", "options": ["Allow once", "Allow \(tool) for this session", "Deny"]]
    }
}

/// Tailscale on this phone, as far as the app can tell: off while a file is there that both can see.
struct TailscaleSwitch {
    let path = NSTemporaryDirectory() + "tailscale-off-\(UUID().uuidString)"

    func turn(off: Bool) {
        if off { FileManager.default.createFile(atPath: path, contents: nil) } else { try? FileManager.default.removeItem(atPath: path) }
    }
}

/// Every UI test starts with the phone upright and the fake server as new, whatever the last one left: a test that fails
/// stops where it is, without its own way back.
@MainActor
class RemoteTestCase: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        FakeRemote.control("/reset")
    }
}

extension XCUIApplication {
    static func fresh(offlineAfter: Double = 30, appearance: String? = nil, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["OPM_RESET"] = "1"
        app.launchEnvironment["OPM_OFFLINE_AFTER"] = String(offlineAfter)
        app.launchEnvironment["OPM_BACKOFF_MAX"] = "2"
        if let appearance { app.launchEnvironment["OPM_APPEARANCE"] = appearance }
        app.launchArguments += extra
        return app
    }

    /// Pastes a pairing code into the paste sheet and connects.
    func pair(code: String = FakeRemote.code) {
        buttons["pasteCode"].tap()
        let field = textFields["codeField"].firstMatch.exists ? textFields["codeField"].firstMatch : textViews["codeField"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(code)
        buttons["connectCode"].tap()
    }

    /// Launched, paired and showing its sessions.
    static func paired(offlineAfter: Double = 30, appearance: String? = nil, extra: [String] = [], code: String = FakeRemote.code) -> XCUIApplication {
        let app = fresh(offlineAfter: offlineAfter, appearance: appearance, extra: extra)
        app.launch()
        app.pair(code: code)
        app.waitForSessions()
        return app
    }

    var askCard: XCUIElement { descendants(matching: .any)["askCard"].firstMatch }
    var askCommand: XCUIElement { descendants(matching: .any)["askCommand"].firstMatch }

    /// Waits until the question on screen is about this, and has been there long enough to take a tap.
    func waitForQuestion(_ part: String, _ id: String = "askCommand", file: StaticString = #filePath, line: UInt = #line) {
        let shown = descendants(matching: .any).matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", id, part)).firstMatch
        XCTAssertTrue(shown.waitForExistence(timeout: 15), "the question about \(part)", file: file, line: line)
        Thread.sleep(forTimeInterval: 1.2)
    }

    /// Scrolls the question's card until the button can be tapped.
    func scrollCard(to id: String, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let button = buttons[id].firstMatch
        for _ in 0..<40 where !(button.exists && button.isHittable && button.frame.maxY < frame.maxY - 20) { askCard.swipeUp() }
        XCTAssertTrue(button.isHittable, id, file: file, line: line)
        Thread.sleep(forTimeInterval: 1.2)
        return button
    }

    /// Types, and waits until the keyboard is back: a test's typing counts as a hardware keyboard's, for which iOS slides
    /// its own away for a second. Tapping its keys, as people do, leaves it where it is.
    func type(_ text: String, into field: XCUIElement) {
        field.typeText(text)
        let keyboard = keyboards.firstMatch
        for _ in 0..<40 where !(keyboard.exists && keyboard.frame.maxY <= frame.maxY + 1) { Thread.sleep(forTimeInterval: 0.1) }
        Thread.sleep(forTimeInterval: 0.5)
    }

    var transcript: XCUIElement { scrollViews["transcript"] }
    var messageField: XCUIElement { textFields["messageField"].firstMatch.exists ? textFields["messageField"].firstMatch : textViews["messageField"].firstMatch }

    /// Pulls a session's row to the left by so many points, slowly enough that its buttons stay out.
    func swipeRow(_ id: String, by points: CGFloat = 200) {
        let row = buttons["session-\(id)"]
        XCTAssertTrue(row.waitForExistence(timeout: 5), id)
        let from = row.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -points, dy: 0)), withVelocity: .default, thenHoldForDuration: 0.1)
    }

    /// Across the whole row, which does its outermost action when it has one that may.
    func swipeRowFully(_ id: String) { swipeRow(id, by: frame.width * 0.76) }

    /// The buttons a row's swipe shows, from the left.
    func offered(_ id: String) -> [String] {
        swipeRow(id)
        Thread.sleep(forTimeInterval: 0.5)
        let row = buttons["session-\(id)"].frame
        let words = ["Archive", "Unarchive", "Delete", "Stop"].map { buttons[$0].firstMatch }
            .filter { $0.exists && $0.isHittable && $0.frame.midY > row.minY - 30 && $0.frame.midY < row.maxY + 30 }
            .sorted { $0.frame.minX < $1.frame.minX }.map(\.label)
        return words
    }

    /// The words in a row's long-press menu, from the top; it stays open.
    func menu(_ id: String) -> [String] {
        buttons["session-\(id)"].press(forDuration: 1.0)
        return menuWords()
    }

    func menuWords() -> [String] {
        _ = buttons["menu-rename"].firstMatch.waitForExistence(timeout: 3)
        return buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'menu-'")).allElementsBoundByIndex
            .sorted { $0.frame.minY < $1.frame.minY }.map(\.label)
    }

    func closeMenu() {
        coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        _ = waitGone(buttons["menu-rename"].firstMatch, 3)
    }

    /// A finger in from the right edge, in the middle of `y`'s row, and off again.
    func pullIn(_ points: CGFloat, from inset: CGFloat = 1, y: CGFloat? = nil, velocity: XCUIGestureVelocity = .default, hold: TimeInterval = 0.1) {
        let window = windows.firstMatch
        let start = window.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: window.frame.width - inset, dy: y ?? window.frame.height / 2))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: -points, dy: 0)), withVelocity: velocity, thenHoldForDuration: hold)
    }

    func waitForSessions() {
        XCTAssertTrue(descendants(matching: .any)["statusLine"].waitForExistence(timeout: 15), "the session list")
        XCTAssertTrue(buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-'")).firstMatch.waitForExistence(timeout: 15),
                      "the session list")
    }

    /// Down the list by less than a row at the largest text, from a place that no button or bar covers.
    func stepDown() {
        let from = collectionViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.48))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -130)), withVelocity: .default, thenHoldForDuration: 0.1)
    }

    /// Moves a page with the finger on a part of it that can be seen: `swipeDown()` starts in the middle of the whole
    /// page, which on a small phone may be under the banner.
    func drag(from y: CGFloat, by dy: CGFloat) {
        let from = coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.width / 2, dy: y))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: dy)), withVelocity: .default, thenHoldForDuration: 0.1)
    }

    /// Back up it, by less, so that a row that went under the banner isn't passed again.
    func stepUp() {
        let from = collectionViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.48))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 70)), withVelocity: .default, thenHoldForDuration: 0.1)
    }

    /// Down the list with a flick, from the same place.
    func flingDown() {
        let from = collectionViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.48))
        from.press(forDuration: 0, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -130)), withVelocity: .fast, thenHoldForDuration: 0)
    }

    /// Opens a session, scrolling the list to it first (at large text sizes it may be off screen).
    func openSession(_ id: String) {
        reach(buttons["session-\(id)"])
        buttons["session-\(id)"].tap()
    }

    /// Opens the archived sessions; on a small screen their row starts out under the button.
    func openArchived() {
        reach(buttons["archived"])
        buttons["archived"].tap()
    }

    /// Scrolls the list until a row can be tapped or swiped, and has come to rest.
    func reach(_ row: XCUIElement) {
        // The middle of the row, where the tap goes, has to be clear of the button over the list's end and of the
        // banner over its beginning.
        let edge = buttons["newSession"], banner = buttons["waitingBanner"].firstMatch
        func low() -> Bool { row.exists && edge.exists && row.frame.midY > edge.frame.minY - 24 }
        func high() -> Bool { row.exists && banner.exists && row.frame.midY < banner.frame.maxY + 12 }
        func clear() -> Bool { row.exists && row.isHittable && !low() && !high() }
        for i in 0..<24 {
            if clear() {
                rest(row)
                if clear() { return } // it may have glided on
            }
            // Up to the top first, then down the list.
            if high() { stepUp() } else if i < 3, !low() { collectionViews.firstMatch.swipeDown() } else { stepDown() }
        }
    }

    /// Waits until a list or page has come to rest: before that, something else would be there by the time of the tap.
    func rest(_ e: XCUIElement) {
        for _ in 0..<10 { let y = e.frame.minY; Thread.sleep(forTimeInterval: 0.15); if e.frame.minY == y { break } }
    }
}

@MainActor
func text(containing s: String, in app: XCUIApplication) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
}

/// Xcode's accessibility audit of what is on screen.
@MainActor
func auditAccessibility(_ app: XCUIApplication, _ screen: String) throws {
    // Colours, fonts and what VoiceOver is told are the same on every phone. On a small one the audit measures them on text
    // that floating buttons cover or that larger text pushed off the page, so they are checked where the page fits.
    let fits = app.frame.height > 850
    let checks: XCUIAccessibilityAuditType = [.hitRegion, .sufficientElementDescription, .textClipped, .trait]
    try app.performAccessibilityAudit(for: fits ? checks.union([.contrast, .elementDetection, .dynamicType]) : checks) { issue in
        let e = issue.element
        // Findings that aren't faults: a navigation bar's text keeps its size in iOS (holding it shows it large),
        // and the audit measures an inline code chip against the page instead of its text; ContrastTests has the
        // real ratios.
        if issue.auditType == .dynamicType, let e, app.navigationBars.firstMatch.exists, app.navigationBars.firstMatch.frame.contains(e.frame) { return true }
        // The last row of a list is out of sight at the larger sizes; testNothingIsCutAtTheLargestText looks at it there.
        if issue.auditType == .dynamicType, let e, app.buttons["archived"].exists, app.buttons["archived"].frame.contains(e.frame) { return true }
        // The bar with Undo and the strip under a page's header stop two sizes early too, for the same reason.
        if issue.auditType == .dynamicType, let e, ["undo", "listNote", "stripTryAgain", "outStrip", "archivedFooter"].contains(e.identifier) { return true }
        if issue.auditType == .dynamicType, let e, app.buttons["stripTryAgain"].exists, abs(app.buttons["stripTryAgain"].frame.midY - e.frame.midY) < 24 { return true }
        // What is above the last group of subagents, which fills the screen then: testFourSubagentsScrollAtTheLargestText has the rows.
        if issue.auditType == .dynamicType, let e, let last = app.descendants(matching: .any).matching(identifier: "subagents").allElementsBoundByIndex.last,
           e.frame.maxY <= last.frame.minY + 1 { return true }
        // A subagent's second line is one line by design at the usual sizes; its page has the whole of it.
        if issue.auditType == .textClipped, let e,
           app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'subagent-'")).allElementsBoundByIndex.contains(where: { $0.frame.contains(e.frame) }) { return true }
        // On a small phone it sometimes doesn't say which line it means.
        if issue.auditType == .textClipped, !fits, e == nil, app.descendants(matching: .any)["subagents"].firstMatch.exists { return true }
        // The app's blue on iOS's own glass button, measured through the glass. ContrastTests has it on the page and on white.
        if issue.auditType == .contrast, let e, ["Cancel", "Done"].contains(e.label), app.navigationBars.firstMatch.frame.contains(e.frame) { return true }
        // It takes a word with a full stop for something no person wrote. The note under a stopped run says just that.
        if issue.auditType == .sufficientElementDescription, e?.label == "Stopped." { return true }
        // Behind a question, larger text moves the conversation out of what the audit can measure; the same rows are
        // measured in the conversation's own audit.
        if issue.auditType == .dynamicType, let e, app.askCard.exists,
           e.frame.maxY < app.descendants(matching: .any)["askHeading"].frame.minY { return true }
        // Likewise everything above the answer, which fills the page then. RowTests measures the row by itself.
        if issue.auditType == .dynamicType, screen == "conversation", let e,
           e.frame.maxY < text(containing: "The formula only holds", in: app).frame.minY { return true }
        // The banner over other screens stops growing two sizes early, to leave them room.
        // There can be one behind a sheet too.
        if issue.auditType == .dynamicType, let e,
           app.buttons.matching(identifier: "waitingBanner").allElementsBoundByIndex.contains(where: { $0.frame.contains(e.frame) }) { return true }
        if issue.auditType == .contrast, let e, e.label.contains("windChill()") || e.label.contains("src/import.ts") || e.label.contains("src/exif.ts") { return true }
        // The box while someone speaks stops growing two sizes early, so that its buttons fit the smallest phone.
        if issue.auditType == .dynamicType, screen == "dictation", let e, app.descendants(matching: .any)["dictation"].firstMatch.frame.contains(e.frame) { return true }
        // Many words scroll in it, the last ones in sight.
        if issue.auditType == .textClipped, screen == "dictation", e?.identifier == "dictatedText" { return true }
        // From the fourth line on, larger text pushes a file's lines off the page: testTheDemoAtTheLargestText measures them.
        if issue.auditType == .dynamicType, screen == "changes", let e,
           e.frame.minY >= text(containing: "Line 14, )", in: app).frame.minY - 1 { return true }
        // The last section of Settings likewise: AboutUITests.testNothingIsCutAtTheLargestText measures its rows.
        if issue.auditType == .dynamicType, screen == "settings", let e, e.frame.minY >= app.staticTexts["About"].frame.minY { return true }
        // The same for all of them, below the note that a refresh failed; and that stops growing two sizes early.
        if issue.auditType == .dynamicType, screen == "changes that may be old" { return true }
        // A page's title is one line between two buttons, shortened where it must be; held, or read out, it is whole.
        if issue.auditType == .textClipped, let e, app.navigationBars.allElementsBoundByIndex.contains(where: { $0.frame.contains(e.frame) }) { return true }
        // A changed line's sign, one thin stroke in the line's own colours, which ContrastTests measures.
        if issue.auditType == .contrast, let e, ["+", "−"].contains(e.label) { return true }
        // Likewise the session's title in the question card, now and then: thin text in the page's main colour on the
        // card's, more than 11:1.
        if issue.auditType == .contrast, let e, app.askCard.exists, e.label.hasPrefix("“"), e.label.hasSuffix("”") { return true }
        // Rows passing under the system's own glass bars are dimmed by them; the audit sometimes names no element.
        if issue.auditType == .contrast, screen == "a closed session" {
            let bottom = app.buttons["newSession"].frame
            if e.map({ $0.frame.maxY > bottom.minY - 20 }) ?? true { return true }
        }
        // Report, with the screen, and fail on it.
        XCTFail("\(screen): \(issue.auditType) – \(issue.compactDescription) – \(e.map { "\($0.elementType.rawValue) “\($0.label)” id=\($0.identifier) \($0.frame)" } ?? "no element")")
        return true
    }
}
