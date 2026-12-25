import SwiftUI

/// Paired computers (switch, remove), pairing another, and the app's version.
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
                    Text("Computers")
                } footer: {
                    Text("A paired phone can do what the person at the computer can do, including approving commands.")
                }
                .listRowBackground(Palette.raised)

                Section {
                    LabeledContent("OPM Remote", value: "\(model.settings.appVersion) (\(model.settings.build))")
                    LabeledContent("Protocol", value: "\(Remote.protocolVersion)")
                } header: {
                    Text("About")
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
            .confirmationDialog(removing.map { String(localized: "Remove \($0.name)?") } ?? "",
                                isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                                titleVisibility: .visible) {
                Button("Remove", role: .destructive) {
                    if let removing { model.remove(removing.id) }
                    removing = nil
                }
            } message: {
                Text("This phone forgets the computer. To use it again, pair with a new code.")
            }
        }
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
            Button("Remove", role: .destructive) { removing = computer }
                .font(.subheadline)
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
