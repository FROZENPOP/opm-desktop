import SwiftUI
import UIKit

/// The desktop's identity on the phone (ARCHITECTURE.md, UI tokens; the approved screens' values where they differ).
/// Every colour has a dark and a light value and follows the system.
enum Palette {
    static let bg = dynamic(dark: 0x1f1e1d, light: 0xfaf9f5)
    static let bgSunken = dynamic(dark: 0x191817, light: 0xf0eee6)
    static let raised = dynamic(dark: 0x2a2927, light: 0xffffff)
    static let border = dynamic(dark: 0x3a3835, light: 0xe3e0d5)
    static let text = dynamic(dark: 0xebe9e2, light: 0x1f1e1d)
    static let muted = dynamic(dark: 0xa9a69d, light: 0x65625a)
    static let accent = dynamic(dark: 0x5b9bd5, light: 0x2f6fad)
    /// Text on an accent fill.
    static let onAccent = dynamic(dark: 0x10161c, light: 0xffffff)
    static let danger = dynamic(dark: 0xe06c5c, light: 0xb3402f)
    /// "Needs approval".
    static let attention = dynamic(dark: 0xee8475, light: 0xb3402f)
    static let connected = dynamic(dark: 0x7fc08f, light: 0x2f7a45)
    static let stopFill = dynamic(dark: 0xebe9e2, light: 0x1f1e1d)
    static let stopGlyph = dynamic(dark: 0x1f1e1d, light: 0xfaf9f5)

    /// Lines that were added and removed.
    enum Diff {
        static let add = dynamic(dark: 0x2c4a34, light: 0xdcefdf)
        static let addText = dynamic(dark: 0xcfeed6, light: 0x1d4a2a)
        static let del = dynamic(dark: 0x55302c, light: 0xf8dfda)
        static let delText = dynamic(dark: 0xf6d2cc, light: 0x6e241a)
    }

    /// Behind white text, on the buttons under a row; the same in both themes.
    enum Action {
        static let archive = Color(UIColor(hex: 0x2f6fad))
        static let delete = Color(UIColor(hex: 0xb5443a))
        static let stop = Color(UIColor(hex: 0x65625a))
    }

    private static func dynamic(dark: UInt32, light: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
                  blue: CGFloat(hex & 0xff) / 255, alpha: 1)
    }
}

enum Metrics {
    static let target: CGFloat = 44
    static let radius: CGFloat = 8
    static let bubbleRadius: CGFloat = 18
    static let buttonRadius: CGFloat = 14
    static let composerRadius: CGFloat = 24
}

/// The desktop's prompt mark: a chevron and an underscore.
struct PromptMark: Shape {
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / 24
        let o = CGPoint(x: rect.midX - 12 * s, y: rect.midY - 12 * s)
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: o.x + x * s, y: o.y + y * s) }
        var path = Path()
        path.move(to: p(5, 7))
        path.addLine(to: p(10, 12))
        path.addLine(to: p(5, 17))
        path.move(to: p(12, 17))
        path.addLine(to: p(19, 17))
        return path
    }
}

/// Lines on a 24 by 24 grid, as the approved screens draw their icons.
struct LineIcon: Shape {
    var lines: [[CGPoint]]
    var circles: [CGPoint] = []

    /// Settings: two sliders.
    static let sliders = LineIcon(lines: [[.init(x: 4, y: 7), .init(x: 14, y: 7)], [.init(x: 18, y: 7), .init(x: 20, y: 7)],
                                          [.init(x: 4, y: 17), .init(x: 6, y: 17)], [.init(x: 10, y: 17), .init(x: 20, y: 17)]],
                                  circles: [.init(x: 16, y: 7), .init(x: 8, y: 17)])
    /// Scan: a frame's corners and the line across.
    static let scan = LineIcon(lines: [[.init(x: 4, y: 8), .init(x: 4, y: 4), .init(x: 8, y: 4)], [.init(x: 16, y: 4), .init(x: 20, y: 4), .init(x: 20, y: 8)],
                                       [.init(x: 20, y: 16), .init(x: 20, y: 20), .init(x: 16, y: 20)], [.init(x: 8, y: 20), .init(x: 4, y: 20), .init(x: 4, y: 16)],
                                       [.init(x: 4, y: 12), .init(x: 20, y: 12)]])

    /// Code changes: a page with its corner turned.
    static let document = LineIcon(lines: [[.init(x: 14, y: 3), .init(x: 7, y: 3), .init(x: 7, y: 21), .init(x: 19, y: 21), .init(x: 19, y: 8), .init(x: 14, y: 3),
                                            .init(x: 14, y: 8), .init(x: 19, y: 8)]])

    /// Subagents: a branch.
    static let branch = LineIcon(lines: [[.init(x: 6, y: 7), .init(x: 6, y: 17)], [.init(x: 6, y: 12), .init(x: 16, y: 12)]],
                                 circles: [.init(x: 6, y: 5), .init(x: 6, y: 19), .init(x: 18, y: 12)])

    func path(in rect: CGRect) -> Path {
        var path = Path()
        for line in lines { path.addLines(line) }
        for c in circles { path.addEllipse(in: CGRect(x: c.x - 2, y: c.y - 2, width: 4, height: 4)) }
        let s = min(rect.width, rect.height) / 24
        return path.applying(CGAffineTransform(translationX: rect.midX - 12 * s, y: rect.midY - 12 * s).scaledBy(x: s, y: s))
    }

    func drawn(_ size: CGFloat = 20) -> some View {
        stroke(style: StrokeStyle(lineWidth: 1.8 * size / 24, lineCap: .round, lineJoin: .round)).frame(width: size, height: size)
    }
}

extension VerticalAlignment {
    private enum Upper: AlignmentID {
        static func defaultValue(in d: ViewDimensions) -> CGFloat { d.height / 2.4 }
    }
    /// A little above the middle: of the room left over, 1 part goes above and 1.4 below.
    static let upper = VerticalAlignment(Upper.self)
}

/// Placed a little above the middle, and scrolling when there is no room to spare.
struct UpperScroll<Content: View>: View {
    /// Whether some of it is out of sight.
    var overflows: (Bool) -> Void = { _ in }
    @ViewBuilder var content: Content
    @State private var room: CGFloat = 0

    var body: some View {
        ScrollView {
            content
                .padding(.vertical, 24)
                .fixedSize(horizontal: false, vertical: true) // offered only the room there is, texts would be cut to fit it
                .frame(maxWidth: .infinity, minHeight: room, alignment: Alignment(horizontal: .leading, vertical: .upper))
        }
        .scrollBounceBehavior(.basedOnSize)
        // Without the bars and the buttons at the bottom. The scroll view's own numbers count those twice for a while.
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room = $0 }
        .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height > $0.visibleRect.height + 1 } action: { _, over in overflows(over) }
    }
}

/// The full-width buttons of the Pair and Offline screens.
struct WideButtonStyle: ButtonStyle {
    var primary: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: 50)
            .padding(.horizontal, 16)
            .foregroundStyle(primary ? Palette.onAccent : Palette.text)
            .background(primary ? Palette.accent : Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.buttonRadius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.buttonRadius).strokeBorder(primary ? Palette.accent : Palette.border))
            .opacity(configuration.isPressed ? 0.75 : 1)
            .contentShape(RoundedRectangle(cornerRadius: Metrics.buttonRadius))
    }
}

/// The round icon buttons of the screens' headers.
struct CircleButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge) // an icon in a circle of fixed size, as in system bars
            .foregroundStyle(Palette.text)
            .frame(width: Metrics.target, height: Metrics.target)
            .background(Palette.raised, in: Circle())
            .overlay(Circle().strokeBorder(Palette.border))
            .opacity(configuration.isPressed ? 0.75 : 1)
            .contentShape(Circle())
    }
}

extension View {
    /// A button's label that is only words: they take taps in their whole 44 points of height, not just on the letters.
    func textTarget() -> some View {
        font(.subheadline.weight(.semibold))
            .foregroundStyle(Palette.accent)
            .frame(minWidth: Metrics.target, minHeight: Metrics.target, alignment: .leading)
            .contentShape(Rectangle())
    }
}

/// Body text to read, with the room between its lines that the design gives it. Very large text keeps less, so that a
/// phone still holds some of it.
struct Prose: ViewModifier {
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric private var room: CGFloat

    init(_ room: CGFloat) { _room = ScaledMetric(wrappedValue: room, relativeTo: .body) }

    func body(content: Content) -> some View { content.lineSpacing(typeSize.isAccessibilitySize ? 3 : room) }
}

extension View {
    func prose(_ room: CGFloat = 5) -> some View { modifier(Prose(room)) }
}

extension Font {
    static let code = Font.system(.footnote, design: .monospaced)
}

/// "now", "4m", "2h", "Yesterday", "Mon", "3 Dec": how long ago a session changed.
enum RelativeTime {
    static func short(_ date: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        let seconds = now.timeIntervalSince(date)
        if seconds < 60 { return String(localized: "now") }
        if seconds < 3600 { return String(localized: "\(Int(seconds / 60))m") }
        if calendar.isDate(date, inSameDayAs: now) { return String(localized: "\(Int(seconds / 3600))h") }
        if calendar.isDateInYesterday(date) || calendar.isDate(date, inSameDayAs: now.addingTimeInterval(-86_400)) {
            return String(localized: "Yesterday")
        }
        if seconds < 6 * 86_400 { return date.formatted(.dateTime.weekday(.abbreviated)) }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }

    /// "20 minutes ago", for the Offline screen.
    static func long(_ date: Date, now: Date = Date()) -> String {
        // Seconds would stand there and be wrong a moment later.
        if now.timeIntervalSince(date) < 60 { return String(localized: "less than a minute ago") }
        return date.formatted(.relative(presentation: .named, unitsStyle: .wide))
    }
}
