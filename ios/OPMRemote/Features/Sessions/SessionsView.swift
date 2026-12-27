import SwiftUI

/// The paired computer's sessions, grouped by folder, newest first.
struct SessionsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @Binding var showSettings: Bool
    @Binding var showNew: Bool
    /// Nothing is pushed over it.
    var isFront: Bool
    /// The Offline screen is over it. The list isn't there then: only hidden, VoiceOver finds it again after a way back
    /// from a page.
    var covered: Bool
    var open: (Screen) -> Void
    @State private var query = ""
    @FocusState private var typing: Bool
    @State private var renaming: RemoteSession?
    @State private var deleting: RemoteSession?
    @State private var offset: CGFloat = 0
    @State private var headerHeight: CGFloat = 0
    @State private var searchHeight: CGFloat = 0

    /// The header and the search field are out of sight, and the waiting sessions, first in the list, are about to be.
    private var scrolled: Bool { offset > headerHeight + searchHeight + 24 }

    private var searching: Bool { typing || !query.isEmpty }

    var body: some View {
        VStack(spacing: 0) {
            // Holds the list off the status bar, so that its margins are the same with and without the banner.
            Palette.bg.frame(height: 1)
            // Once the waiting sessions may be out of sight, this says so instead. Beside the list, not over it: VoiceOver
            // would find the rows underneath.
            if scrolled, !covered { WaitingBanner() }
            if covered { Palette.bg } else { list }
        }
        .background(Palette.bg)
        .navigationTitle("Sessions") // what the way back is called
        .toolbar(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                if !covered { ListNoteBar() }
                if !searching, !covered {
                    Button { showNew = true } label: { Label("New session", systemImage: "plus") }
                        .buttonStyle(WideButtonStyle(primary: true))
                        .disabled(!model.isConnected)
                        .opacity(model.isConnected ? 1 : 0.45)
                        .accessibilityIdentifier("newSession")
                        .padding(.horizontal, 20)
                        .padding(.vertical, 10)
                }
            }
            .background(Palette.bg)
        }
        .modifier(SwipeIn(on: isFront, searching: searching, open: open))
        .modifier(SessionDialogs(renaming: $renaming, deleting: $deleting))
    }

    private var list: some View {
        List {
            header
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerHeight = $0 }
                .plainRow(EdgeInsets(top: 3, leading: 20, bottom: 14, trailing: 20))
            search
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { searchHeight = $0 }
                .plainRow(EdgeInsets(top: 0, leading: 20, bottom: 6, trailing: 20))
            // A search may hide the waiting session.
            if !query.isEmpty { WaitingBanner().plainRow(EdgeInsets()) }
            ForEach(model.closed) { closed in
                ClosedSessionCard(closed: closed) { model.dismissClosed(closed.id) }
                    .listRowSeparator(.hidden)
                    .listRowBackground(Palette.bg)
                    .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 8, trailing: 20))
            }
            content
        }
        .onChange(of: isFront ? model.closed.map(\.id) : [], initial: true) { if isFront { model.sawCards() } }
        // The card is at the top: a list left scrolled down starts there again.
        .id(model.closed.first?.id)
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Palette.bg)
        .environment(\.defaultMinListRowHeight, 1)
        .scrollDismissesKeyboard(.immediately)
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y + $0.contentInsets.top } action: { _, y in offset = y }
        .refreshable { await model.loadSessions() }
        .background(SidewaysIsNoTap())
    }

    private var header: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Sessions")
                    .font(.largeTitle.bold())
                    .foregroundStyle(Palette.text)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityActions {
                        if let back = model.backTo { Button("Back to \(back.title)") { open(.session(back.id)) } }
                    }
                    .accessibilityIdentifier("sessionsTitle")
                StatusLine()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button { showSettings = true } label: { LineIcon.sliders.drawn() }
                .buttonStyle(CircleButtonStyle())
                .accessibilityLabel("Settings")
                .accessibilityIdentifier("settings")
        }
    }

    private var search: some View {
        HStack(spacing: 9) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(Palette.muted)
                .accessibilityHidden(true)
            TextField("Search", text: $query, prompt: Text("Search").foregroundStyle(Palette.muted))
                .focused($typing)
                .foregroundStyle(Palette.text)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .submitLabel(.search)
                .accessibilityLabel("Search sessions")
                .accessibilityIdentifier("searchSessions")
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(Palette.muted)
                        .frame(width: Metrics.target, height: Metrics.target)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Clear search")
                .padding(.trailing, -14)
            }
        }
        .font(.body)
        .padding(.horizontal, 14)
        .frame(minHeight: Metrics.target)
        .background(Palette.raised, in: RoundedRectangle(cornerRadius: 13))
    }

    @ViewBuilder
    private var content: some View {
        if let sessions = model.shownSessions {
            let archived = sessions.filter(\.isArchived).count
            let groups = Self.groups(sessions, matching: query)
            if sessions.isEmpty {
                message(String(localized: "No sessions yet"),
                        String(localized: "Start one here, or in OPM Desktop on \(model.current?.name ?? "your computer")."),
                        icon: "text.bubble")
            } else if groups.isEmpty, !query.isEmpty {
                message(String(localized: "Nothing matches “\(query)”"), nil, icon: "magnifyingglass")
            } else {
                ForEach(groups) { group in
                    HStack(spacing: 8) {
                        Image(systemName: group.archived ? "archivebox" : "folder").accessibilityHidden(true)
                        Text(group.folder)
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.muted)
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                    .plainRow(EdgeInsets(top: 16, leading: 20, bottom: 4, trailing: 20))
                    ForEach(group.sessions) { s in
                        SessionLink(session: s, inArchive: group.archived, renaming: $renaming, deleting: $deleting)
                    }
                }
                if archived > 0, query.isEmpty { archivedRow(archived) }
            }
        } else if let error = model.sessionsError {
            VStack(alignment: .leading, spacing: 12) {
                Text(error).foregroundStyle(Palette.danger)
                Button { Task { await model.loadSessions() } } label: { Text("Try again").textTarget() }
            }
            .listRowBackground(Palette.bg)
            .listRowSeparator(.hidden)
        } else {
            HStack(spacing: 10) {
                ProgressView()
                Text("Loading sessions…").foregroundStyle(Palette.muted)
            }
            .frame(maxWidth: .infinity, minHeight: 120)
            .listRowBackground(Palette.bg)
            .listRowSeparator(.hidden)
            .accessibilityElement(children: .combine)
        }
    }

    private func archivedRow(_ count: Int) -> some View {
        NavigationLink(value: Screen.archived) {
            HStack(spacing: 12) {
                // At the largest text the word needs the room.
                if !typeSize.isAccessibilitySize {
                    Image(systemName: "archivebox").foregroundStyle(Palette.muted).accessibilityHidden(true)
                }
                Text("Archived").withoutHyphens().font(.body.weight(.medium)).foregroundStyle(Palette.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text("\(count)").font(.subheadline).foregroundStyle(Palette.muted)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.muted)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 52)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Archived")
            .accessibilityValue(count == 1 ? String(localized: "1 session") : String(localized: "\(count) sessions"))
        }
        .navigationLinkIndicatorVisibility(.hidden)
        .overlay(alignment: .top) { Rectangle().fill(Palette.border).frame(height: 1) }
        .plainRow(EdgeInsets(top: 12, leading: 20, bottom: 0, trailing: 20))
        .accessibilityIdentifier("archived")
    }

    private func message(_ title: String, _ detail: String?, icon: String) -> some View {
        ContentUnavailableView {
            Label(title, systemImage: icon)
        } description: {
            if let detail { Text(detail) }
        }
        .listRowBackground(Palette.bg)
        .listRowSeparator(.hidden)
    }

    struct Group: Equatable, Identifiable {
        var folder: String
        var sessions: [RemoteSession]
        /// The archived ones a search found, whatever their folders.
        var archived = false
        var id: String { archived ? "archived" : "folder \(folder)" }
    }

    /// Folders in the order of their newest session; sessions newest first. What waits for an answer comes before both.
    /// Archived sessions show only in a search, as the last group.
    nonisolated static func groups(_ sessions: [RemoteSession], matching query: String) -> [Group] {
        let q = query.trimmingCharacters(in: .whitespaces)
        let matching = sessions
            .filter { q.isEmpty || $0.title.localizedCaseInsensitiveContains(q) || $0.folder.localizedCaseInsensitiveContains(q) }
            .sorted { ($0.waiting > 0 ? 1 : 0, $0.updatedAt) > ($1.waiting > 0 ? 1 : 0, $1.updatedAt) }
        var order: [String] = []
        var by: [String: [RemoteSession]] = [:]
        for s in matching where !s.isArchived {
            if by[s.folder] == nil { order.append(s.folder) }
            by[s.folder, default: []].append(s)
        }
        let archived = q.isEmpty ? [] : matching.filter(\.isArchived)
        return order.map { Group(folder: $0, sessions: by[$0] ?? []) }
            + (archived.isEmpty ? [] : [Group(folder: String(localized: "Archived"), sessions: archived, archived: true)])
    }
}

extension View {
    /// A row with these margins and nothing of the list's own.
    func plainRow(_ insets: EdgeInsets) -> some View {
        listRowInsets(insets).listRowSeparator(.hidden).listRowBackground(Palette.bg)
    }
}

/// A session that went away on the computer while the phone showed it, with the message that was still in its box.
struct ClosedSessionCard: View {
    var closed: ClosedSession
    var dismiss: () -> Void

    static func title(_ closed: ClosedSession) -> String {
        if let said = closed.said { return said }
        guard let title = closed.title else { return String(localized: "The session was closed on the computer.") }
        return String(localized: "“\(title)” was closed on the computer.")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                Text(Self.title(closed))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 12)
                    .accessibilityIdentifier("closedSession")
                Button(action: dismiss) {
                    Image(systemName: "xmark")
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge) // stays inside its target
                        .foregroundStyle(Palette.muted)
                        .frame(width: Metrics.target, height: Metrics.target)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Dismiss")
                .accessibilityIdentifier("dismissClosed")
            }
            if closed.hasMessage {
                Text(closed.maybeSent ? "This message may not have been sent:" : "This message wasn’t sent:")
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
            }
            if !closed.photos.isEmpty { UnsentPhotos(photos: closed.photos) }
            if closed.unready > 0 {
                Text(closed.unready == 1 ? String(localized: "One photo wasn’t ready yet, so it isn’t here. Add it again.")
                    : String(localized: "\(closed.unready) photos weren’t ready yet, so they aren’t here. Add them again."))
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("unreadyPhotos")
            }
            if let unsent = closed.unsent {
                Text(unsent)
                    .font(.body)
                    .foregroundStyle(Palette.text)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("unsentMessage")
                CopyButton(text: unsent) { copied in
                    Label(copied ? String(localized: "Copied") : String(localized: "Copy message"), systemImage: copied ? "checkmark" : "doc.on.doc").textTarget()
                }
                    .accessibilityIdentifier("copyUnsent")
            } else if closed.hasMessage {
                Color.clear.frame(height: 4)
            } else if closed.said == nil {
                Text("If it’s still in the list, open it again to go on.")
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                    .padding(.bottom, 12)
            } else {
                Color.clear.frame(height: 4)
            }
        }
        .buttonStyle(.borderless) // in a list row, each button takes only its own taps
        .padding(.leading, 14)
        .padding(.trailing, 4)
        .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.radius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.border))
        .accessibilityElement(children: .contain)
    }
}

/// "Connected to Studio Mac", or how the link stands.
struct StatusLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        HStack(spacing: 7) {
            Circle().fill(color).frame(width: 8, height: 8)
                .accessibilityHidden(true)
            Text(text)
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("statusLine")
    }

    private var name: String { model.current?.name ?? String(localized: "your computer") }

    private var text: String {
        if let note = model.linkNote, model.link != .connected { return note }
        return switch model.link {
        case .connected: String(localized: "Connected to \(name)")
        case .idle, .connecting: String(localized: "Connecting to \(name)…")
        case .reconnecting: String(localized: "Reconnecting to \(name)…")
        case .offline: String(localized: "Can’t reach \(name)")
        case .blocked(let message): message
        }
    }

    private var color: Color {
        switch model.link {
        case .connected: Palette.connected
        case .offline, .blocked: Palette.danger
        default: Palette.muted
        }
    }
}

struct SessionRow: View {
    var session: RemoteSession
    /// Among the archived ones, the folder takes the place of how it ended.
    var inArchive = false
    @Environment(\.dynamicTypeSize) private var typeSize

    /// One line at the usual sizes; larger text wraps instead of being cut.
    private var lines: Int { typeSize > .large ? 3 : 1 }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            Circle()
                .fill(dot ?? .clear)
                .frame(width: 9, height: 9)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(session.title).withoutHyphens()
                    .font(.body.weight(.medium))
                    .foregroundStyle(Palette.text)
                    .lineLimit(lines)
                subtitle.withoutHyphens()
                    .font(.footnote)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(lines)
                if typeSize.isAccessibilitySize { time }
            }
            if !typeSize.isAccessibilitySize {
                Spacer(minLength: 8)
                time
            }
        }
        .frame(minHeight: Metrics.target)
        .padding(.vertical, 11)
        .accessibilityElement(children: .combine)
    }

    private var time: some View {
        Text(RelativeTime.short(session.updated))
            .font(.footnote)
            .foregroundStyle(Palette.muted)
    }

    private var dot: Color? {
        if session.waiting > 0 { return Palette.attention }
        if session.status.isBusy { return Palette.accent }
        return nil
    }

    private var subtitle: Text {
        let activity = session.activity.map { " · \($0)" } ?? ""
        if session.waiting > 0 {
            return Text("\(Text(SessionWords.waiting(session)).foregroundStyle(Palette.attention).fontWeight(.semibold))\(activity)")
        }
        if session.status.isBusy {
            return Text("\(Text(SessionWords.status(session.status)).foregroundStyle(Palette.accent).fontWeight(.semibold))\(activity)")
        }
        if inArchive { return Text(session.folder) }
        return switch session.ended {
        case "stopped": Text("Stopped")
        case "failed": Text("Failed").foregroundStyle(Palette.attention).fontWeight(.semibold)
        default: Text(session.open ? SessionWords.status(session.status) : String(localized: "Finished"))
        }
    }
}

enum SessionWords {
    /// What it waits for. An older computer doesn't say; what it asks is nearly always a permission.
    static func waiting(_ session: RemoteSession?) -> String {
        session?.waitingFor == "question" ? String(localized: "Has a question") : String(localized: "Needs approval")
    }

    static func waiting(_ dialog: RemoteDialog) -> String {
        ToolApproval(dialog) == nil ? String(localized: "Has a question") : String(localized: "Needs approval")
    }

    static func waitingThere(_ session: RemoteSession?) -> String {
        session?.waitingFor == "question" ? String(localized: "Waiting for an answer on your computer") : String(localized: "Waiting for approval on your computer")
    }

    static func status(_ status: RemoteStatus) -> String {
        switch status {
        case .running: String(localized: "Working")
        case .compacting: String(localized: "Compacting")
        case .retrying: String(localized: "Retrying")
        case .exited: String(localized: "Ended")
        default: String(localized: "Ready")
        }
    }
}
