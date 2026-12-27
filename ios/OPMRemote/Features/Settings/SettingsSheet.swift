import SwiftUI

/// Paired computers (switch, remove), pairing another, the theme, and about the app.
struct SettingsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @Binding var showPairing: Bool
    @State private var removing: PairedComputer?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if model.computers.isEmpty {
                        Text(model.isDemo ? "The demo isn’t a paired computer." : "No computers paired yet.")
                            .foregroundStyle(Palette.muted)
                    }
                    ForEach(model.computers) { computer in
                        row(computer)
                    }
                    Button {
                        dismiss()
                        showPairing = true
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "plus").accessibilityHidden(true)
                            Text("Pair another computer").multilineTextAlignment(.leading)
                        }
                        .frame(minHeight: Metrics.target)
                    }
                    .accessibilityIdentifier("pairAnother")
                } header: {
                    Text("Computers").foregroundStyle(Palette.muted)
                } footer: {
                    Text("A paired phone can do what the person at the computer can do, including approving commands.")
                        .foregroundStyle(Palette.muted)
                }
                .listRowBackground(Palette.raised)

                Section {
                    @Bindable var model = model
                    Picker("Theme", selection: $model.theme) {
                        ForEach(Theme.allCases, id: \.self) { Text($0.name).tag($0) }
                    }
                    .pickerStyle(.menu)
                    .tint(Palette.muted)
                    .frame(minHeight: Metrics.target)
                    .accessibilityIdentifier("theme")
                } header: {
                    Text("Appearance").foregroundStyle(Palette.muted)
                }
                .listRowBackground(Palette.raised)

                Section {
                    fact("OPM Remote", "\(model.settings.appVersion) (\(model.settings.build))")
                    fact("Protocol", "\(Remote.protocolVersion)")
                    page("Privacy policy", "privacy")
                    page("Help", "support")
                } header: {
                    Text("About").foregroundStyle(Palette.muted)
                }
                .listRowBackground(Palette.raised)
            }
            .scrollContentBackground(.hidden)
            .background(Palette.bg)
            .safeAreaInset(edge: .top, spacing: 0) { WaitingBanner() }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("settingsDone")
                }
            }
            // An alert: iOS shows a confirmation dialog as a popover without a Cancel.
            .alert(removing.map { String(localized: "Remove \($0.name)?") } ?? "",
                   isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { computer in
                Button("Cancel", role: .cancel) {}
                Button("Remove", role: .destructive) { model.remove(computer.id) }
            } message: { _ in
                Text("This phone forgets the computer. To use it again, pair with a new code.")
            }
        }
    }

    private func fact(_ name: LocalizedStringKey, _ value: String) -> some View {
        LabeledContent { Text(value).foregroundStyle(Palette.muted) } label: { Text(name) }
    }

    /// A page about the app, in the browser.
    private func page(_ title: LocalizedStringKey, _ file: String) -> some View {
        SwiftUI.Link(destination: URL(string: "https://github.com/FROZENPOP/opm-desktop/blob/main/docs/remote/\(file).md")!) {
            HStack(spacing: 12) {
                Text(title).foregroundStyle(Palette.text).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: "arrow.up.right").foregroundStyle(Palette.muted).accessibilityHidden(true)
            }
            .frame(minHeight: Metrics.target)
            .contentShape(Rectangle())
        }
        .accessibilityHint("Opens in your browser")
        .accessibilityIdentifier("about-\(file)")
    }

    private func row(_ computer: PairedComputer) -> some View {
        let isCurrent = computer.id == model.current?.id && !model.isDemo
        // At the accessibility sizes Remove goes below, so the name has the whole width.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Button {
                model.switchTo(computer.id)
                dismiss()
            } label: {
                HStack(spacing: 12) {
                    if !typeSize.isAccessibilitySize {
                        Image(systemName: computer.platform == "windows" ? "pc" : "desktopcomputer")
                            .foregroundStyle(Palette.muted)
                            .frame(width: 24)
                            .accessibilityHidden(true)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(computer.name).foregroundStyle(Palette.text)
                        Text(lastSeen(computer, isCurrent: isCurrent))
                            .font(.footnote)
                            .foregroundStyle(Palette.muted)
                    }
                    Spacer(minLength: 0)
                    if isCurrent {
                        Image(systemName: "checkmark")
                            .foregroundStyle(Palette.accent)
                            .accessibilityHidden(true)
                    }
                }
                .frame(minHeight: Metrics.target)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(computer.name)
            .accessibilityValue(isCurrent ? String(localized: "In use") : "")
            .accessibilityHint(isCurrent ? "" : String(localized: "Switches to this computer"))
            Button("Remove") { removing = computer }
                .font(.subheadline)
                .foregroundStyle(Palette.danger)
                .buttonStyle(.borderless)
                .frame(minWidth: Metrics.target, minHeight: Metrics.target)
                .accessibilityLabel(String(localized: "Remove \(computer.name)"))
        }
    }

    private func lastSeen(_ computer: PairedComputer, isCurrent: Bool) -> String {
        if isCurrent && model.isConnected { return String(localized: "Connected now") }
        guard let last = computer.lastConnected else { return String(localized: "Not connected yet") }
        return String(localized: "Last connected \(RelativeTime.long(last))")
    }
}
