import SwiftUI
import UIKit

/// Covers what is on screen while the app is in the background: iOS takes a picture then, shows it in the app switcher
/// and keeps it on the phone. A window of its own, over sheets, alerts and the keyboard too, that leaves everything
/// under it as it is. Not when the app is only inactive, which a permission question also makes it.
@MainActor
final class PageCover {
    private var windows: [ObjectIdentifier: UIWindow] = [:]
    private var watching: [any NSObjectProtocol] = []

    /// `style` is asked each time: the theme can have changed.
    init(style: @escaping @MainActor () -> UIUserInterfaceStyle) {
        let center = NotificationCenter.default
        // With no queue these run before iOS takes its picture; later ones may be too late.
        watching = [
            center.addObserver(forName: UIScene.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] note in
                let scene = note.object as? UIWindowScene
                MainActor.assumeIsolated { self?.cover(scene, style()) }
            },
            center.addObserver(forName: UIScene.willEnterForegroundNotification, object: nil, queue: nil) { [weak self] note in
                let scene = note.object as? UIWindowScene
                MainActor.assumeIsolated { self?.uncover(scene) }
            }
        ]
    }

    private func cover(_ scene: UIWindowScene?, _ style: UIUserInterfaceStyle) {
        guard let scene, windows[ObjectIdentifier(scene)] == nil else { return }
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        window.overrideUserInterfaceStyle = style
        window.rootViewController = UIHostingController(rootView: Cover())
        window.isHidden = false // not the key window: what is being typed in stays that
        window.layoutIfNeeded()
        windows[ObjectIdentifier(scene)] = window
    }

    private func uncover(_ scene: UIWindowScene?) {
        guard let scene, let window = windows.removeValue(forKey: ObjectIdentifier(scene)) else { return }
        window.isHidden = true
        window.windowScene = nil
    }
}

private struct Cover: View {
    var body: some View {
        PromptMark()
            .stroke(Palette.accent, style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round))
            .frame(width: 64, height: 64)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.bg)
            .ignoresSafeArea()
    }
}
