import SwiftUI

/// The paired computer's sessions, grouped by folder, newest first.
struct SessionsView: View {
    @Environment(AppModel.self) private var model
    @Binding var showSettings: Bool
    @State private var query = ""

    var body: some View {
        List {
            StatusLine()
                .listRowSeparator(.hidden)
                .listRowBackground(Palette.bg)
                .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 8, trailing: 20))
            content
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Palette.bg)
        .navigationTitle("Sessions")
        .searchable(text: $query, prompt: "Search")
        .refreshable { await model.loadSessions() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { showSettings = true } label: {
                    Image(systemName: "slider.horizontal.3")
                        .foregroundStyle(Palette.text)
                }
                .accessibilityLabel("Settings")
                .accessibilityIdentifier("settings")
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if let sessions = model.sessions {
            let groups = Self.groups(sessions, matching: query)
            if sessions.isEmpty {
                message(String(localized: "No sessions yet"),
                        String(localized: "Start one in OPM Desktop on \(model.current?.name ?? "your computer") and it shows here."),
                        icon: "text.bubble")
            } else if groups.isEmpty {
                message(String(localized: "Nothing matches “\(query)”"), nil, icon: "magnifyingglass")
            } else {
                ForEach(groups, id: \.folder) { group in
                    Section {
                        ForEach(group.sessions) { s in
                            NavigationLink(value: s.id) { SessionRow(session: s) }
                                .listRowBackground(Palette.bg)
                                .listRowSeparator(.hidden)
                                .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 16))
                                .accessibilityIdentifier("session-\(s.id)")
                        }
                    } header: {
                        Label(group.folder, systemImage: "folder")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Palette.muted)
                            .textCase(nil)
                    }
                }
            }
        } else if let error = model.sessionsError {
            VStack(alignment: .leading, spacing: 12) {
                Text(error).foregroundStyle(Palette.danger)
                Button("Try again") { Task { await model.loadSessions() } }
                    .frame(minHeight: Metrics.target)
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

    private func message(_ title: String, _ detail: String?, icon: String) -> some View {
        ContentUnavailableView {
            Label(title, systemImage: icon)
        } description: {
            if let detail { Text(detail) }
        }
        .listRowBackground(Palette.bg)
        .listRowSeparator(.hidden)
    }

    struct Group: Equatable {
        var folder: String
        var sessions: [RemoteSession]
    }

    /// Folders in the order of their newest session; sessions newest first.
    nonisolated static func groups(_ sessions: [RemoteSession], matching query: String) -> [Group] {
        let q = query.trimmingCharacters(in: .whitespaces)
        let matching = sessions
            .filter { q.isEmpty || $0.title.localizedCaseInsensitiveContains(q) || $0.folder.localizedCaseInsensitiveContains(q) }
            .sorted { $0.updatedAt > $1.updatedAt }
        var order: [String] = []
        var by: [String: [RemoteSession]] = [:]
        for s in matching {
            if by[s.folder] == nil { order.append(s.folder) }
            by[s.folder, default: []].append(s)
        }
        return order.map { Group(folder: $0, sessions: by[$0] ?? []) }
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
                Text(session.title)
                    .font(.body.weight(.medium))
                    .foregroundStyle(Palette.text)
                    .lineLimit(lines)
                subtitle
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
        .padding(.vertical, 11)
        .frame(minHeight: Metrics.target)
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
            return Text("\(Text("Needs approval").foregroundStyle(Palette.attention).fontWeight(.semibold))\(activity)")
        }
        if session.status.isBusy {
            return Text("\(Text(SessionWords.status(session.status)).foregroundStyle(Palette.accent).fontWeight(.semibold))\(activity)")
        }
        return Text(session.open ? SessionWords.status(session.status) : String(localized: "Finished"))
    }
}

enum SessionWords {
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
