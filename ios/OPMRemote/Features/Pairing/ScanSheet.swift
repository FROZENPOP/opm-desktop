import SwiftUI
import VisionKit

/// Reads QR codes with the camera. The only thing the rest of pairing needs from it is the code's text, so everything
/// after it is tested without a camera (the simulator has none).
protocol CodeScanner {
    /// The camera can read codes on this device.
    @MainActor var isAvailable: Bool { get }
}

struct CameraScanner: CodeScanner {
    @MainActor var isAvailable: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }
}

struct ScanSheet: View {
    var scanner: CodeScanner = CameraScanner()
    var onCode: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var showPaste = false

    var body: some View {
        NavigationStack {
            Group {
                if scanner.isAvailable {
                    QRCamera { text in
                        // Only a pairing code ends the scan; another QR code is ignored.
                        if PairingCode.parse(text) != nil { onCode(text) }
                    }
                    .ignoresSafeArea(edges: .bottom)
                    .accessibilityLabel("Camera. Point it at the code in OPM Desktop.")
                } else {
                    ContentUnavailableView {
                        Label("No camera here", systemImage: "camera")
                    } description: {
                        Text("This device can’t scan codes. Copy the code in OPM Desktop and paste it instead.")
                    } actions: {
                        Button("Paste a code") { showPaste = true }
                            .buttonStyle(WideButtonStyle(primary: true))
                    }
                }
            }
            .background(Palette.bg)
            .navigationTitle("Scan the code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .sheet(isPresented: $showPaste) {
                PasteSheet { text in
                    showPaste = false
                    onCode(text)
                }
            }
        }
    }
}

private struct QRCamera: UIViewControllerRepresentable {
    var onText: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
                                           isHighlightingEnabled: true)
        vc.delegate = context.coordinator
        try? vc.startScanning()
        return vc
    }

    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onText: onText) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onText: (String) -> Void
        init(onText: @escaping (String) -> Void) { self.onText = onText }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in items {
                if case .barcode(let code) = item, let text = code.payloadStringValue { onText(text) }
            }
        }
    }
}
