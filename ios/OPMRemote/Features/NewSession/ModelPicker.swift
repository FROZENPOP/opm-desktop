import SwiftUI

/// One choice in a list: an icon, two lines, and a check on the chosen one.
struct ChoiceRow: View {
    var icon: String
    var title: String
    var detail: String
    var chosen: Bool
    var working = false
    /// Grows with the text, but stays an icon beside it.
    @ScaledMetric(relativeTo: .body) private var icons: CGFloat = 17

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: min(icons, 20)))
                .foregroundStyle(Palette.muted)
                .frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(Paths.name(title)).font(.body.weight(.medium)).foregroundStyle(Palette.text)
                    .accessibilityLabel(VisibleText(title).spoken)
                Text(Paths.drawn(detail)).font(.footnote).foregroundStyle(Palette.muted)
                    .accessibilityLabel(VisibleText(detail).spoken)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            if working {
                ProgressView()
            } else if chosen {
                Image(systemName: "checkmark")
                    .font(.body.weight(.bold))
                    .foregroundStyle(Palette.accent)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 8)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
    }
}

extension RemoteModel {
    /// "Ollama · text and photos"
    var takes: String {
        images ? String(localized: "\(provider) · text and photos") : String(localized: "\(provider) · text")
    }

    nonisolated static func matching(_ query: String, in models: [RemoteModel]) -> [RemoteModel] {
        let words = query.split(whereSeparator: \.isWhitespace)
        return models.filter { m in words.allSatisfy { "\(m.name) \(m.provider)".localizedCaseInsensitiveContains($0) } }
    }
}

/// All of the computer's models, with search.
struct ModelList: View {
    let models: [RemoteModel]
    let chosen: String?
    var working: String?
    /// What the computer said to the last choice.
    var problem: String?
    let choose: (RemoteModel) -> Void
    @State private var query = ""

    var body: some View {
        let found = RemoteModel.matching(query, in: models)
        List {
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle")
                    .font(.subheadline)
                    .foregroundStyle(Palette.danger)
                    .listRowBackground(Palette.bg)
                    .accessibilityIdentifier("modelProblem")
            }
            if found.isEmpty {
                Text(models.isEmpty ? String(localized: "Your computer has no models yet. Add one in OPM Desktop.")
                     : String(localized: "Nothing matches “\(query)”"))
                    .foregroundStyle(Palette.muted)
                    .listRowBackground(Palette.bg)
            }
            ForEach(found) { m in
                Button { choose(m) } label: {
                    ChoiceRow(icon: "laptopcomputer", title: m.name, detail: m.takes, chosen: m.id == chosen, working: m.id == working)
                }
                .disabled(working != nil)
                .listRowBackground(Palette.raised)
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                .accessibilityIdentifier("model-\(m.id)")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.bg)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search models")
        .autocorrectionDisabled()
        .navigationTitle("Model")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Changes the open session's model. It closes once the computer has done so, and says what the computer said if not.
struct ModelSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let store: ConversationStore
    @State private var models: [RemoteModel]?
    @State private var working: String?
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Group {
                if let models {
                    ModelList(models: models, chosen: store.state?.model?.id, working: working, problem: problem) { choose($0) }
                } else if let problem {
                    ProblemView(message: problem) { Task { await load() } }
                        .padding(20)
                        .frame(maxHeight: .infinity, alignment: .top)
                } else {
                    ProgressView("Loading the models…").foregroundStyle(Palette.muted).frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(Palette.bg)
            .navigationTitle("Model")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark").foregroundStyle(Palette.text) }
                        .accessibilityLabel("Close")
                        .accessibilityIdentifier("modelClose")
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) { WaitingBanner() }
        }
        .task { await load() }
        // A question of this very session comes first.
        .onChange(of: store.asked?.id) { _, asked in if asked != nil { dismiss() } }
        .onChange(of: model.conversation == nil) { _, gone in if gone { dismiss() } }
    }

    private func load() async {
        problem = nil
        do { models = try await model.models().models } catch { problem = AppModel.sentence(error) }
    }

    private func choose(_ m: RemoteModel) {
        guard working == nil else { return }
        guard m.id != store.state?.model?.id else { return dismiss() }
        working = m.id
        problem = nil
        Task {
            let said = await model.setModel(m)
            working = nil
            if let said {
                problem = said
                AccessibilityNotification.Announcement(said).post()
            } else {
                dismiss()
            }
        }
    }
}
