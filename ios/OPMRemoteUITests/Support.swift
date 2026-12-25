import XCTest

/// The fake remote-control server the scheme starts for tests (test/fake-remote, ports 47625 and 47626).
/// `TEST_RUNNER_FAKE_REMOTE_PORT` picks another one, so suites can run side by side; its control port is the next one.
enum FakeRemote {
    static let port = ProcessInfo.processInfo.environment["FAKE_REMOTE_PORT"].flatMap(Int.init) ?? 47625
    static let controlPort = port + 1
    static let code = code("fixture-code")

    static func code(_ secret: String, v: Int = 1, port: Int = FakeRemote.port) -> String {
        #"{"v":\#(v),"host":"127.0.0.1","port":\#(port),"name":"Studio Mac","code":"\#(secret)"}"#
    }

    /// POSTs to the control port and waits for the answer.
    @discardableResult
    static func control(_ path: String) -> Data? {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(controlPort)\(path)")!)
        request.httpMethod = path == "/requests" ? "GET" : "POST"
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

    func waitForSessions() {
        XCTAssertTrue(descendants(matching: .any)["statusLine"].waitForExistence(timeout: 15), "the session list")
        XCTAssertTrue(buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session-'")).firstMatch.waitForExistence(timeout: 15),
                      "the session list")
    }

    /// Opens a session, scrolling the list to it first (at large text sizes it may be off screen).
    func openSession(_ id: String) {
        let row = buttons["session-\(id)"]
        for i in 0..<10 where !(row.exists && row.isHittable) {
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
