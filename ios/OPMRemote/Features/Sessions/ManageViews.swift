import SwiftUI

/// A session in a list: opens on a tap, with what can be done with it under a swipe and a long press.
struct SessionLink: View {
    @Environment(AppModel.self) private var model
    let session: RemoteSession
    var inArchive = false
    @Binding var renaming: RemoteSession?
    @Binding var deleting: RemoteSession?

    var body: some View {
        let actions = model.actions(for: session)
        let going = model.deleting.contains(session.id)
        NavigationLink(value: Screen.session(session.id)) { SessionRow(session: session, inArchive: inArchive) }
            .navigationLinkIndicatorVisibility(.hidden)
            .disabled(going)
            .opacity(going ? 0.4 : 1)
            .plainRow(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
            .accessibilityIdentifier("session-\(session.id)")
            .swipeActions(edge: .trailing, allowsFullSwipe: actions.fullSwipe) {
                ForEach(actions.swipe, id: \.self) { action in
                    // Not `role: .destructive`: that takes the row away before the question is answered.
                    Button { perform(action) } label: { Label(action.word, systemImage: action.icon) }
                        .tint(action.fill)
                        .accessibilityIdentifier("swipe-\(action)")
                }
            }
            .contextMenu { SessionMenuItems(actions: actions.menu, perform: perform) }
            .accessibilityActions {
                if actions.menu.contains(.rename) { Button("Rename") { renaming = session } }
            }
    }

    private func perform(_ action: SessionActions.Action) {
        switch action {
        case .rename: renaming = session
        case .delete: deleting = session
        case .archive: withAnimation { model.archive(session) }
        case .unarchive: withAnimation { model.unarchive(session) }
        case .stop: Task { await model.stop(session) }
        }
    }
}

extension SessionActions.Action {
    var word: String {
        switch self {
        case .stop: String(localized: "Stop")
        case .rename: String(localized: "Rename")
        case .archive: String(localized: "Archive")
        case .unarchive: String(localized: "Unarchive")
        case .delete: String(localized: "Delete")
        }
    }

    var icon: String {
        switch self {
        case .stop: "stop.fill"
        case .rename: "pencil"
        case .archive: "archivebox"
        case .unarchive: "tray.and.arrow.up"
        case .delete: "trash"
        }
    }

    var fill: Color {
        switch self {
        case .delete: Palette.Action.delete
        case .stop, .rename: Palette.Action.stop
        case .archive, .unarchive: Palette.Action.archive
        }
    }
}

/// The menu of a row's long press and of a conversation's title.
struct SessionMenuItems: View {
    let actions: [SessionActions.Action]
    let perform: (SessionActions.Action) -> Void

    var body: some View {
        ForEach(actions, id: \.self) { action in
            if action == .delete {
                Divider()
                Button(role: .destructive) { perform(action) } label: { Label("Delete…", systemImage: action.icon) }
                    .tint(Palette.danger)
                    .accessibilityIdentifier("menu-delete")
            } else {
                Button { perform(action) } label: { Label(action.word, systemImage: action.icon) }
                    .tint(Palette.text)
                    .accessibilityIdentifier("menu-\(action)")
            }
        }
    }
}

/// The title of a conversation, which opens its menu. Drawn again only when its own words change: every redraw replaces
/// the open menu's rows, and a tap on one at that moment is lost, while a run changes the page many times a second.
struct TitleMenu: View, Equatable {
    let title: String
    let subtitle: String
    let actions: [SessionActions.Action]
    /// Looks the session up when it is called: this may be the closure of an earlier redraw.
    let perform: (SessionActions.Action) -> Void

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.title == b.title && a.subtitle == b.subtitle && a.actions == b.actions
    }

    var body: some View {
        Menu {
            SessionMenuItems(actions: actions, perform: perform)
        } label: {
            PageTitle(title: title, subtitle: subtitle, opens: true)
        }
        .menuOrder(.fixed)
        .accessibilityAddTraits(.isHeader)
        .accessibilityHint("Shows what you can do with the session")
        .accessibilityIdentifier("sessionMenu")
    }
}

/// The two questions about a session: its new name, and whether it may go. Alerts: iOS shows a confirmation dialog as a
/// popover without a Cancel.
struct SessionDialogs: ViewModifier {
    @Environment(AppModel.self) private var model
    @Binding var renaming: RemoteSession?
    @Binding var deleting: RemoteSession?
    /// Called as Delete is chosen.
    var onDelete: () -> Void = {}
    @State private var name = ""
    /// The name is in the field: an alert that comes up with it empty keeps Save looking off.
    @State private var ready = false

    private var blank: Bool { name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    func body(content: Content) -> some View {
        content
            .alert("Rename session", isPresented: Binding(get: { renaming != nil && ready }, set: { if !$0 { renaming = nil } }), presenting: renaming) { session in
                TextField("Name", text: $name)
                    .submitLabel(.done)
                    .onSubmit {
                        save(session)
                        renaming = nil
                    }
                    .accessibilityIdentifier("renameField")
                Button("Cancel", role: .cancel) {}
                Button("Save") { save(session) }
                    .disabled(blank)
            }
            .alert(deleting.map { Trash.question($0.title) } ?? "", isPresented: shown($deleting), presenting: deleting) { session in
                Button("Cancel", role: .cancel) {}
                Button("Delete", role: .destructive) {
                    onDelete()
                    Task { await model.delete(session) }
                }
            } message: { _ in
                Text(Trash.explanation(model.current?.platform, on: model.current?.name ?? String(localized: "your computer")))
            }
            .onChange(of: renaming) { _, session in
                if let session { name = session.title }
                ready = session != nil
            }
            .onChange(of: name) {
                let cut = AppModel.cut(name)
                if cut != name { name = cut }
            }
            .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidBeginEditingNotification)) { note in
                guard renaming != nil, let field = note.object as? UITextField else { return }
                // After the tap or the alert has put its own cursor.
                Task { field.selectAll(nil) }
            }
    }

    /// Reads the name as it is now: what an alert's button captured is from when the alert came up.
    private func save(_ session: RemoteSession) {
        let name = name
        Task { await model.rename(session, to: name) }
    }

    private func shown(_ session: Binding<RemoteSession?>) -> Binding<Bool> {
        Binding(get: { session.wrappedValue != nil }, set: { if !$0 { session.wrappedValue = nil } })
    }
}

/// "Archived “Write the README”" with Undo, or why something wasn't done.
struct ListNoteBar: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let note = model.listNote {
            HStack(spacing: 12) {
                Image(systemName: note.undo == nil ? "exclamationmark.circle" : "archivebox")
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .foregroundStyle(note.undo == nil ? Palette.attention : Palette.muted)
                    .accessibilityHidden(true)
                Text(note.text).withoutHyphens()
                    .font(.subheadline)
                    .foregroundStyle(Palette.text)
                    .lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 8)
                    .accessibilityIdentifier("listNote")
                if let undo = note.undo {
                    Button { withAnimation { model.undoArchive(undo) } } label: { Text("Undo").textTarget() }
                        .accessibilityIdentifier("undo")
                }
            }
            .padding(.leading, 16)
            .padding(.trailing, 14)
            .frame(minHeight: 48)
            .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.buttonRadius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.buttonRadius).strokeBorder(Palette.border))
            .padding(.horizontal, 20)
            .padding(.vertical, 6)
            .dynamicTypeSize(...DynamicTypeSize.accessibility3) // it lies over the list
            .transition(.opacity)
        }
    }
}

/// The sessions put away: newest first, whatever their folder.
struct ArchivedView: View {
    @Environment(AppModel.self) private var model
    @State private var renaming: RemoteSession?
    @State private var deleting: RemoteSession?

    private var sessions: [RemoteSession] {
        (model.shownSessions ?? []).filter(\.isArchived).sorted { $0.updatedAt > $1.updatedAt }
    }

    var body: some View {
        let sessions = sessions
        List {
            ForEach(sessions) { SessionLink(session: $0, inArchive: true, renaming: $renaming, deleting: $deleting) }
            if !sessions.isEmpty {
                Text("Archived sessions stay on your computer. Send a message in one and it comes back to the list.")
                    .font(.footnote)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .plainRow(EdgeInsets(top: 24, leading: 28, bottom: 16, trailing: 28))
                    .accessibilityIdentifier("archivedFooter")
            }
        }
        .overlay {
            if sessions.isEmpty {
                Text("No archived sessions.").foregroundStyle(Palette.muted).accessibilityIdentifier("noArchived")
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Palette.bg)
        .environment(\.defaultMinListRowHeight, 1)
        .contentMargins(.top, 6, for: .scrollContent)
        .refreshable { await model.loadSessions() }
        .background(SidewaysIsNoTap())
        .pageHeader(String(localized: "Archived"), sessions.count == 1 ? String(localized: "1 session") : String(localized: "\(sessions.count) sessions"))
        .safeAreaInset(edge: .bottom, spacing: 0) { ListNoteBar().background(Palette.bg) }
        .modifier(SessionDialogs(renaming: $renaming, deleting: $deleting))
    }
}

/// The two lines in the middle of a pushed page's bar.
struct PageTitle: View {
    var title: String
    var subtitle: String
    /// It opens a menu.
    var opens = false
    @Environment(\.titleWidth) private var width

    var body: some View {
        NoWider(most: width) { lines }
            .accessibilityElement(children: .combine)
            // Text in a navigation bar stops growing with the text size; holding it shows it large, as in system bars.
            .accessibilityShowsLargeContentViewer { Text(verbatim: "\(title)\n\(subtitle)") }
    }

    private var lines: some View {
        VStack(spacing: 1) {
            HStack(spacing: 5) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                if opens {
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Palette.muted)
                        .accessibilityHidden(true)
                }
            }
            Text(subtitle)
                .font(.footnote)
                .foregroundStyle(Palette.muted)
                .lineLimit(1)
        }
    }
}

extension View {
    /// The bar of a page behind the list: its two lines, on the page's own colour, with a line below.
    func pageHeader(_ title: String, _ subtitle: String) -> some View {
        pageBar { PageTitle(title: title, subtitle: subtitle).accessibilityAddTraits(.isHeader) }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    Rectangle().fill(Palette.border).frame(height: 1)
                    WaitingBanner()
                    ConnectionBanner()
                }
            }
    }

    func pageBar<Middle: View>(@ViewBuilder _ middle: () -> Middle) -> some View { modifier(PageBar(middle: middle())) }
}

private extension EnvironmentValues {
    /// The room between the buttons of the bar.
    @Entry var titleWidth: CGFloat = .infinity
}

/// The bar asks a title how wide it wants to be and lets it run under the buttons beside it: this one answers with no
/// more than there is.
private struct NoWider: Layout {
    let most: CGFloat

    private func offer(_ proposal: ProposedViewSize) -> ProposedViewSize { .init(width: min(proposal.width ?? most, most), height: proposal.height) }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(offer(proposal)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: .init(width: min(bounds.width, most), height: bounds.height))
    }
}

private struct PageBar<Middle: View>: ViewModifier {
    let middle: Middle
    @State private var width: CGFloat = .infinity

    /// A round button at the edge of the bar, and a little room beside it.
    private static var button: CGFloat { 68 }

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .principal) { middle.environment(\.titleWidth, max(80, width - 2 * Self.button)) } }
            .toolbarBackground(Palette.bg, for: .navigationBar)
            .toolbarBackgroundVisibility(.visible, for: .navigationBar)
            .scrollEdgeEffectHidden(true, for: .top)
    }
}
