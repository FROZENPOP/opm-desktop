import AVFoundation
import SwiftUI

/// The camera, behind a few functions: the simulator has none, so there a stand-in takes its place in tests.
@MainActor
enum Camera {
    #if DEBUG
    /// `works`, `refused` or `large` (a photo of tens of megabytes), for the UI tests.
    fileprivate static let standIn = ProcessInfo.processInfo.environment["OPM_CAMERA"]
    #endif

    static var isThere: Bool {
        #if DEBUG
        if standIn != nil { return true }
        #endif
        return UIImagePickerController.isSourceTypeAvailable(.camera)
    }

    /// Asks the first time; false once it was refused.
    static func mayUse() async -> Bool {
        #if DEBUG
        if let standIn { return standIn != "refused" }
        #endif
        return switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: true
        case .notDetermined: await AVCaptureDevice.requestAccess(for: .video)
        default: false
        }
    }

    /// Nil when it was cancelled.
    @ViewBuilder
    static func view(_ done: @escaping (PhotoSource?) -> Void) -> some View {
        #if DEBUG
        if standIn != nil { StandInCamera(done: done) } else { CameraPicker(done: done) }
        #else
        CameraPicker(done: done)
        #endif
    }
}

/// iOS's own camera page, with its retake and use.
private struct CameraPicker: UIViewControllerRepresentable {
    let done: (PhotoSource?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (PhotoSource?) -> Void
        init(done: @escaping (PhotoSource?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            guard let image = info[.originalImage] as? UIImage else { return done(nil) }
            done {
                guard let data = image.jpegData(compressionQuality: 0.95) else { throw PhotoMaker.Unreadable() }
                return data
            }
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

#if DEBUG
private struct StandInCamera: View {
    let done: (PhotoSource?) -> Void

    var body: some View {
        VStack(spacing: 20) {
            Text("Stand-in camera")
            Button("Use Photo") {
                // Held upright, as phones save it: the sensor's picture lies on its side, and says so.
                let format = UIGraphicsImageRendererFormat()
                format.scale = 1
                let lying = UIGraphicsImageRenderer(size: CGSize(width: 2400, height: 1800), format: format).image { c in
                    UIColor.systemTeal.setFill()
                    c.fill(CGRect(x: 0, y: 0, width: 2400, height: 1800))
                    UIColor.systemOrange.setFill()
                    c.fill(CGRect(x: 0, y: 0, width: 600, height: 1800))
                }
                let photo = UIImage(cgImage: lying.cgImage!, scale: 1, orientation: .right)
                done { photo.jpegData(compressionQuality: 0.95) ?? Data() }
            }
            if Camera.standIn == "large" {
                Button("Use large photo") { done { Self.large() } }
            }
            Button("Cancel") { done(nil) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.bg)
    }

    /// 48 megapixels of noise, the most a JPEG can weigh.
    nonisolated private static func large() -> Data {
        let w = 8064, h = 6048
        var state: UInt64 = 1
        let bytes = Data((0..<(w * h / 8)).flatMap { _ in
            state = state &* 6364136223846793005 &+ 1442695040888963407
            return withUnsafeBytes(of: state ^ (state >> 29)) { Array($0) }
        })
        let image = CGDataProvider(data: bytes as CFData).flatMap {
            CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(),
                    bitmapInfo: [], provider: $0, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
        }
        return image.flatMap { UIImage(cgImage: $0).jpegData(compressionQuality: 1) } ?? Data()
    }
}
#endif
