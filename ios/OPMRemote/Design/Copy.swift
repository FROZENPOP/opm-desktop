import SwiftUI

/// Copies, and says so for a moment: a check, and "Copied" to VoiceOver.
struct CopyButton<Content: View>: View {
    var text: String
    @ViewBuilder var label: (_ copied: Bool) -> Content
    @State private var copied: UUID?

    var body: some View {
        Button {
            Copying.copy(text)
            copied = UUID()
        } label: { label(copied != nil) }
            .task(id: copied) {
                guard copied != nil, (try? await Task.sleep(for: .seconds(1.5))) != nil else { return }
                copied = nil
            }
    }
}

enum Copying {
    @MainActor static func copy(_ text: String) {
        UIPasteboard.general.string = text
        AccessibilityNotification.Announcement(String(localized: "Copied")).post()
    }
}

/// Copy under a long press, for words that belong to one message; a check shows over them that it was done.
struct Copyable: ViewModifier {
    /// Asked for when it is copied: what is still being written is longer by then.
    private let text: () -> String
    /// Whether VoiceOver gets the action here, and not on something this is part of.
    private let spoken: Bool
    @State private var copied: UUID?

    init(text: @escaping @autoclosure () -> String, spoken: Bool = true) {
        self.text = text
        self.spoken = spoken
    }

    func body(content: Content) -> some View {
        content
            .contentShape(Rectangle())
            .contextMenu {
                Button { copy() } label: { Label("Copy", systemImage: "doc.on.doc") }.accessibilityIdentifier("copyText")
            }
            .accessibilityActions { if spoken { Button("Copy") { copy() } } }
            .overlay(alignment: .bottomTrailing) {
                if copied != nil {
                    Label("Copied", systemImage: "checkmark")
                        .font(.footnote.weight(.semibold))
                        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                        .foregroundStyle(Palette.text)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(Palette.raised, in: Capsule())
                        .overlay(Capsule().strokeBorder(Palette.border))
                        .accessibilityHidden(true) // it was announced
                        .transition(.opacity)
                }
            }
            .task(id: copied) {
                guard copied != nil, (try? await Task.sleep(for: .seconds(1.5))) != nil else { return }
                withAnimation { copied = nil }
            }
    }

    private func copy() {
        Copying.copy(text())
        withAnimation { copied = UUID() }
    }
}
