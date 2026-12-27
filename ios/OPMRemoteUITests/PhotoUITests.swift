import XCTest

/// Photos: from the camera's stand-in and the phone's own library, in the box, in the conversation and at full size.
@MainActor
final class PhotoUITests: RemoteTestCase {
    private func paired(camera: String? = "works", extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication.fresh(extra: extra)
        app.launchEnvironment["OPM_CAMERA"] = camera
        app.launch()
        app.pair()
        app.waitForSessions()
        return app
    }

    /// s-3 with a model that takes photos.
    private func open(_ app: XCUIApplication, _ session: String = "s-3") {
        app.openSession(session)
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        FakeRemote.control("/model?session=\(session)&id=m-2")
        Thread.sleep(forTimeInterval: 0.5)
    }

    private func takePhoto(_ app: XCUIApplication, _ n: Int) {
        app.buttons["addPhoto"].tap()
        let camera = app.buttons["Take a photo"].firstMatch
        XCTAssertTrue(camera.waitForExistence(timeout: 3))
        camera.tap()
        let use = app.buttons["Use Photo"]
        XCTAssertTrue(use.waitForExistence(timeout: 5))
        use.tap()
        let tile = app.buttons["boxPhoto-\(n)"]
        XCTAssertTrue(tile.waitForExistence(timeout: 5))
        let ready = expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: tile)
        wait(for: [ready], timeout: 10)
    }

    private func photos(_ app: XCUIApplication) -> XCUIElementQuery { app.buttons.matching(identifier: "photo") }

    func testPhotosAreAddedTakenOutSentAndOpened() throws {
        let app = paired()
        open(app)
        takePhoto(app, 0)
        takePhoto(app, 1)
        XCTAssertTrue(app.buttons["send"].isEnabled, "photos alone can go")
        for id in ["addPhoto", "removePhoto-0", "send"] {
            XCTAssertGreaterThanOrEqual(app.buttons[id].frame.width, 44, id)
            XCTAssertGreaterThanOrEqual(app.buttons[id].frame.height, 44, id)
        }
        try auditAccessibility(app, "photos in the box")
        // Large, before it goes.
        app.buttons["boxPhoto-1"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["fullPhoto"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.navigationBars["Photo 2 of 2"].exists)
        app.buttons["closePhoto"].tap()
        XCTAssertTrue(app.buttons["removePhoto-0"].waitForExistence(timeout: 5))
        app.buttons["removePhoto-0"].tap()
        XCTAssertTrue(app.buttons["boxPhoto-1"].waitForNonExistence(timeout: 3))
        app.messageField.tap()
        app.messageField.typeText("What is this?")
        app.buttons["send"].tap()
        XCTAssertTrue(app.buttons["boxPhoto-0"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(photos(app).firstMatch.waitForExistence(timeout: 10), "in the conversation")
        let sent = FakeRemote.requests("send")
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual((sent[0]["images"] as? [Any])?.count, 1)
        // The answer moves it up under the banner: back to it, once the answer is there.
        XCTAssertTrue(waitGone(app.buttons["stop"], 20))
        let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 250, dy: app.buttons["waitingBanner"].frame.maxY + 20))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 60)), withVelocity: .default, thenHoldForDuration: 0.1)
        app.rest(photos(app).firstMatch)
        photos(app).firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["fullPhoto"].firstMatch.waitForExistence(timeout: 5))
        try auditAccessibility(app, "a photo at full size")
        app.buttons["closePhoto"].tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 5))
    }

    /// While one is open the conversation goes on under it, until the row the photo is in is far out of sight.
    func testAnOpenPhotoStaysOpen() {
        let app = paired()
        let file = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).pngData { UIColor.systemTeal.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 40, height: 30)) }
        FakeRemote.control("/image?id=chill-chart", body: ["mimeType": "image/png", "data": file.base64EncodedString()])
        FakeRemote.control("/put?session=s-3", body: [["op": "put", "item": ["id": "mine", "kind": "user", "text": "Look", "images": [["id": "chill-chart", "mimeType": "image/png"]]]]])
        open(app)
        // Not scrolled by hand: the conversation follows its end, away from the photo.
        XCTAssertTrue(photos(app).firstMatch.waitForExistence(timeout: 5))
        app.rest(photos(app).firstMatch)
        photos(app).firstMatch.tap()
        let photo = app.descendants(matching: .any)["fullPhoto"].firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 5))
        FakeRemote.control("/put?session=s-3", body: (0..<60).map { ["op": "put", "item": ["id": "n\($0)", "kind": "text", "markdown": String(repeating: "more words ", count: 60)]] })
        Thread.sleep(forTimeInterval: 5)
        XCTAssertTrue(photo.exists, "still open")
        app.buttons["closePhoto"].tap()
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 5))
    }

    /// iOS's own picker, which asks for nothing.
    func testTheLibraryNeedsNoPermission() {
        let app = paired(camera: nil)
        open(app)
        app.buttons["addPhoto"].tap()
        let image = app.scrollViews.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
        let picker = image.waitForExistence(timeout: 20) ? image : app.images.matching(NSPredicate(format: "label CONTAINS 'Photo'")).firstMatch
        XCTAssertTrue(picker.exists, "the picker's photos")
        XCTAssertFalse(XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch.exists, "nothing is asked")
        picker.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let add = app.buttons.matching(NSPredicate(format: "label IN {'Add', 'Done'}")).firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        XCTAssertTrue(app.buttons["boxPhoto-0"].waitForExistence(timeout: 10))
    }

    /// Pi asks while iOS's picker is open: it stays open, what is chosen stays, and the question comes after it.
    func testAQuestionWaitsForThePicker() {
        let app = paired(camera: nil)
        open(app)
        app.buttons["addPhoto"].tap()
        let image = app.scrollViews.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
        XCTAssertTrue(image.waitForExistence(timeout: 20))
        FakeRemote.control("/ask?session=s-3", body: FakeRemote.approval("p-1", "npm run build"))
        Thread.sleep(forTimeInterval: 2)
        XCTAssertTrue(image.exists, "the picker is still open")
        XCTAssertFalse(app.askCard.exists)
        image.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let add = app.buttons.matching(NSPredicate(format: "label IN {'Add', 'Done'}")).firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        app.waitForQuestion("npm run build")
        XCTAssertTrue(FakeRemote.answers().isEmpty)
        app.buttons["deny"].tap()
        XCTAssertTrue(app.buttons["boxPhoto-0"].waitForExistence(timeout: 10), "what was chosen is in the box")
        XCTAssertEqual(FakeRemote.answers(), ["p-1: Deny"])
    }

    /// The same with the camera, when the photo is taken and when it isn't.
    func testAQuestionWaitsForTheCamera() {
        let app = paired()
        open(app)
        for (i, button) in ["Cancel", "Use Photo"].enumerated() {
            app.buttons["addPhoto"].tap()
            app.buttons["Take a photo"].firstMatch.tap()
            XCTAssertTrue(app.buttons["Use Photo"].waitForExistence(timeout: 5))
            FakeRemote.control("/ask?session=s-3", body: FakeRemote.approval("c-\(i)", "npm run build"))
            Thread.sleep(forTimeInterval: 2)
            XCTAssertTrue(app.buttons["Use Photo"].isHittable, "the camera is still open")
            app.buttons[button].tap()
            app.waitForQuestion("npm run build")
            app.buttons["deny"].tap()
            XCTAssertTrue(app.messageField.waitForExistence(timeout: 5))
            XCTAssertEqual(app.buttons["boxPhoto-0"].waitForExistence(timeout: 2), i == 1, button)
        }
        XCTAssertEqual(FakeRemote.answers(), ["c-0: Deny", "c-1: Deny"])
    }

    func testAModelWithoutEyesSaysSo() {
        let app = paired()
        app.openSession("s-3")
        XCTAssertTrue(app.messageField.waitForExistence(timeout: 10))
        FakeRemote.control("/model?session=s-3&id=m-1")
        Thread.sleep(forTimeInterval: 0.5)
        app.buttons["addPhoto"].tap()
        let said = app.staticTexts["photoProblem"]
        XCTAssertTrue(said.waitForExistence(timeout: 3))
        XCTAssertEqual(said.label, "qwen3:8b can’t look at photos.")
        XCTAssertFalse(app.buttons["Take a photo"].exists)
        // Photos chosen before the model was changed stay, and hold the message back.
        FakeRemote.control("/model?session=s-3&id=m-2")
        XCTAssertTrue(said.waitForNonExistence(timeout: 5))
        takePhoto(app, 0)
        FakeRemote.control("/model?session=s-3&id=m-1")
        XCTAssertTrue(said.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["boxPhoto-0"].exists)
        XCTAssertFalse(app.buttons["send"].isEnabled)
    }

    func testARefusedCameraSaysHowToChangeIt() {
        let app = paired(camera: "refused")
        open(app)
        app.buttons["addPhoto"].tap()
        app.buttons["Take a photo"].firstMatch.tap()
        let alert = app.alerts["OPM Remote can’t use the camera"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        XCTAssertTrue(alert.buttons["Open Settings"].exists)
        alert.buttons["Cancel"].tap()
        XCTAssertTrue(app.messageField.exists)
    }

    func testAPhotoThatCouldNotBeLoadedIsTriedAgain() {
        let app = paired()
        open(app)
        takePhoto(app, 0)
        FakeRemote.control("/fail?t=image")
        app.buttons["send"].tap()
        let failed = app.buttons["photoFailed"].firstMatch
        XCTAssertTrue(failed.waitForExistence(timeout: 10))
        XCTAssertEqual(failed.label, "Your photo. Pi stopped responding. Try again in a moment.")
        failed.tap()
        XCTAssertTrue(photos(app).firstMatch.waitForExistence(timeout: 5))
    }

    /// Two, taken one after the other: the page that takes the second opens again, and both go with the first message.
    func testANewSessionStartsWithPhotos() {
        let app = paired()
        app.buttons["newSession"].tap()
        XCTAssertTrue(app.buttons["addPhoto"].waitForExistence(timeout: 10))
        app.buttons["model-m-2"].tap()
        takePhoto(app, 0)
        takePhoto(app, 1)
        XCTAssertTrue(app.buttons["boxPhoto-0"].exists)
        app.buttons["startSession"].tap()
        XCTAssertTrue(photos(app).firstMatch.waitForExistence(timeout: 15))
        XCTAssertEqual(photos(app).count, 2)
        XCTAssertEqual((FakeRemote.requests("send").first?["images"] as? [Any])?.count, 2)
    }

    func testTheDemoAndTheLargestText() throws {
        let app = XCUIApplication.fresh(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.launchEnvironment["OPM_CAMERA"] = "works"
        app.launch()
        app.buttons["tryDemo"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["demoBanner"].waitForExistence(timeout: 5))
        app.openSession("demo-5")
        XCTAssertTrue(app.buttons["addPhoto"].waitForExistence(timeout: 10))
        // It opens at its end; on the smallest phone the photo is further up at this size. The finger starts below the
        // banner of the demo's question, which covers most of the page there.
        for _ in 0..<15 where !photos(app).firstMatch.waitForExistence(timeout: 1) {
            let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 60, dy: app.buttons["waitingBanner"].firstMatch.frame.maxY + 15))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 150)))
        }
        XCTAssertTrue(photos(app).firstMatch.exists)
        takePhoto(app, 0)
        XCTAssertTrue(app.buttons["send"].isHittable)
        XCTAssertTrue(app.buttons["removePhoto-0"].isHittable)
        app.buttons["send"].tap()
        XCTAssertTrue(app.buttons["boxPhoto-0"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(FakeRemote.requests().isEmpty, "the demo never touched the network")
    }
}
