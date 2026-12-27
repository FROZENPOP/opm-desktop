#if DEBUG
import UIKit

/// Times every display frame on the main thread and writes the gaps, in milliseconds, one per line, with a 1 behind it if
/// the page scrolled meanwhile. The scrolling test reads them: a gap longer than a frame is a hitch the reader would see,
/// unless the page stood still because the test itself was reading what is on it.
@MainActor
final class FrameMeter: NSObject {
    static let shared = FrameMeter()
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var file: FileHandle?
    private var lines = ""
    private weak var page: UIScrollView?
    private var at: CGFloat = 0
    private var ticks = 0

    func start(_ path: String) {
        FileManager.default.createFile(atPath: path, contents: nil)
        file = FileHandle(forWritingAtPath: path)
        link = CADisplayLink(target: self, selector: #selector(tick))
        link?.add(to: .main, forMode: .common)
    }

    /// The page: the scroll view with the most in it.
    private func highest() -> UIScrollView? {
        var best: UIScrollView?
        func look(_ view: UIView) {
            if let scroll = view as? UIScrollView, scroll.contentSize.height > max(scroll.bounds.height, best?.contentSize.height ?? 0) { best = scroll }
            else { view.subviews.forEach(look) }
        }
        for scene in UIApplication.shared.connectedScenes { (scene as? UIWindowScene)?.windows.forEach(look) }
        return best
    }

    @objc private func tick(_ link: CADisplayLink) {
        let now = CACurrentMediaTime()
        if ticks % 30 == 0 { page = highest() }
        ticks += 1
        let y = page?.contentOffset.y ?? 0
        if last > 0 { lines += "\(now) \((now - last) * 1000) \(abs(y - at) > 0.5 ? 1 : 0)\n" }
        at = y
        last = now
        if lines.count > 4000 {
            file?.write(Data(lines.utf8))
            lines = ""
        }
    }
}
#endif
