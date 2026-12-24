import SwiftUI

/// One session, live: the conversation follows the end while you're there, and stops when you scroll up.
struct ConversationView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let sessionID: String

    @State private var position = ScrollPosition(edge: .bottom)
    @State private var following = true
    @State private var userScrolling = false

    private var store: ConversationStore? {
        model.conversation?.session == sessionID ? model.conversation : nil
    }

    var body: some View {
        Group {
            if let store, store.isLoaded {
                transcript(store)
            } else if let ended = store?.ended {
                ContentUnavailableView("Session ended", systemImage: "stop.circle", description: Text(ended))
            } else {
                ProgressView("Loading the conversation…")
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Palette.bg)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) { header }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let store, store.isLoaded, store.ended == nil {
                ComposerView(store: store)
            }
        }
        .onAppear { model.open(sessionID) }
        .onDisappear { model.close(sessionID) }
    }

    private var title: String {
        store?.state?.title ?? model.sessions?.first { $0.id == sessionID }?.title ?? ""
    }

    private var subtitle: String {
        guard let store, let state = store.state else { return "" }
        let status = store.dialogs.isEmpty ? SessionWords.status(state.status) : String(localized: "Needs approval")
        return "\(state.folder) · \(status)"
    }

    private var header: some View {
        VStack(spacing: 1) {
            Text(title)
                .font(.headline)
                .foregroundStyle(Palette.text)
                .lineLimit(1)
            Text(subtitle)
                .font(.footnote)
                .foregroundStyle(Palette.muted)
                .lineLimit(1)
                .accessibilityIdentifier("conversationStatus")
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    // MARK: The transcript

    private func transcript(_ store: ConversationStore) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if store.more {
                    HStack {
                        Spacer()
                        ProgressView().accessibilityLabel("Loading older messages")
                        Spacer()
                    }
                    .frame(minHeight: Metrics.target)
                    .onAppear { Task { await loadOlder(store) } }
                }
                let rows = store.rows
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    RowView(row: row,
                            toolEdges: toolEdges(rows, i),
                            streaming: isStreaming(store, i, rows.count))
                }
                if !store.dialogs.isEmpty {
                    Label("Waiting for approval on your computer", systemImage: "checkmark.shield")
                        .font(.subheadline)
                        .foregroundStyle(Palette.attention)
                        .frame(minHeight: Metrics.target)
                        .accessibilityIdentifier("waitingApproval")
                }
                if let ended = store.ended {
                    Label(ended, systemImage: "stop.circle")
                        .font(.subheadline)
                        .foregroundStyle(Palette.muted)
                        .accessibilityIdentifier("sessionEnded")
                }
            }
            .scrollTargetLayout()
            .padding(.horizontal, 20)
            .padding(.vertical, 18)
        }
        .scrollPosition($position, anchor: .bottom)
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .onScrollPhaseChange { _, phase in
            userScrolling = phase == .interacting || phase == .decelerating
        }
        .onScrollGeometryChange(for: Bool.self) { g in
            g.contentOffset.y + g.containerSize.height >= g.contentSize.height - 40
        } action: { _, atEnd in
            // Only the person's own scrolling changes whether we follow.
            if userScrolling || atEnd { following = atEnd }
        }
        .onChange(of: store.revision) {
            if following { position.scrollTo(edge: .bottom) }
        }
        .onChange(of: store.state?.status) { old, new in
            if old?.isBusy == true, new?.isBusy == false {
                AccessibilityNotification.Announcement(String(localized: "Reply finished")).post()
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if !following {
                Button {
                    following = true
                    if reduceMotion { position.scrollTo(edge: .bottom) } else { withAnimation(.easeOut(duration: 0.15)) { position.scrollTo(edge: .bottom) } }
                } label: {
                    Label("Jump to latest", systemImage: "arrow.down")
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 14)
                        .frame(minHeight: Metrics.target)
                        .background(Palette.raised, in: Capsule())
                        .overlay(Capsule().strokeBorder(Palette.border))
                }
                .foregroundStyle(Palette.text)
                .padding(16)
                .accessibilityIdentifier("jumpToLatest")
            }
        }
        .accessibilityIdentifier("transcript")
    }

    private func loadOlder(_ store: ConversationStore) async {
        let keep = store.rows.first?.id
        await model.loadOlder()
        if let keep { position.scrollTo(id: keep, anchor: .top) }
    }

    private func isStreaming(_ store: ConversationStore, _ i: Int, _ count: Int) -> Bool {
        i == count - 1 && (store.state?.status.isBusy ?? false)
    }

    /// Consecutive tool rows share their hairlines, as in the design.
    private func toolEdges(_ rows: [Row], _ i: Int) -> ToolEdges {
        guard case .tool = rows[i].item else { return [] }
        var edges: ToolEdges = [.bottom]
        if i == 0 || !rows[i - 1].isTool { edges.insert(.top) }
        return edges
    }
}

struct ToolEdges: OptionSet {
    let rawValue: Int
    static let top = ToolEdges(rawValue: 1)
    static let bottom = ToolEdges(rawValue: 2)
}

extension Row {
    var isTool: Bool {
        if case .tool = item { return true }
        return false
    }
}

/// One row; it observes only its own item, so streaming into it redraws nothing else.
struct RowView: View {
    let row: Row
    let toolEdges: ToolEdges
    let streaming: Bool

    var body: some View {
        switch row.item {
        case let .user(_, text, images):
            UserBubble(text: text, images: images.count)
        case .text(_, let markdown):
            MarkdownView(markdown: markdown, cursor: streaming)
                .equatable()
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(streaming ? .updatesFrequently : [])
        case let .thinking(_, text, seconds):
            ThinkingRow(text: text, seconds: seconds, streaming: streaming)
        case .tool(let tool):
            ToolRow(tool: tool, edges: toolEdges)
        case let .note(_, text, tone):
            Label(text, systemImage: tone == "error" ? "exclamationmark.triangle" : "info.circle")
                .font(.subheadline)
                .foregroundStyle(tone == "error" ? Palette.danger : Palette.muted)
                .accessibilityIdentifier("note")
        }
    }
}

struct UserBubble: View {
    var text: String
    var images: Int

    var body: some View {
        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .leading, spacing: 4) {
                if images > 0 {
                    Label(images == 1 ? String(localized: "1 photo") : String(localized: "\(images) photos"), systemImage: "photo")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                }
                Text(text)
                    .font(.body)
                    .foregroundStyle(Palette.text)
                    .textSelection(.enabled)
            }
            .padding(.horizontal, 15)
            .padding(.vertical, 10)
            .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.bubbleRadius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.bubbleRadius).strokeBorder(Palette.border))
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(String(localized: "You: \(text)"))
    }
}

struct ThinkingRow: View {
    var text: String
    var seconds: Double?
    var streaming: Bool
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { open.toggle() } label: {
                HStack(spacing: 6) {
                    Text(label)
                    Image(systemName: open ? "chevron.up" : "chevron.down")
                        .font(.caption)
                        .accessibilityHidden(true)
                }
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
                .frame(minHeight: Metrics.target)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? String(localized: "Shown") : String(localized: "Hidden"))
            .accessibilityHint("Shows or hides the thinking")
            if open {
                Text(text)
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                    .padding(.leading, 12)
                    .overlay(alignment: .leading) { Rectangle().fill(Palette.border).frame(width: 2) }
            }
        }
    }

    private var label: String {
        if let seconds { return String(localized: "Thought for \(Int(seconds.rounded()))s") }
        return streaming ? String(localized: "Thinking…") : String(localized: "Thought")
    }
}

struct ToolRow: View {
    var tool: RemoteItem.Tool
    var edges: ToolEdges
    @State private var open = false
    @State private var firstSeen = Date()

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { if hasOutput { open.toggle() } } label: {
                HStack(spacing: 10) {
                    icon
                        .frame(width: 18, height: 18)
                        .foregroundStyle(tool.state == "error" ? Palette.danger : Palette.muted)
                        .accessibilityHidden(true)
                    Text(verb)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(tool.state == "error" ? Palette.danger : Palette.text)
                    Text(tool.title)
                        .font(.code)
                        .foregroundStyle(Palette.muted)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    trailing
                        .font(.footnote)
                }
                .frame(minHeight: Metrics.target)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(accessibilityText)
            .accessibilityHint(hasOutput ? String(localized: "Shows or hides the output") : "")
            if open, let output = tool.output {
                ScrollView(.horizontal) {
                    Text(output.isEmpty ? " " : output)
                        .font(.code)
                        .foregroundStyle(Palette.text)
                        .fixedSize(horizontal: true, vertical: false)
                        .padding(10)
                        .textSelection(.enabled)
                }
                .background(Palette.bgSunken, in: RoundedRectangle(cornerRadius: Metrics.radius))
                .padding(.bottom, 10)
            }
        }
        .overlay(alignment: .top) { if edges.contains(.top) { hairline } }
        .overlay(alignment: .bottom) { if edges.contains(.bottom) { hairline } }
        // The rows of one run of tools sit together.
        .padding(.top, edges.contains(.top) ? 0 : -14)
    }

    private var hairline: some View {
        Rectangle().fill(Palette.border).frame(height: 1)
    }

    private var hasOutput: Bool { !(tool.output ?? "").isEmpty }

    private var verb: String {
        switch tool.name {
        case "read": String(localized: "Read")
        case "edit": String(localized: "Edit")
        case "write": String(localized: "Write")
        case "bash": String(localized: "Run")
        default: tool.name.prefix(1).uppercased() + tool.name.dropFirst()
        }
    }

    @ViewBuilder
    private var icon: some View {
        switch tool.name {
        case "read": Image(systemName: "doc")
        case "edit", "write": Image(systemName: "pencil")
        case "bash": PromptMark().stroke(style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
        default: Image(systemName: "wrench.and.screwdriver")
        }
    }

    @ViewBuilder
    private var trailing: some View {
        if tool.state == "running" {
            TimelineView(.periodic(from: firstSeen, by: 1)) { context in
                Text("\(Int(context.date.timeIntervalSince(firstSeen)))s")
                    .foregroundStyle(Palette.accent)
                    .monospacedDigit()
            }
        } else if let change = tool.change {
            Text(change.removed > 0 ? "+\(change.added) −\(change.removed)" : "+\(change.added)")
                .foregroundStyle(Palette.muted)
        } else if let s = tool.seconds {
            Text(Self.duration(s)).foregroundStyle(Palette.muted)
        } else if tool.state == "error" {
            Text("Failed").foregroundStyle(Palette.danger)
        }
    }

    static func duration(_ s: Double) -> String {
        s < 10 ? String(format: "%.1fs", s) : "\(Int(s.rounded()))s"
    }

    private var accessibilityText: String {
        var parts = ["\(verb) \(tool.title)"]
        switch tool.state {
        case "running": parts.append(String(localized: "running"))
        case "error": parts.append(String(localized: "failed"))
        default: break
        }
        if let change = tool.change { parts.append(String(localized: "\(change.added) lines added, \(change.removed) removed")) }
        return parts.joined(separator: ", ")
    }
}
