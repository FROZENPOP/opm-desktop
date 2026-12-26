import SwiftUI
import UIKit

/// Pulling in from the right edge of the list goes back into the session last left. A tab follows the finger.
struct SwipeIn: ViewModifier {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The list is the page in front.
    let on: Bool
    let searching: Bool
    let open: (Screen) -> Void
    @State private var pull: CGFloat = 0
    /// In the window's coordinates.
    @State private var y: CGFloat = 0
    @State private var peeking = false

    static let enough: CGFloat = 80
    static let width: CGFloat = 258
    static let height: CGFloat = 68
    private static let peek: CGFloat = 24

    private var back: RemoteSession? { on && !searching ? model.backTo : nil }

    func body(content: Content) -> some View {
        content
            .background(EdgePull(on: on, moved: moved, ended: ended))
            .overlay {
                GeometryReader { g in
                    if let back, pull > 0 || peeking {
                        let top = min(max(y - g.frame(in: .global).minY - Self.height / 2, 0), max(0, g.size.height - Self.height))
                        let shown = pull > 0 ? min(pull, Self.width) : Self.peek
                        tab(back.title, armed: pull >= Self.enough)
                            .offset(x: g.size.width - shown, y: pull > 0 ? top : g.size.height * 0.42)
                            .transition(reduceMotion ? .opacity : .move(edge: .trailing))
                    }
                }
                .clipped()
                .allowsHitTesting(false)
                .accessibilityHidden(true) // the heading has "Back to …"
            }
            .sensoryFeedback(.impact(weight: .light), trigger: back != nil && pull >= Self.enough) { _, armed in armed }
            .task(id: on) {
                guard on, (try? await Task.sleep(for: .milliseconds(500))) != nil, !searching, model.shouldPeek() else { return }
                withAnimation(.easeOut(duration: 0.25)) { peeking = true }
                try? await Task.sleep(for: .milliseconds(900))
                withAnimation(.easeIn(duration: 0.25)) { peeking = false }
            }
    }

    private func moved(_ pull: CGFloat, _ y: CGFloat) {
        peeking = false
        self.pull = max(0, pull)
        self.y = y
    }

    /// `thrownBack`: the finger was on its way back to the edge.
    private func ended(thrownBack: Bool) {
        let go = pull >= Self.enough && !thrownBack ? back : nil
        withAnimation(.easeOut(duration: 0.2)) { pull = 0 }
        if let go { open(.session(go.id)) }
    }

    private func tab(_ title: String, armed: Bool) -> some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: 24, bottomLeadingRadius: 24)
        return HStack(spacing: 10) {
            Image(systemName: "chevron.left").foregroundStyle(Palette.accent)
            VStack(alignment: .leading, spacing: 1) {
                Text("Back to").font(.footnote).foregroundStyle(Palette.muted)
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .padding(.leading, 14)
        .padding(.trailing, 16)
        .frame(width: Self.width, height: Self.height)
        .background(Palette.raised, in: shape)
        .overlay(shape.strokeBorder(armed ? Palette.accent : Palette.border))
    }
}

/// The pull itself. iOS's own recognizer for the very edge, and every other one waits until it has let go of the touch:
/// otherwise the same finger would open, or fully swipe, the row under it.
struct EdgePull: UIViewRepresentable {
    let on: Bool
    /// How far in from the edge, and the finger's height in the window.
    let moved: (CGFloat, CGFloat) -> Void
    let ended: (_ thrownBack: Bool) -> Void

    func makeUIView(context: Context) -> Probe { Probe() }

    func updateUIView(_ view: Probe, context: Context) {
        view.moved = moved
        view.ended = ended
        view.edge.isEnabled = on
    }

    static func dismantleUIView(_ view: Probe, coordinator: ()) { view.edge.view?.removeGestureRecognizer(view.edge) }

    final class Probe: UIView, UIGestureRecognizerDelegate {
        var moved: (CGFloat, CGFloat) -> Void = { _, _ in }
        var ended: (Bool) -> Void = { _ in }
        let edge = UIScreenEdgePanGestureRecognizer()

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            edge.edges = .right
            edge.delegate = self
            edge.addTarget(self, action: #selector(pulled))
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not from a nib") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            edge.view?.removeGestureRecognizer(edge)
            guard window != nil else { return }
            page?.addGestureRecognizer(edge)
        }

        @objc private func pulled() {
            switch edge.state {
            case .began, .changed: moved(-edge.translation(in: nil).x, edge.location(in: nil).y)
            case .ended: ended(edge.velocity(in: nil).x > 300)
            case .cancelled, .failed: ended(true)
            default: break
            }
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { true }

        /// With a row's buttons out, the finger is on them.
        override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            g !== edge || !(edge.view.map(Self.rowIsOpen) ?? false)
        }

        private static func rowIsOpen(_ view: UIView) -> Bool {
            if let list = view as? UICollectionView { return list.visibleCells.contains { $0.configurationState.isSwiped } }
            return view.subviews.contains(where: rowIsOpen)
        }
    }
}

extension UIView {
    /// The view of the page this is on: a sheet or an alert above it is another one.
    fileprivate var page: UIView? {
        var next: UIResponder? = self
        while let r = next, !(r is UIViewController) { next = r.next }
        return (next as? UIViewController)?.view
    }
}

/// A finger that goes sideways over a row isn't a tap on it. A list takes it for one when the row has no buttons on that
/// side, or none at all, and would open the session.
struct SidewaysIsNoTap: UIViewRepresentable {
    func makeUIView(context: Context) -> Probe { Probe() }
    func updateUIView(_ view: Probe, context: Context) {}
    static func dismantleUIView(_ view: Probe, coordinator: ()) { view.pan.view?.removeGestureRecognizer(view.pan) }

    final class Probe: UIView, UIGestureRecognizerDelegate {
        /// Once it has begun, UIKit cancels the touch for the views under it; other gestures go on.
        let pan = UIPanGestureRecognizer()

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            pan.maximumNumberOfTouches = 1
            pan.delegate = self
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not from a nib") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            pan.view?.removeGestureRecognizer(pan)
            if window != nil { page?.addGestureRecognizer(pan) }
        }

        override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard g === pan else { return true }
            let v = pan.velocity(in: nil)
            return abs(v.x) > abs(v.y)
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}
