import SwiftUI
import UIKit

/// Decides whether a tap may answer the question on screen. Approving runs commands on someone's computer, so a tap
/// counts only for the question that was there when the finger went down, and not in the first moment after it appeared.
/// It follows every finger in the window by itself: a button only knows that it was tapped, not when the tap began.
@MainActor
final class TapGuard {
    /// How long a question ignores taps after it appears or moves.
    static let quiet: TimeInterval = 0.6
    /// A button hears of a tap a little after the finger has gone.
    private static let after: TimeInterval = 0.35

    private struct Finger {
        var down: TimeInterval
        var turn: Int?
        var up: TimeInterval?
    }

    private let now: () -> TimeInterval
    private var turn: Int?
    private var readyAt: TimeInterval = .infinity
    private var fingers: [ObjectIdentifier: Finger] = [:]

    /// `now` counts as touches do: seconds since the phone started.
    init(now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.now = now
    }

    /// This question is on screen now.
    func shows(_ turn: Int) {
        self.turn = turn
        settle()
    }

    /// It is gone, unless another took its place already.
    func hides(_ turn: Int) {
        guard self.turn == turn else { return }
        self.turn = nil
        readyAt = .infinity
    }

    /// Its buttons moved: a tap aimed at where they were doesn't count.
    func moved() {
        if turn != nil { settle() }
    }

    private func settle() { readyAt = now() + Self.quiet }

    func down(_ finger: ObjectIdentifier, at time: TimeInterval) {
        fingers = fingers.filter { $0.value.up == nil }
        fingers[finger] = Finger(down: time, turn: turn)
    }

    func up(_ finger: ObjectIdentifier) {
        fingers[finger]?.up = now()
    }

    /// Asked by a button as it is tapped. VoiceOver, Switch Control and a keyboard press buttons with no finger on the
    /// screen: then this very moment is what counts.
    func allows(_ turn: Int) -> Bool {
        guard self.turn == turn else { return false }
        let t = now()
        let touching = fingers.values.filter { $0.up.map { t - $0 < Self.after } ?? true }
        if touching.isEmpty { return t >= readyAt }
        return touching.allSatisfy { $0.turn == turn && $0.down >= readyAt }
    }
}

/// Tells the guard of every finger in its window, without taking part in any gesture.
struct TouchWatch: UIViewRepresentable {
    let taps: TapGuard

    func makeUIView(context: Context) -> Probe { Probe(taps) }
    func updateUIView(_ view: Probe, context: Context) {}
    static func dismantleUIView(_ view: Probe, coordinator: ()) { view.stop() }

    final class Probe: UIView {
        private let watcher: Watcher

        init(_ taps: TapGuard) {
            watcher = Watcher(taps)
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not from a nib") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            stop()
            window?.addGestureRecognizer(watcher)
        }

        func stop() { watcher.view?.removeGestureRecognizer(watcher) }
    }

    final class Watcher: UIGestureRecognizer, UIGestureRecognizerDelegate {
        private let taps: TapGuard
        private var active: Set<ObjectIdentifier> = []

        init(_ taps: TapGuard) {
            self.taps = taps
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesBegan = false
            delaysTouchesEnded = false
            delegate = self
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            for t in touches {
                active.insert(ObjectIdentifier(t))
                taps.down(ObjectIdentifier(t), at: t.timestamp)
            }
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { end(touches.map(ObjectIdentifier.init)) }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { end(touches.map(ObjectIdentifier.init)) }

        /// UIKit is done with this round of touches, whatever it said of each.
        override func reset() {
            super.reset()
            for id in active { taps.up(id) }
            active = []
        }

        private func end(_ ids: [ObjectIdentifier]) {
            for id in ids {
                active.remove(id)
                taps.up(id)
            }
            // It never recognizes anything, so it never stops another gesture.
            if active.isEmpty { state = .failed }
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}
