import XCTest

/// The fake remote-control server the scheme starts for tests (test/fake-remote, ports 47625 and 47626).
enum FakeRemote {
    static let port = 47625
    static let controlPort = 47626
    static let code = #"{"v":1,"host":"127.0.0.1","port":47625,"name":"Studio Mac","code":"fixture-code"}"#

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
        XCTAssertTrue(staticTexts["Fix the wind chill formula"].waitForExistence(timeout: 15), "the session list")
    }
}

@MainActor
func text(containing s: String, in app: XCUIApplication) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
}
