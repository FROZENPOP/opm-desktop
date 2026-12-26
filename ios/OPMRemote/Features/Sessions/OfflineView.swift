import SwiftUI

/// The computer has been out of reach for a while, or one of the apps needs an update.
struct OfflineView: View {
    @Environment(AppModel.self) private var model
    @Binding var showSettings: Bool
    @Binding var showPairing: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Sessions")
                    .font(.largeTitle.bold())
                    .foregroundStyle(Palette.text)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button { showSettings = true } label: { LineIcon.sliders.drawn() }
                    .buttonStyle(CircleButtonStyle())
                    .accessibilityLabel("Settings")
            }
            .padding(.horizontal, 20)
            .padding(.top, 4)
            UpperScroll {
                VStack(alignment: .leading, spacing: 12) {
                    Image(systemName: blocked == nil ? "wifi.slash" : "arrow.down.app")
                        .font(.system(size: 40))
                        .foregroundStyle(Palette.muted)
                        .accessibilityHidden(true)
                    Text(title)
                        .font(.title2.bold())
                        .foregroundStyle(Palette.text)
                        .accessibilityIdentifier("offlineTitle")
                        .accessibilityAddTraits(.isHeader)
                    Text(detail)
                        .font(.body)
                        .foregroundStyle(Palette.muted)
                    if blocked == nil {
                        VStack(alignment: .leading, spacing: 16) {
                            check("laptopcomputer", String(localized: "Is the computer on and awake? Closing a laptop’s lid puts it to sleep."))
                            check("terminal", String(localized: "Is OPM Desktop open, with Remote control on?"))
                            check("checkmark.shield", String(localized: "Is Tailscale connected on this phone and on the computer?"))
                        }
                        .padding(.top, 16)
                    }
                }
                .padding(.horizontal, 24)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            VStack(spacing: 10) {
                Button { Task { await model.tryAgain() } } label: {
                    HStack(spacing: 10) {
                        if model.trying { ProgressView().controlSize(.small).tint(Palette.onAccent) }
                        Text(model.trying ? String(localized: "Trying…") : String(localized: "Try again"))
                    }
                }
                    .buttonStyle(WideButtonStyle(primary: true))
                    .disabled(model.trying)
                    .accessibilityIdentifier("offlineTryAgain")
                Button("Pair another computer") { showPairing = true }
                    .buttonStyle(WideButtonStyle(primary: false))
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
        }
        .background(Palette.bg)
    }

    private var name: String { model.current?.name ?? String(localized: "your computer") }

    private var blocked: String? {
        if case .blocked(let message) = model.link { return message }
        return nil
    }

    private var title: String {
        blocked == nil ? String(localized: "Can’t reach \(name)") : String(localized: "An update is needed")
    }

    private var detail: String {
        Self.detail(blocked: blocked, note: model.linkNote, lastConnected: model.lastConnected)
    }

    nonisolated static func detail(blocked: String?, note: String?, lastConnected: Date?) -> String {
        if let blocked { return blocked }
        // Why, when it's known.
        if let note { return note }
        let keeps = String(localized: "Anything already running there keeps going.")
        if let last = lastConnected {
            return String(localized: "Last connected \(RelativeTime.long(last)). \(keeps)")
        }
        return keeps
    }

    private func check(_ icon: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon)
                .foregroundStyle(Palette.muted)
                .frame(width: 24)
                .accessibilityHidden(true)
            Text(text).font(.body).foregroundStyle(Palette.text)
        }
    }
}
