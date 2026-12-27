import SwiftUI

/// One session, live: the conversation follows the end while you're there, and stops when you scroll up.
struct ConversationView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let sessionID: String

    /// Positioned at the end, the view holds on to it as text arrives; any scrolling by the reader lets go.
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var loaderShown = false
    @State private var loadingOlder = false
    @State private var atEnd = true
    @State private var viewHeight: CGFloat = 0
    @State private var height: CGFloat = 0
    @State private var taps = TapGuard()
    /// The computer waits for an answer to something this version can't show.
    @State private var askedThere = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.verticalSizeClass) private var room
    @State private var keyboard = false
    @Environment(\.dismiss) private var dismiss
    @State private var renaming: RemoteSession?
    @State private var deleting: RemoteSession?
    @State private var photoPages = PhotoPages()

    private var following: Bool { position.edge == .bottom }

    private var store: ConversationStore? {
        model.conversation?.session == sessionID ? model.conversation : nil
    }

    var body: some View {
        Group {
            if let store, store.isLoaded {
                // The composer sits below the transcript, not in its safe area: a scroll view that holds on to its end
                // overshoots by the height of a bottom inset.
                // A question waits while a photo is being taken or chosen.
                let asked = photoPages.isOpen ? nil : store.asked
                VStack(spacing: 0) {
                    // The card takes the room it needs and scrolls when that isn't enough; the transcript gets the rest.
                    transcript(store)
                        .frame(minHeight: asked == nil ? nil : leastTranscript)
                        .layoutPriority(asked == nil ? 0 : -1)
                    if store.ended == nil, let problem = store.problem {
                        ProblemView(message: problem) { model.watchAgain() }
                            .padding(.horizontal, 20)
                            .background(Palette.bg)
                    }
                    if asked == nil, let note = model.answerNote, note.session == sessionID { AnswerNoteView(note: note) }
                    if let dialog = asked {
                        // Another turn is another card: nothing of the last one, a finger on it included, carries over.
                        AskCard(store: store, dialog: dialog, turn: store.turn, taps: taps, afterPage: photoPages.hasJustClosed)
                            .id(store.turn)
                    } else if store.ended == nil {
                        ComposerView(store: store, onSend: { position.scrollTo(edge: .bottom) })
                    } else {
                        EndedPanel(store: store)
                    }
                }
                // The room there is, whatever is in it.
                .frame(minHeight: 0, maxHeight: .infinity, alignment: .bottom)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                .background(TouchWatch(taps: taps))
            } else if let store, store.ended != nil {
                EndedPanel(store: store).frame(maxHeight: .infinity, alignment: .bottom)
            } else if let problem = store?.problem {
                ProblemView(message: problem) { model.watchAgain() }
                    .padding(20)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            } else if model.link.isOut {
                Text("The conversation shows here when it’s back.")
                    .foregroundStyle(Palette.muted)
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ProgressView("Loading the conversation…")
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Palette.bg)
        .pageBar { header }
        .toolbar {
            if let store, store.isLoaded, store.ended == nil {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink(value: Screen.changes(session: sessionID, item: nil)) { LineIcon.document.drawn(20).foregroundStyle(Palette.text) }
                        .accessibilityLabel("See code changes")
                        .accessibilityIdentifier("seeChanges")
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                Rectangle().fill(Palette.border).frame(height: 1)
                // Typing sideways or in very large text leaves room for the field and its button alone.
                if !(keyboard && (room == .compact || typeSize.isAccessibilitySize)) { WaitingBanner() }
                ConnectionBanner()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboard = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
        .task(id: waitsForSomethingElse) {
            askedThere = false
            // The list and the conversation don't change at the same moment.
            guard waitsForSomethingElse, (try? await Task.sleep(for: .seconds(2))) != nil else { return }
            askedThere = true
        }
        // Over a newer question, the line about the last one would read as if it were about this one.
        .onChange(of: store?.asked?.id) { _, asked in if asked != nil { model.answerNote = nil } }
        .onAppear { model.open(sessionID) } // `MainView` closes it once it is off the path: a subagent's page may cover it
        .modifier(SessionDialogs(renaming: $renaming, deleting: $deleting, onDelete: { dismiss() }))
        .photoPages(photoPages, for: sessionID)
    }

    /// The session as the list has it, with what the open conversation knows better.
    private var session: RemoteSession? {
        guard var s = model.shownSessions?.first(where: { $0.id == sessionID }) else { return nil }
        if let store, let state = store.state, store.ended == nil {
            s.title = state.title
            s.status = state.status
            s.waiting = max(store.dialogs.count, askedThere ? s.waiting : 0)
        }
        return s
    }

    private func perform(_ action: SessionActions.Action, on session: RemoteSession) {
        switch action {
        case .stop: Task { await model.stop() }
        case .rename: renaming = session
        case .delete: deleting = session
        case .unarchive: model.unarchive(session)
        case .archive:
            dismiss()
            model.archive(session)
        }
    }

    /// Room for some of the conversation above the card, unless the text is so large that the card needs it all.
    private var leastTranscript: CGFloat {
        height > 420 && !typeSize.isAccessibilitySize ? 120 : 0
    }

    private var waitsForSomethingElse: Bool {
        guard let store, store.isLoaded, store.dialogs.isEmpty, store.ended == nil else { return false }
        return (model.sessions?.first { $0.id == sessionID }?.waiting ?? 0) > 0
    }

    private var title: String {
        store?.state?.title ?? model.sessions?.first { $0.id == sessionID }?.title ?? ""
    }

    private var subtitle: String {
        guard let store, let state = store.state else { return "" }
        let status = if model.link.isOut { String(localized: "Not connected") }
            else if let asked = store.asked { SessionWords.waiting(asked) }
            else if askedThere { SessionWords.waiting(model.sessions?.first { $0.id == sessionID }) }
            else { SessionWords.status(state.status) }
        return "\(state.folder) · \(status)"
    }

    @ViewBuilder
    private var header: some View {
        let actions = session.map { model.actions(for: $0).menu } ?? []
        if !actions.isEmpty {
            TitleMenu(title: title, subtitle: subtitle, actions: actions) { action in
                if let session { perform(action, on: session) }
            }
            .equatable()
        } else {
            PageTitle(title: title, subtitle: subtitle).accessibilityAddTraits(.isHeader).accessibilityIdentifier("sessionTitle")
        }
    }

    // MARK: The transcript

    private func transcript(_ store: ConversationStore) -> some View {
        ScrollView {
            // Not a lazy stack: that one guesses the heights of what it hasn't drawn, and after a very long answer the end
            // was not where it took it to be. The conversation opened in the middle, or went blank.
            VStack(alignment: .leading, spacing: 14) {
                Color.clear.frame(height: 4)
                if store.more, let problem = store.olderProblem {
                    ProblemView(message: problem) { Task { await loadOlder(store, again: true) } }
                        .padding(.horizontal, 20)
                } else if store.more {
                    HStack {
                        Spacer()
                        ProgressView().accessibilityLabel("Loading older messages")
                        Spacer()
                    }
                    .frame(minHeight: Metrics.target)
                    .onScrollVisibilityChange(threshold: 0.01) { shown in
                        loaderShown = shown
                        if shown { Task { await loadOlder(store) } }
                    }
                    .onDisappear { loaderShown = false }
                }
                let blocks = store.blocks
                ForEach(Array(blocks.enumerated()), id: \.element.id) { i, block in
                    BlockView(block: block, before: i > 0 ? blocks[i - 1].rows.last : nil,
                              after: i + 1 < blocks.count ? blocks[i + 1].rows.first : nil,
                              store: store, writing: i == blocks.count - 1 && isStreaming(store))
                        .equatable()
                }
                if askedThere {
                    Label(SessionWords.waitingThere(model.sessions?.first { $0.id == sessionID }), systemImage: "checkmark.shield")
                        .font(.subheadline)
                        .foregroundStyle(Palette.attention)
                        .frame(maxWidth: .infinity, minHeight: Metrics.target, alignment: .leading)
                        .padding(.horizontal, 20)
                        .accessibilityIdentifier("waitingApproval")
                }
                Color.clear.frame(height: 4)
            }
            // The margins are on the rows and in the stack, not around it: the scroll position lines up with the stack's
            // own edges, so padding here would show as an offset.
            .scrollTargetLayout()
            // At least as tall as the view: held at its end, shorter content would sit a header's height too low.
            .frame(minHeight: viewHeight, alignment: .top)
        }
        // A new epoch is a new conversation, with other ids: a place in the old one means nothing, so start at the end.
        .id(store.epoch)
        .onChange(of: store.epoch) { position = ScrollPosition(edge: .bottom) }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: CGFloat.self) { $0.containerSize.height } action: { _, height in
            viewHeight = height
        }
        // At the end it stays there: as text arrives, and as the keyboard takes room.
        .onScrollGeometryChange(for: [CGFloat].self) { [$0.contentSize.height, $0.containerSize.height] } action: { _, _ in
            if following { position.scrollTo(edge: .bottom) }
        }
        .onScrollGeometryChange(for: Bool.self) { g in
            g.visibleRect.maxY >= g.contentSize.height - 40
        } action: { _, end in
            atEnd = end
        }
        // Opening, the header's height can arrive after the place at the end: all of it fits, and its start is under the
        // header with nothing to scroll.
        .onScrollGeometryChange(for: Bool.self) { g in
            g.contentSize.height <= g.containerSize.height + 1 && g.contentOffset.y + g.contentInsets.top > 1
        } action: { _, hidden in
            if hidden, following { position.scrollTo(edge: .bottom) }
        }
        .onScrollPhaseChange { _, phase in
            // Scrolled back to the end: hold on to it again.
            if phase == .idle, atEnd, !following { position.scrollTo(edge: .bottom) }
        }
        .onChange(of: store.state?.status) { old, new in
            if old?.isBusy == true, new?.isBusy == false {
                AccessibilityNotification.Announcement(String(localized: "Reply finished")).post()
            }
        }
        // Before the overlay: outside it, this would replace the button's own identifier.
        .accessibilityIdentifier("transcript")
        .overlay(alignment: .bottomTrailing) {
            if !following && !atEnd {
                Button {
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { position.scrollTo(edge: .bottom) }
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
    }

    /// Page after page, for as long as the row that says so is in view.
    private func loadOlder(_ store: ConversationStore, again: Bool = false) async {
        guard !loadingOlder else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        var asked = again
        while asked || (loaderShown && store.olderProblem == nil), store.more, let first = store.rows.first?.id {
            asked = false
            await model.loadOlder { loaderShown }
            if store.rows.first?.id != first, !following { position.scrollTo(id: first, anchor: .top) }
            // Until it is laid out.
            guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
        }
    }

    private func isStreaming(_ store: ConversationStore) -> Bool {
        // While Pi waits for an answer, nothing is being written.
        (store.state?.status.isBusy ?? false) && store.asked == nil && !askedThere
    }
}

/// Some rows of the conversation. All of them are laid out, so what arrives may only touch its own block: a new word
/// would otherwise go through every row there is.
private struct BlockView: View, @MainActor Equatable {
    let block: ConversationStore.Block
    let before: Row?
    let after: Row?
    let store: ConversationStore
    /// The last row is being written.
    let writing: Bool

    static func == (a: Self, b: Self) -> Bool {
        a.block == b.block && a.before === b.before && a.after === b.after && a.store === b.store && a.writing == b.writing
    }

    var body: some View {
        let rows = block.rows
        VStack(alignment: .leading, spacing: 14) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                RowView(row: row, store: store,
                        toolEdges: toolEdges(row, i > 0 ? rows[i - 1] : before, i + 1 < rows.count ? rows[i + 1] : after),
                        streaming: writing && i == rows.count - 1)
                    // Full width, so keeping a row in view never moves the transcript sideways.
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20)
            }
        }
    }

    /// One line above and one below a run of tools, none between them, as in the design.
    private func toolEdges(_ row: Row, _ before: Row?, _ after: Row?) -> ToolEdges {
        guard case .tool(let tool) = row.item else { return [] }
        let above = before?.isTool == true, below = after?.isTool == true
        var edges: ToolEdges = above ? .joined : []
        // A group of subagents draws its own lines.
        if tool.isGroup { return edges }
        if !below { edges.insert(.bottom) }
        if !above { edges.insert(.top) }
        return edges
    }
}

struct ToolEdges: OptionSet {
    let rawValue: Int
    static let top = ToolEdges(rawValue: 1)
    static let bottom = ToolEdges(rawValue: 2)
    /// Right under another one.
    static let joined = ToolEdges(rawValue: 4)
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
    let store: ConversationStore
    let toolEdges: ToolEdges
    let streaming: Bool

    var body: some View {
        switch row.item {
        case let .user(_, text, images):
            UserMessage(text: text, images: images, session: store.session)
        case .text(_, let markdown):
            MarkdownView(markdown: markdown, cursor: streaming, copies: true)
                .equatable()
                // One element, except that a code block's button has to be reached.
                .accessibilityElement(children: MarkdownBlock.hasCode(markdown) ? .contain : .combine)
                .accessibilityAction(named: Text("Copy")) { Copying.copy(markdown) }
                .accessibilityAddTraits(streaming ? .updatesFrequently : [])
        case let .thinking(_, text, seconds):
            ThinkingRow(text: text, seconds: seconds, streaming: streaming)
        case .tool(let tool):
            let began = store.began(tool) ?? row.seen
            if tool.isGroup {
                SubagentGroup(session: store.session, tool: tool, began: began, edges: toolEdges)
            } else {
                ToolRow(tool: tool, edges: toolEdges, began: began,
                        opens: tool.change != nil && tool.state == "done" && store.ended == nil ? .changes(session: store.session, item: tool.id) : nil)
            }
        case let .note(_, text, tone):
            Label(text, systemImage: tone == "error" ? "exclamationmark.triangle" : "info.circle")
                .font(.subheadline)
                .foregroundStyle(tone == "error" ? Palette.danger : Palette.muted)
                .accessibilityIdentifier("note")
        }
    }
}

extension RemoteItem.Tool {
    /// Shown as its subagents. One that ended without any is an ordinary call, with its output.
    var isGroup: Bool { subagents.map { !$0.list.isEmpty } ?? (name == "subagent" && state == "running") }

    /// The output without the line breaks at its end, which would show as empty lines; nil when nothing is left. Line
    /// ends from Windows become plain ones: by code units, since Swift takes "\r\n" for one character.
    var shownOutput: String? {
        guard let output = output?.replacingOccurrences(of: "\r+\n", with: "\n", options: .regularExpression), let last = output.lastIndex(where: { !$0.isNewline }) else { return nil }
        return String(output[...last])
    }
}

/// What the computer said went wrong, and another try.
struct ProblemView: View {
    var message: String
    var retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Label(message, systemImage: "exclamationmark.circle")
                .font(.subheadline)
                .foregroundStyle(Palette.danger)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("problem")
            Button(action: retry) {
                Text("Try again").textTarget()
            }
                .accessibilityIdentifier("problemTryAgain")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// What you sent: the photos, and the words below them.
struct UserMessage: View {
    var text: String
    var images: [RemoteImageRef]
    var session: String

    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            if !images.isEmpty { MessagePhotos(images: images, session: session) }
            if !text.isEmpty { UserBubble(text: text) }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

struct UserBubble: View {
    var text: String

    var body: some View {
        HStack {
            Spacer(minLength: 48)
            Text(text).withoutHyphens()
                .font(.body)
                .foregroundStyle(Palette.text)
                .prose(2.5)
            .padding(.horizontal, 15)
            .padding(.vertical, 10)
            .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.bubbleRadius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.bubbleRadius).strokeBorder(Palette.border))
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: Metrics.bubbleRadius))
            .modifier(Copyable(text: text))
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(String(localized: "You: \(text)"))
        .accessibilityAction(named: Text("Copy")) { Copying.copy(text) }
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
                    Text(label).font(.subheadline)
                    OpensMark(open: open)
                }
                    .foregroundStyle(Palette.muted)
                    .frame(minHeight: Metrics.target)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? String(localized: "Shown") : String(localized: "Hidden"))
            .accessibilityHint("Shows or hides the thinking")
            .padding(.vertical, -12) // a full target, in the space a line of text takes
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
    var began: Date
    /// A page of its own instead of the output below: what an edit changed.
    var opens: Screen?
    @State private var open = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let opens {
                NavigationLink(value: opens) { line }
                    .buttonStyle(.plain)
                    .accessibilityHint("Shows what it changed")
                    .accessibilityIdentifier("edit-\(tool.id)")
            } else {
                Button { if hasOutput { open.toggle() } } label: { line }
                    .buttonStyle(.plain)
                    .accessibilityValue(!hasOutput ? "" : open ? String(localized: "Shown") : String(localized: "Hidden"))
                    .accessibilityHint(hasOutput ? String(localized: "Shows or hides the output") : "")
            }
            if open, opens == nil, let output = tool.shownOutput {
                ScrollView(.horizontal) {
                    Text(output)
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
        .padding(.top, edges.contains(.joined) ? -14 : 0)
    }

    private var hairline: some View {
        Rectangle().fill(Palette.border).frame(height: 1)
    }

    private var line: some View {
        // Beside the verb there is no room for the title at the accessibility sizes: a few characters of it.
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 10) {
                ToolIcon(name: tool.name)
                    .foregroundStyle(tool.failed ? Palette.danger : Palette.muted)
                Text(ToolIcon.verb(tool.name))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(tool.failed ? Palette.danger : tool.wasStopped ? Palette.muted : Palette.text)
                if typeSize.isAccessibilitySize {
                    if hasOutput || opens != nil { OpensMark(open: open && opens == nil) }
                    Spacer(minLength: 0)
                } else {
                    // The mark comes after the title, so that the numbers stand under each other at the edge.
                    HStack(spacing: 6) {
                        title(lines: 1)
                        if hasOutput || opens != nil { OpensMark(open: open && opens == nil) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                trailing.font(.footnote)
            }
            if typeSize.isAccessibilitySize { title(lines: 3).frame(maxWidth: .infinity, alignment: .leading) }
        }
        .frame(minHeight: Metrics.target)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    private func title(lines: Int) -> some View {
        Text(tool.title).withoutHyphens()
            .font(.code)
            .foregroundStyle(Palette.muted)
            .lineLimit(lines)
            .truncationMode(.middle)
            .multilineTextAlignment(.leading)
    }

    private var hasOutput: Bool { tool.shownOutput != nil }

    @ViewBuilder
    private var trailing: some View {
        if tool.state == "running" {
            TimelineView(.periodic(from: began, by: 1)) { context in
                Text(Self.clock(context.date.timeIntervalSince(began)))
                    .foregroundStyle(Palette.accent)
                    .monospacedDigit()
            }
        } else if tool.wasStopped {
            Text("Stopped").foregroundStyle(Palette.muted)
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
        s < 10 ? String(format: "%.1fs", s) : clock(s.rounded())
    }

    /// "48s", "1m 12s", "2h 5m". Two clocks can differ by a moment, never into the past.
    static func clock(_ seconds: Double) -> String {
        let s = Int(max(0, seconds))
        if s < 60 { return "\(s)s" }
        return s < 3600 ? "\(s / 60)m \(s % 60)s" : "\(s / 3600)h \(s % 3600 / 60)m"
    }

    private var accessibilityText: String {
        var parts = ["\(ToolIcon.verb(tool.name)) \(tool.title)"]
        switch tool.state {
        case "running": parts.append(String(localized: "running"))
        case "error": parts.append(tool.wasStopped ? String(localized: "stopped") : String(localized: "failed"))
        default: break
        }
        if let change = tool.change { parts.append(String(localized: "\(change.added) lines added, \(change.removed) removed")) }
        return parts.joined(separator: ", ")
    }
}

/// A small chevron on rows that open in place.
struct OpensMark: View {
    var open: Bool

    var body: some View {
        Image(systemName: "chevron.right")
            .font(.caption2.weight(.semibold))
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .rotationEffect(.degrees(open ? 90 : 0))
            .foregroundStyle(Palette.muted)
            .accessibilityHidden(true)
    }
}

/// A tool's icon, in the same box at every text size, and its verb.
struct ToolIcon: View {
    var name: String

    var body: some View {
        icon
            .font(.system(size: 17))
            .frame(width: 18, height: 18)
            .accessibilityHidden(true)
    }

    static func verb(_ name: String) -> String {
        switch name {
        case "read": String(localized: "Read")
        case "edit": String(localized: "Edit")
        case "write": String(localized: "Write")
        case _ where ToolApproval.isShell(name): String(localized: "Run")
        default: name.prefix(1).uppercased() + name.dropFirst()
        }
    }

    @ViewBuilder
    private var icon: some View {
        switch name {
        case "read": Image(systemName: "doc")
        case "edit", "write": Image(systemName: "pencil")
        case "grep", "find": Image(systemName: "magnifyingglass")
        case "ls": Image(systemName: "folder")
        case _ where ToolApproval.isShell(name): PromptMark().stroke(style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
        default: Image(systemName: "wrench.and.screwdriver")
        }
    }
}

/// In place of the box once the session ended: the same session can be opened again.
struct EndedPanel: View {
    @Environment(AppModel.self) private var model
    let store: ConversationStore
    /// Of the words.
    @State private var height: CGFloat = 20

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // In very large text on a small phone it scrolls, and the button keeps its room.
            ScrollView { words.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 } }
                .scrollBounceBehavior(.basedOnSize)
                .frame(maxHeight: height)
            Button { model.openAgain() } label: {
                HStack(spacing: 10) {
                    if store.reopening { ProgressView().controlSize(.small) }
                    Text(store.reopening ? String(localized: "Opening…") : String(localized: "Open again"))
                }
            }
            .buttonStyle(WideButtonStyle(primary: false))
            .fixedSize(horizontal: false, vertical: true)
            .disabled(store.reopening || !model.isConnected)
            .opacity(model.isConnected ? 1 : 0.45)
            .accessibilityIdentifier("openAgain")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(Palette.bg)
        .overlay(alignment: .top) { Rectangle().fill(Palette.border).frame(height: 1) }
        .layoutPriority(1) // over the transcript
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(store.ended ?? String(localized: "This session ended."))
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("sessionEnded")
            PageSentence()
            if let problem = store.problem {
                Label(problem, systemImage: "exclamationmark.circle")
                    .font(.subheadline)
                    .foregroundStyle(Palette.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("problem")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The computer is out of reach, or an app needs an update, and the page stays: it says so, with another try.
struct OutStrip: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            if !typeSize.isAccessibilitySize {
                Image(systemName: blocked ? "arrow.down.app" : "wifi.slash").foregroundStyle(Palette.muted).accessibilityHidden(true)
            }
            // The time in it goes on.
            TimelineView(.periodic(from: .now, by: 20)) { _ in
                VStack(alignment: .leading, spacing: 1) {
                    Text(blocked ? String(localized: "An update is needed") : String(localized: "Can’t reach \(model.current?.name ?? String(localized: "your computer"))"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Palette.text)
                    if let detail { Text(detail).font(.footnote).foregroundStyle(Palette.muted) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("outStrip")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button { Task { await model.tryAgain() } } label: {
                HStack(spacing: 6) {
                    if model.trying { ProgressView().controlSize(.small) }
                    Text(model.trying ? String(localized: "Trying…") : String(localized: "Try again")).textTarget()
                }
            }
            .disabled(model.trying)
            .accessibilityIdentifier("stripTryAgain")
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility3) // it leaves room for the page
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity)
        .background(Palette.bgSunken, ignoresSafeAreaEdges: [])
        .overlay(alignment: .bottom) { Rectangle().fill(Palette.border).frame(height: 1) }
    }

    private var blocked: Bool { if case .blocked = model.link { true } else { false } }

    private var detail: String? {
        if case .blocked(let message) = model.link { return message }
        if let note = model.linkNote { return note }
        return model.lastConnected.map { String(localized: "Last connected \(RelativeTime.long($0))") }
    }
}

/// Says when the link to the computer is down, inside the conversation, where the status line can't be seen.
struct ConnectionBanner: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.link.isOut {
            OutStrip()
        } else if let text {
            HStack(spacing: 8) {
                if case .reconnecting = model.link { ProgressView().controlSize(.small).accessibilityHidden(true) }
                if model.link == .connecting { ProgressView().controlSize(.small).accessibilityHidden(true) }
                Text(text).font(.footnote)
                Spacer(minLength: 0)
            }
            .foregroundStyle(Palette.muted)
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(Palette.bgSunken, ignoresSafeAreaEdges: [])
            .overlay(alignment: .bottom) { Rectangle().fill(Palette.border).frame(height: 1) }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("connectionBanner")
        }
    }

    private var text: String? {
        let name = model.current?.name ?? String(localized: "your computer")
        if let note = model.linkNote, !model.isConnected { return note }
        return switch model.link {
        case .connected: nil
        case .idle, .connecting: String(localized: "Connecting to \(name)…")
        case .reconnecting: String(localized: "Connection lost. Reconnecting to \(name)…")
        case .offline: String(localized: "Can’t reach \(name)")
        case .blocked(let message): message
        }
    }
}
