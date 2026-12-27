import AVFoundation
import SwiftUI
import VisionKit

/// Whether the camera may be used, as iOS has it now.
enum CameraAccess: Sendable { case notAsked, allowed, refused }

/// Reads QR codes with the camera. The only thing the rest of pairing needs from it is the code's text, so everything
/// around it is tested without a camera (the simulator has none).
@MainActor
protocol CodeScanner {
    /// The device can read codes at all.
    var isSupported: Bool { get }
    var access: CameraAccess { get }
    /// iOS's question. Only its first time shows it.
    func ask() async -> Bool
    /// Nothing holds the camera back now. iOS says no to this as long as it wasn't allowed, so it is asked last.
    var isAvailable: Bool { get }
    /// What the camera sees. `failed` when it can't start, or stops by itself.
    func camera(isActive: Bool, onText: @escaping (String) -> Void, failed: @escaping () -> Void) -> AnyView
}

enum ScanState { case opening, scanning, noCamera, off, failed }

extension CodeScanner {
    /// What the sheet can show now, after asking for the camera when nobody has yet.
    func open() async -> ScanState {
        guard isSupported else { return .noCamera }
        switch access {
        case .refused: return .off
        case .notAsked: guard await ask() else { return .off }
        case .allowed: break
        }
        return isAvailable ? .scanning : .failed
    }
}

struct CameraScanner: CodeScanner {
    var isSupported: Bool { DataScannerViewController.isSupported }
    var isAvailable: Bool { DataScannerViewController.isAvailable }

    var access: CameraAccess {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: .allowed
        case .notDetermined: .notAsked
        default: .refused
        }
    }

    func ask() async -> Bool { await AVCaptureDevice.requestAccess(for: .video) }

    func camera(isActive: Bool, onText: @escaping (String) -> Void, failed: @escaping () -> Void) -> AnyView {
        AnyView(QRCamera(isActive: isActive, onText: onText, failed: failed))
    }
}

struct ScanSheet: View {
    var scanner: any CodeScanner = ScanSheet.usual
    var onCode: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var state = ScanState.opening
    /// Each is one look at what the camera can do.
    @State private var look = 0
    @State private var showPaste = false

    static var usual: any CodeScanner {
        #if DEBUG
        if let kind = StandInScanner.kind { return StandInScanner(kind) }
        #endif
        return CameraScanner()
    }

    var body: some View {
        NavigationStack {
            Group {
                switch state {
                case .opening:
                    Color.clear
                case .scanning:
                    scanner.camera(isActive: phase == .active) { text in
                        // Only a pairing code ends the scan; another QR code is ignored.
                        if PairingCode.parse(text) != nil { onCode(text) }
                    } failed: {
                        state = .failed
                    }
                    .ignoresSafeArea(edges: .bottom)
                    .accessibilityLabel("Camera. Point it at the code in OPM Desktop.")
                case .noCamera:
                    page("No camera here", icon: "camera",
                         "This device can’t scan codes. Copy the code in OPM Desktop and paste it instead.")
                case .off:
                    page("The camera is off", icon: "camera",
                         "OPM Remote needs it to scan the code. Turn on Camera in the Settings app, or copy the code in OPM Desktop and paste it.") {
                        Button("Open Settings") {
                            // Not through the app's own link rule, which lets out web links only.
                            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                        }
                        .accessibilityIdentifier("openSettings")
                    }
                case .failed:
                    page("The camera didn’t start", icon: "exclamationmark.circle",
                         "Another app may be using it. Try again, or copy the code in OPM Desktop and paste it.") {
                        Button("Try again") { look += 1 }
                            .accessibilityIdentifier("scanAgain")
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.bg)
            .navigationTitle("Scan the code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .task(id: look) {
                let now = await scanner.open()
                if !Task.isCancelled { state = now }
            }
            // Back from the Settings app, or from the app that had the camera.
            .onChange(of: phase) { _, phase in
                if phase == .active, state == .off || state == .failed { look += 1 }
            }
            .sheet(isPresented: $showPaste) {
                PasteSheet { text in
                    showPaste = false
                    onCode(text)
                }
            }
        }
    }

    /// Why there is nothing to scan with, what helps, and the other way to pair.
    private func page(_ title: LocalizedStringKey, icon: String, _ said: LocalizedStringKey,
                      @ViewBuilder first: () -> some View = { EmptyView() }) -> some View {
        let first = first()
        let alone = first is EmptyView
        return ScrollView { words(title, icon, said) }
            .scrollBounceBehavior(.basedOnSize)
            .defaultScrollAnchor(.center, for: .alignment)
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 10) {
                    first.buttonStyle(WideButtonStyle(primary: true))
                    Button("Paste a code") { showPaste = true }
                        .buttonStyle(WideButtonStyle(primary: alone))
                        .accessibilityIdentifier("pasteInstead")
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
                .multilineTextAlignment(.center)
                .background(Palette.bg)
            }
    }

    private func words(_ title: LocalizedStringKey, _ icon: String, _ said: LocalizedStringKey) -> some View {
        VStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 40))
                .foregroundStyle(Palette.muted)
                .accessibilityHidden(true)
            Text(title)
                .font(.title2.bold())
                .foregroundStyle(Palette.text)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("scanProblem")
            Text(said)
                .font(.body)
                .foregroundStyle(Palette.muted)
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .padding(24)
        .frame(maxWidth: .infinity)
    }
}

private struct QRCamera: UIViewControllerRepresentable {
    let isActive: Bool
    let onText: (String) -> Void
    let failed: () -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
                                           isHighlightingEnabled: true)
        vc.delegate = context.coordinator
        return vc
    }

    /// Also after the app was away, which can have stopped it.
    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {
        context.coordinator.camera = self
        guard isActive, !vc.isScanning else { return }
        do { try vc.startScanning() } catch {
            Log.info("the camera didn't start")
            Task { failed() } // not while the view is being drawn
        }
    }

    static func dismantleUIViewController(_ vc: DataScannerViewController, coordinator: Coordinator) { vc.stopScanning() }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var camera: QRCamera
        init(_ camera: QRCamera) { self.camera = camera }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in items {
                if case .barcode(let code) = item, let text = code.payloadStringValue { camera.onText(text) }
            }
        }

        func dataScanner(_ scanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            Log.info("the camera stopped")
            camera.failed()
        }
    }
}

#if DEBUG
/// A camera for the UI tests: the simulator has none.
@MainActor
final class StandInScanner: CodeScanner {
    /// `allowed` (nobody was asked yet, and says yes), `refused` (until the app was away once, as in the Settings app) or
    /// `broken` (allowed, and doesn't start the first time).
    static let kind = ProcessInfo.processInfo.environment["OPM_SCANNER"]

    private let kind: String
    private static var starts = 0
    private static var asked = false
    private static var wasAway = false

    init(_ kind: String) {
        self.kind = kind
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { Self.wasAway = true }
        }
    }

    let isSupported = true
    var isAvailable: Bool { access == .allowed }
    var access: CameraAccess {
        switch kind {
        case "refused": Self.wasAway ? .allowed : .refused
        case "allowed": Self.asked ? .allowed : .notAsked
        default: .allowed
        }
    }

    func ask() async -> Bool {
        Self.asked = true
        return true
    }

    func camera(isActive: Bool, onText: @escaping (String) -> Void, failed: @escaping () -> Void) -> AnyView {
        Self.starts += 1
        if kind == "broken", Self.starts == 1 { Task { failed() } }
        return AnyView(Button("Stand-in camera") {
            onText("https://example.com") // not a pairing code: nothing happens
            onText(ProcessInfo.processInfo.environment["OPM_SCANNED"] ?? "")
        }.frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityIdentifier("standInCamera"))
    }
}
#endif
