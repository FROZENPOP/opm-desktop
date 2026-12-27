import SwiftUI
import Testing
@testable import OPMRemote

@MainActor
private final class FakeScanner: CodeScanner {
    var isSupported = true
    var access: CameraAccess
    /// As iOS has it: false until the camera was allowed.
    var isAvailable: Bool { access == .allowed && !busy }
    var busy = false
    var says = true
    var asked = 0

    init(_ access: CameraAccess) { self.access = access }

    func ask() async -> Bool {
        asked += 1
        access = says ? .allowed : .refused
        return says
    }

    func camera(isActive: Bool, onText: @escaping (String) -> Void, failed: @escaping () -> Void) -> AnyView { AnyView(EmptyView()) }
}

@MainActor
struct ScannerTests {
    /// A new iPhone: iOS says the scanner isn't available until somebody was asked.
    @Test func theFirstScanAsksAndThenScans() async {
        let scanner = FakeScanner(.notAsked)
        #expect(!scanner.isAvailable)
        #expect(await scanner.open() == .scanning)
        #expect(await scanner.open() == .scanning)
        #expect(scanner.asked == 1)
    }

    @Test func aNoIsSaidAndNotAskedAgainAndAYesInSettingsWorks() async {
        let scanner = FakeScanner(.notAsked)
        scanner.says = false
        #expect(await scanner.open() == .off)
        #expect(await scanner.open() == .off)
        #expect(scanner.asked == 1)
        scanner.access = .allowed
        #expect(await scanner.open() == .scanning)
    }

    @Test func aDeviceThatCantScanIsNeverAsked() async {
        let scanner = FakeScanner(.notAsked)
        scanner.isSupported = false
        #expect(await scanner.open() == .noCamera)
        #expect(scanner.asked == 0)
    }

    @Test func aCameraInUseIsAnotherThingThanOneThatIsOff() async {
        let scanner = FakeScanner(.allowed)
        scanner.busy = true
        #expect(await scanner.open() == .failed)
        scanner.busy = false
        #expect(await scanner.open() == .scanning)
        #expect(scanner.asked == 0)
    }
}
