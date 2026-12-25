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
    static func control(_ path: String, body: [String: Any]? = nil) -> Data? {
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

    func waitForSessions() {
        XCTAssertTrue(descendants(matching: .any)["statusLine"].waitForExistence(timeout: 15), "the session list")
        XCTAssertTrue(buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-'")).firstMatch.waitForExistence(timeout: 15),
                      "the session list")
    }

    /// Opens a session, scrolling the list to it first (at large text sizes it may be off screen).
    func openSession(_ id: String) {
        let row = buttons["session-\(id)"]
        // The middle of the row, where the tap goes, has to be clear of the button over the list's end.
        let edge = buttons["newSession"]
        for i in 0..<10 where !(row.exists && row.isHittable && (!edge.exists || row.frame.midY < edge.frame.minY)) {
            // Up to the top first, then down the list.
            if i < 3 { collectionViews.firstMatch.swipeDown() } else { collectionViews.firstMatch.swipeUp() }
        }
        row.tap()
    }
}

@MainActor
func text(containing s: String, in app: XCUIApplication) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
}

/// Xcode's accessibility audit of what is on screen.
@MainActor
func auditAccessibility(_ app: XCUIApplication, _ screen: String) throws {
    try app.performAccessibilityAudit(for: [.contrast, .elementDetection, .hitRegion, .sufficientElementDescription, .textClipped, .trait, .dynamicType]) { issue in
        let e = issue.element
        // Findings that aren't faults: a navigation bar's text keeps its size in iOS (holding it shows it large),
        // and the audit measures an inline code chip against the page instead of its text; ContrastTests has the
        // real ratios.
        if issue.auditType == .dynamicType, let e, app.navigationBars.firstMatch.frame.contains(e.frame) { return true }
        // Behind a question, larger text moves the conversation out of what the audit can measure; the same rows are
        // measured in the conversation's own audit.
        if issue.auditType == .dynamicType, let e, app.askCard.exists,
           e.frame.maxY < app.descendants(matching: .any)["askHeading"].frame.minY { return true }
        // Likewise above a run of tools, which take two lines and more each then. RowTests measures the row by itself.
        if issue.auditType == .dynamicType, screen == "conversation", let e, e.label.hasPrefix("Thought for") { return true }
        // The banner over other screens stops growing two sizes early, to leave them room.
        // There can be one behind a sheet too.
        if issue.auditType == .dynamicType, let e,
           app.buttons.matching(identifier: "waitingBanner").allElementsBoundByIndex.contains(where: { $0.frame.contains(e.frame) }) { return true }
        if issue.auditType == .contrast, let e, e.label.contains("windChill()") { return true }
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
