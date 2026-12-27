import SwiftUI
import UIKit

/// Light, dark, or as the phone is set. The same three as in OPM Desktop.
enum Theme: String, CaseIterable, Sendable {
    case system, light, dark

    private static let key = "theme"

    init(in defaults: UserDefaults) {
        self = defaults.string(forKey: Self.key).flatMap(Theme.init) ?? .system
    }

    func keep(in defaults: UserDefaults) { defaults.set(self == .system ? nil : rawValue, forKey: Self.key) }

    var name: String {
        switch self {
        case .system: String(localized: "System")
        case .light: String(localized: "Light")
        case .dark: String(localized: "Dark")
        }
    }

    var style: UIUserInterfaceStyle {
        switch self {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
    }
}

/// Sets the theme on the windows, which sheets, menus, alerts and the keyboard take it from. `preferredColorScheme`
/// leaves an open sheet as it was when the choice goes back to System.
struct Themed: UIViewRepresentable {
    let theme: Theme

    func makeUIView(context: Context) -> Probe { Probe() }
    func updateUIView(_ view: Probe, context: Context) {
        view.style = theme.style
        view.apply()
    }

    final class Probe: UIView {
        var style = UIUserInterfaceStyle.unspecified

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not from a nib") }

        /// Before anything is drawn in it, so the first frame has it.
        override func willMove(toWindow window: UIWindow?) {
            super.willMove(toWindow: window)
            window?.overrideUserInterfaceStyle = style
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            apply()
        }

        func apply() {
            for window in window?.windowScene?.windows ?? [] where window.overrideUserInterfaceStyle != style {
                window.overrideUserInterfaceStyle = style
            }
        }
    }
}
