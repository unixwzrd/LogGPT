import XCTest
import StoreKitTest
import UIKit
import UIKit

@MainActor
final class MobileUITests: XCTestCase {
    func testSetupScreenLaunches() throws {
        let app = XCUIApplication()
        app.launch()

        XCTAssertTrue(app.navigationBars["LogGPT"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Safari"].exists)
        XCTAssertTrue(app.staticTexts["LogGPT Plus"].exists)
    }

    func testIPadLandscapeSetup() throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("iPad layout test") }
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.navigationBars["LogGPT"].waitForExistence(timeout: 10))
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        XCTAssertTrue(app.staticTexts["Safari"].exists)
        XCTAssertTrue(app.staticTexts["LogGPT Plus"].exists)
    }

    func testFilesPickerCancellationKeepsExportAvailable() throws {
        let app = XCUIApplication()
        app.launch()

        let readySection = app.staticTexts["Ready to save"]
        XCTAssertTrue(readySection.waitForExistence(timeout: 10),
                      "The simulator must have a sealed export seeded in the LogGPT App Group.")
        app.buttons["Save to Files"].tap()
        let localFilesRoot = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] %@", "On My i"))
            .firstMatch
        XCTAssertTrue(localFilesRoot.waitForExistence(timeout: 10),
                      "The Files picker should open at On My iPhone or On My iPad.")

        let cancelButton = app.buttons.matching(identifier: "Cancel")
            .allElementsBoundByIndex.first(where: \.isHittable)
        XCTAssertNotNil(cancelButton, "The Files picker should provide a hittable Cancel button.")
        cancelButton?.tap()

        XCTAssertTrue(readySection.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Save to Files"].exists,
                      "Cancelling the picker must leave the staged export available for retry.")

        app.buttons["Save to Files"].tap()
        XCTAssertTrue(localFilesRoot.waitForExistence(timeout: 10))
        XCTAssertTrue(localFilesRoot.label.localizedCaseInsensitiveContains("On My i"),
                      "The export should be directed to the visible On My iPhone/iPad Files location.")
        NSLog("Files destination before save: %@", localFilesRoot.debugDescription)
        attachScreenshot(of: app, named: "Files picker before save")
        let saveButton = app.buttons.matching(identifier: "Save")
            .allElementsBoundByIndex.first(where: \.isHittable)
        XCTAssertNotNil(saveButton, "The Files picker should provide a Save button at the local device root.")
        if let saveButton {
            XCTAssertTrue(saveButton.isEnabled, "Save should be enabled at the local device destination.")
            NSLog("Files Save button before tap: %@", saveButton.debugDescription)
        }
        saveButton?.tap()
        attachScreenshot(of: app, named: "Files picker after save tap")

        let saveToFilesButton = app.buttons["Save to Files"]
        let saved = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"),
                                              object: saveToFilesButton)
        XCTAssertEqual(XCTWaiter.wait(for: [saved], timeout: 15), .completed,
                       "Saving to Files should finish and clear the sealed staged export.")
    }

    func testSafariSavesStagedExportWithoutLaunchingLogGPT() throws {
        // Seed a sealed export and open its ready dialog or a ChatGPT URL first.
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.activate()
        let choose = safari.webViews.buttons["Choose Location"].firstMatch
        if choose.exists {
            choose.tap()
        } else {
            let share = safari.buttons["ShareButton"]
            if !share.isHittable {
                // iPhone Safari puts Share behind the compact page controls.
                safari.coordinate(withNormalizedOffset: CGVector(dx: 0.285, dy: 0.933)).tap()
            }
            guard share.waitForExistence(timeout: 10) else {
                XCTFail("Safari did not show the Share control.")
                return
            }
            share.tap()
        }

        let action = safari.descendants(matching: .any).matching(identifier: "Save LogGPT to Files").firstMatch
        let viewMore = safari.descendants(matching: .any).matching(identifier: "View More").firstMatch
        if viewMore.waitForExistence(timeout: 5), viewMore.isHittable {
            viewMore.tap()
        } else if UIDevice.current.userInterfaceIdiom == .phone, !action.exists {
            safari.coordinate(withNormalizedOffset: CGVector(dx: 0.825, dy: 0.89)).tap()
        }
        if UIDevice.current.userInterfaceIdiom == .phone {
            let lower = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.86))
            let upper = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.60))
            lower.press(forDuration: 0.1, thenDragTo: upper)
        }
        guard action.waitForExistence(timeout: 10) else {
            XCTFail("The Share menu did not show Save LogGPT to Files.")
            return
        }
        action.tap()
        let save = safari.buttons["Save"].firstMatch
        guard save.waitForExistence(timeout: 15) else {
            XCTFail("Safari did not show the Files Save picker.")
            return
        }

        let cancel = safari.buttons["Cancel"].firstMatch
        let retry = safari.buttons["Save to Files…"].firstMatch
        if cancel.isHittable {
            cancel.tap()
            XCTAssertTrue(retry.waitForExistence(timeout: 10))
            retry.tap()
            XCTAssertTrue(save.waitForExistence(timeout: 10))
        }
        let filename = safari.textFields.matching(NSPredicate(format: "value CONTAINS %@", "simulator-fixture")).firstMatch
        XCTAssertTrue(filename.waitForExistence(timeout: 5), "Files should offer an editable export filename.")
        attachScreenshot(of: safari, named: "Files Save picker in Safari")
        XCTAssertTrue(save.isEnabled, "The chosen folder should be writable.")
        save.tap()
        let keepBoth = safari.buttons["Keep Both"].firstMatch
        if keepBoth.waitForExistence(timeout: 3) { keepBoth.tap() }
        XCTAssertTrue(save.waitForNonExistence(timeout: 15), "Saving should dismiss the Files picker.")
        XCTAssertFalse(retry.exists, "Saving should dismiss the action.")
        XCTAssertEqual(safari.state, .runningForeground)
        XCTAssertNotEqual(XCUIApplication().state, .runningForeground)
    }

    func testSafariSavesToRememberedFolderWithoutShare() throws {
        // Seed a sealed export and open the ready dialog with a remembered folder.
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.activate()
        let save = safari.webViews.buttons["Save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        XCTAssertTrue(safari.webViews.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "LogGPT Export QA")
        ).firstMatch.exists)
        save.tap()
        XCTAssertTrue(safari.webViews.staticTexts["Export saved"].waitForExistence(timeout: 20))
        XCTAssertFalse(safari.descendants(matching: .any).matching(identifier: "Save LogGPT to Files").firstMatch.exists)
        XCTAssertEqual(safari.state, .runningForeground)
    }

    private func attachScreenshot(of app: XCUIApplication, named name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testPlusPurchaseAndRestoreWithLocalStoreKit() async throws {
        let configuration = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "Configuration", withExtension: "storekit")
        )
        let session = try SKTestSession(contentsOf: configuration)
        session.disableDialogs = true
        session.clearTransactions()
        defer { session.resetToDefaultState() }

        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.staticTexts["Export attachments in a single .lgpt archive"]
            .waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Use Plus Home Screen Icon"].exists)

        if #available(iOS 17.0, *) {
            try await session.buyProduct(identifier: "ai.unixwzrd.LogGPT.plus.upgrade")
        } else {
            try session.buyProduct(productIdentifier: "ai.unixwzrd.LogGPT.plus.upgrade")
        }
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts["Plus is unlocked"].waitForExistence(timeout: 10))

        app.buttons["Restore purchases"].tap()
        XCTAssertTrue(app.staticTexts["LogGPT Plus has been restored."]
            .waitForExistence(timeout: 10))
    }

    func testPlusHomeScreenIcon() throws {
        let app = XCUIApplication()
        app.launch()
        guard app.staticTexts["Plus is unlocked"].waitForExistence(timeout: 10) else {
            throw XCTSkip("This test requires a simulator with Plus unlocked.")
        }
        let plusIcon = app.buttons["Use Plus Home Screen Icon"]
        let standardIcon = app.buttons["Use Standard Home Screen Icon"]
        if standardIcon.exists {
            tapIconChange(standardIcon, in: app)
        }

        XCTAssertTrue(plusIcon.waitForExistence(timeout: 8))
        tapIconChange(plusIcon, in: app)
        XCTAssertTrue(standardIcon.waitForExistence(timeout: 8))

        app.terminate()
        app.launch()
        XCTAssertTrue(standardIcon.waitForExistence(timeout: 8))
        tapIconChange(standardIcon, in: app)
        XCTAssertTrue(plusIcon.waitForExistence(timeout: 8))
    }

    private func tapIconChange(_ button: XCUIElement, in app: XCUIApplication) {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        // The system presents the confirmation and may keep the app from reaching idle.
        let position = button.frame
        springboard.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: position.midX, dy: position.midY)).tap()
        let springboardAlert = springboard.alerts.firstMatch
        if springboardAlert.waitForExistence(timeout: 4) {
            springboardAlert.buttons["OK"].tap()
        } else if app.alerts.firstMatch.exists {
            XCTAssertFalse(app.alerts["Couldn’t change the Home Screen icon"].exists)
            app.alerts.firstMatch.buttons["OK"].tap()
        }
    }
}
