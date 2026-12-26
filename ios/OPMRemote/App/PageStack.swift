import SwiftUI
import UIKit

/// The navigation stack behind the pages, to wait for a page that is on its way in or out.
@MainActor
final class PageStack {
    fileprivate(set) weak var view: UIView?

    private var controller: UINavigationController? {
        var next: UIResponder? = view
        while let r = next {
            if let page = r as? UIViewController, let nav = page.navigationController { return nav }
            next = r.next
        }
        return nil
    }

    /// Runs it once no page is moving. A page taken off the path under a finger that is swiping it away would count
    /// twice: the swipe, when it ends, takes the one behind it too.
    func whenStill(_ change: @escaping @MainActor () -> Void) {
        guard let moving = controller?.transitionCoordinator else { return change() }
        let waits = moving.animate(alongsideTransition: nil) { _ in
            // The path hears of the swipe right after its end.
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(50))
                self.whenStill(change)
            }
        }
        if !waits { change() }
    }
}

struct PageStackProbe: UIViewRepresentable {
    let stack: PageStack

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        stack.view = view
        return view
    }

    func updateUIView(_ view: UIView, context: Context) { stack.view = view }
}
