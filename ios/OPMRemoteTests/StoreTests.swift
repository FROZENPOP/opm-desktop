import Foundation
import Testing
@testable import OPMRemote

/// What the App Store reads from the built app.
@Suite struct StoreTests {
    @Test func theAppSaysItNeedsNoPapersForEncryption() {
        #expect(Bundle.main.object(forInfoDictionaryKey: "ITSAppUsesNonExemptEncryption") as? Bool == false)
    }

    @Test func thePrivacyFileIsInTheApp() throws {
        let url = try #require(Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let file = try #require(try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
        #expect(file["NSPrivacyTracking"] as? Bool == false)
        #expect((file["NSPrivacyCollectedDataTypes"] as? [Any])?.isEmpty == true)
        let reasons = try #require(file["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
        #expect(reasons.compactMap { $0["NSPrivacyAccessedAPIType"] as? String }.sorted()
            == ["NSPrivacyAccessedAPICategorySystemBootTime", "NSPrivacyAccessedAPICategoryUserDefaults"])
    }
}
