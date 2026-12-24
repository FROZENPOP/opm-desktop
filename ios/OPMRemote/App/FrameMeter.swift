#if DEBUG
import QuartzCore

/// Times every display frame on the main thread and writes the gaps, in milliseconds, one per line. The scrolling test
/// reads them: a gap longer than a frame is a hitch the reader would see.
@MainActor
final class FrameMeter: NSObject {
    static let shared = FrameMeter()
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var file: FileHandle?
    private var lines = ""

    func start(_ path: String) {
        FileManager.default.createFile(atPath: path, contents: nil)
        file = FileHandle(forWritingAtPath: path)
        link = CADisplayLink(target: self, selector: #selector(tick))
        link?.add(to: .main, forMode: .common)
    }

    @objc private func tick(_ link: CADisplayLink) {
        let now = CACurrentMediaTime()
        if last > 0 { lines += "\(now) \((now - last) * 1000)\n" }
        last = now
        if lines.count > 4000 {
            file?.write(Data(lines.utf8))
            lines = ""
        }
    }
}
#endif
