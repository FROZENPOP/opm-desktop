import SwiftUI

/// A folder the computer knows, a model, and what to work on.
struct NewSessionView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    @State private var folders: [RemoteFolder]?
    @State private var models: [RemoteModel] = []
    @State private var folder: RemoteFolder?
    @State private var chosen: RemoteModel?
    @State private var problem: String?
    @State private var allFolders = false
    @State private var message = ""
    @State private var picking = false
    @State private var photoPages = PhotoPages()
    @FocusState private var typing: Bool

    /// More than this and the rest is behind one more tap.
    nonisolated private static let few = 5

    var body: some View {
        NavigationStack {
            Group {
                if let starting = model.starting, starting.problem == nil {
                    progress(starting)
                } else {
                    form
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.bg)
            .navigationTitle("New session")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark").foregroundStyle(Palette.text) }
                        .accessibilityLabel("Close")
                        .accessibilityIdentifier("newSessionClose")
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    WaitingBanner()
                    ConnectionBanner()
                }
            }
            .navigationDestination(isPresented: $picking) {
                ModelList(models: models, chosen: chosen?.id) { m in
                    chosen = m
                    picking = false
                }
                .safeAreaInset(edge: .top, spacing: 0) { WaitingBanner() }
            }
        }
        .photoPages(photoPages, for: AppModel.newBox)
        // After a break too: a restarted computer has new ids for everything.
        .task(id: model.isConnected) { await load() }
        .onChange(of: model.starting) { _, now in
            guard let said = now?.problem else { return }
            AccessibilityNotification.Announcement(said).post()
            if now?.stale == true { Task { await load() } }
        }
        .onDisappear {
            model.leaveStart()
            model.boxPhotos[AppModel.newBox] = nil
            model.photoProblem[AppModel.newBox] = nil
            model.dictationProblem = nil
        }
    }

    // MARK: Choosing

    private var form: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    if let said = model.starting?.problem {
                        Label(said, systemImage: "exclamationmark.circle")
                            .font(.subheadline)
                            .foregroundStyle(Palette.danger)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("startProblem")
                    }
                    if let folders {
                        folderSection(folders)
                        modelSection
                    } else if let problem {
                        ProblemView(message: problem) { Task { await load() } }
                    } else {
                        ProgressView("Loading folders and models…")
                            .foregroundStyle(Palette.muted)
                            .frame(maxWidth: .infinity, minHeight: 160)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            composer
        }
    }

    private func folderSection(_ folders: [RemoteFolder]) -> some View {
        section(String(localized: "Folder")) {
            if folders.isEmpty {
                Text("No folders yet. Open one in OPM Desktop on your computer first.")
                    .foregroundStyle(Palette.muted)
                    .padding(.vertical, 14)
                    .accessibilityIdentifier("noFolders")
            }
            let shown = allFolders ? folders : Self.first(folders, keeping: folder?.id)
            ForEach(shown) { f in
                Button { folder = f } label: {
                    ChoiceRow(icon: "folder", title: f.name, detail: f.path, chosen: f.id == folder?.id)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("folder-\(f.id)")
                if f.id != shown.last?.id || shown.count < folders.count { line }
            }
            if shown.count < folders.count {
                moreRow(String(localized: "All \(folders.count) folders"), id: "allFolders") { allFolders = true }
            }
        } footer: {
            Text("Folders you’ve used in OPM Desktop. Add a new one on your computer.")
        }
    }

    private var modelSection: some View {
        section(String(localized: "Model")) {
            if models.isEmpty {
                Text("The computer listed no models, so it uses its own choice.")
                    .foregroundStyle(Palette.muted)
                    .padding(.vertical, 14)
            }
            let shown = Self.first(models, keeping: chosen?.id)
            ForEach(shown) { m in
                Button { chosen = m } label: {
                    ChoiceRow(icon: "laptopcomputer", title: m.name, detail: m.takes, chosen: m.id == chosen?.id)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("model-\(m.id)")
                if m.id != shown.last?.id || shown.count < models.count { line }
            }
            if shown.count < models.count {
                moreRow(String(localized: "Search all \(models.count) models"), id: "allModels", icon: "magnifyingglass") { picking = true }
            }
        } footer: { EmptyView() }
    }

    /// The first few, and always the chosen one.
    nonisolated static func first<T: Identifiable>(_ all: [T], keeping id: T.ID?) -> [T] {
        guard all.count > few else { return all }
        let head = Array(all.prefix(few))
        guard let id, !head.contains(where: { $0.id == id }), let kept = all.first(where: { $0.id == id }) else { return head }
        return [kept] + head.dropLast()
    }

    private func section(_ title: String, @ViewBuilder rows: () -> some View, @ViewBuilder footer: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Palette.muted)
                .padding(.leading, 4)
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 0, content: rows)
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.raised, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.border))
            footer()
                .font(.footnote)
                .foregroundStyle(Palette.muted)
                .padding(.horizontal, 4)
        }
    }

    private var line: some View {
        Rectangle().fill(Palette.border).frame(height: 1).padding(.leading, 36).padding(.trailing, -16)
    }

    private func moreRow(_ title: String, id: String, icon: String = "ellipsis", action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon).dynamicTypeSize(...DynamicTypeSize.xxxLarge).frame(width: 24).accessibilityHidden(true)
                Text(title).frame(maxWidth: .infinity, alignment: .leading)
            }
            .foregroundStyle(Palette.accent)
            .frame(minHeight: 50)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }

    // MARK: Starting

    private var canStart: Bool {
        folder != nil && model.isConnected && !model.isStarting && !model.isPreparing(AppModel.newBox)
            && model.photosBlocked(AppModel.newBox, model: chosen) == nil
    }

    private var composer: some View {
        VStack(alignment: .trailing, spacing: 4) {
            if !(model.dictation?.box == AppModel.newBox && typeSize.isAccessibilitySize) {
                PhotoStrip(box: AppModel.newBox, to: chosen).frame(maxWidth: .infinity, alignment: .leading)
            }
            if let dictation = model.dictation, dictation.box == AppModel.newBox {
                DictationBox(dictation: dictation, text: message, placeholder: String(localized: "What should we work on?")).padding(.top, 2)
            } else {
                writing
            }
        }
        .modifier(MicrophoneAlert(box: AppModel.newBox))
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .padding(.top, 12)
        .padding(.bottom, 6)
        .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.composerRadius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.composerRadius).strokeBorder(Palette.border))
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .padding(.top, 4)
        .background(Palette.bg)
    }

    @ViewBuilder
    private var writing: some View {
        TextField("What should we work on?", text: $message, prompt: Text("What should we work on?").foregroundStyle(Palette.muted), axis: .vertical)
            .font(.body)
            .foregroundStyle(Palette.text)
            .lineLimit(1...4)
            .focused($typing)
            .padding(.top, 2)
            .accessibilityLabel("First message, optional")
            .accessibilityIdentifier("firstMessage")
        DictationNote(box: AppModel.newBox).frame(maxWidth: .infinity, alignment: .leading)
        HStack(spacing: 2) {
            PhotoButton(box: AppModel.newBox, to: chosen).padding(.leading, -12)
            DictateButton(box: AppModel.newBox, text: $message) { typing = false }
            Spacer(minLength: 4)
            Button {
                guard canStart, let folder else { return }
                typing = false
                Task { await model.start(folder: folder, model: chosen, message: message, photos: model.photos(in: AppModel.newBox)) }
            } label: {
                SendArrow()
                    .frame(width: Metrics.target, height: Metrics.target)
                    .background(Palette.accent, in: Circle())
            }
            .disabled(!canStart)
            .opacity(canStart ? 1 : 0.45)
            .accessibilityLabel("Start")
            .accessibilityHint(folder == nil ? String(localized: "Choose a folder first") : "")
            .accessibilityIdentifier("startSession")
        }
    }

    private func progress(_ starting: Starting) -> some View {
        ScrollView {
            VStack(spacing: 14) {
                ProgressView().controlSize(.large)
                Text("Starting a session in \(Paths.name(starting.folder))…")
                    .font(.headline)
                    .foregroundStyle(Palette.text)
                    .accessibilityIdentifier("startProgress")
                Text(starting.message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                     ? String(localized: "This can take a moment. You can leave: the session will be in the list.")
                     : String(localized: "This can take a moment. You can leave: the session will be in the list, with your message in its box, not sent."))
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                Button("Leave it to start") { dismiss() }
                    .buttonStyle(WideButtonStyle(primary: false))
                    .padding(.top, 8)
                    .accessibilityIdentifier("leaveStart")
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 24)
            .padding(.top, 80)
        }
    }

    private func load() async {
        guard model.isConnected else {
            if folders == nil { problem = RemoteError.disconnected.message }
            return
        }
        problem = nil
        do {
            async let f = model.folders()
            async let m = model.models()
            let (newFolders, reply) = try await (f, m)
            // The same choice as before, under whatever id it has now. A folder that is gone isn't swapped for another.
            if let old = folder {
                folder = newFolders.first { $0.id == old.id } ?? newFolders.first { $0.path == old.path }
            } else if folders == nil {
                folder = newFolders.first
            }
            if let old = chosen {
                chosen = reply.models.first { $0.id == old.id } ?? reply.models.first { $0.name == old.name && $0.provider == old.provider }
            }
            if chosen == nil { chosen = reply.models.first { $0.id == reply.current } }
            folders = newFolders
            models = reply.models
        } catch {
            if folders == nil { problem = AppModel.sentence(error) }
        }
    }
}
