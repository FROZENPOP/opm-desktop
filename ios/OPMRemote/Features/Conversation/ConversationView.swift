import SwiftUI

/// One session, live: the conversation follows the end while you're there, and stops when you scroll up.
struct ConversationView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let sessionID: String

    /// Positioned at the bottom edge, the view holds on to the end as text arrives; any scrolling by the reader lets go.
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var atEnd = true
    @State private var viewHeight: CGFloat = 0
    @State private var height: CGFloat = 0
    @State private var taps = TapGuard()
    /// The computer waits for an answer to something this version can't show.
    @State private var askedThere = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.verticalSizeClass) private var room
    @State private var keyboard = false

    private var following: Bool { position.edge == .bottom }

    private var store: ConversationStore? {
        model.conversation?.session == sessionID ? model.conversation : nil
    }

    var body: some View {
        Group {
            if let store, store.isLoaded {
                // The composer sits below the transcript, not in its safe area: a scroll view that holds on to its end
                // overshoots by the height of a bottom inset.
                VStack(spacing: 0) {
                    // The card takes the room it needs and scrolls when that isn't enough; the transcript gets the rest.
                    transcript(store)
                        .frame(minHeight: store.asked == nil ? nil : leastTranscript)
                        .layoutPriority(store.asked == nil ? 0 : -1)
                    if let problem = store.problem {
                        ProblemView(message: problem) { model.watchAgain() }
                            .padding(.horizontal, 20)
                            .background(Palette.bg)
                    }
                    if store.asked == nil, let note = model.answerNote, note.session == sessionID { AnswerNoteView(note: note) }
                    if let dialog = store.asked {
                        // Another turn is another card: nothing of the last one, a finger on it included, carries over.
                        AskCard(store: store, dialog: dialog, turn: store.turn, taps: taps)
                            .id(store.turn)
                    } else if store.ended == nil {
                        ComposerView(store: store, onSend: { position.scrollTo(edge: .bottom) })
                    }
                }
                // The room there is, whatever is in it.
                .frame(minHeight: 0, maxHeight: .infinity, alignment: .bottom)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                .background(TouchWatch(taps: taps))
            } else if let ended = store?.ended {
                ContentUnavailableView("Session ended", systemImage: "stop.circle", description: Text(ended))
            } else if let problem = store?.problem {
                ProblemView(message: problem) { model.watchAgain() }
                    .padding(20)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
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
        .toolbarBackground(Palette.bg, for: .navigationBar)
        .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        .scrollEdgeEffectHidden(true, for: .top)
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
        .onAppear { model.open(sessionID) }
        .onDisappear { model.close(sessionID) }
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
        let status = store.asked == nil && !askedThere ? SessionWords.status(state.status) : String(localized: "Needs approval")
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
        // Text in a navigation bar stops growing with the text size; holding it shows it large, as in system bars.
        .accessibilityShowsLargeContentViewer {
            Text(verbatim: "\(title)\n\(subtitle)")
        }
    }

    // MARK: The transcript

    private func transcript(_ store: ConversationStore) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                Color.clear.frame(height: 4)
                if store.more, let problem = store.olderProblem {
                    ProblemView(message: problem) { Task { await loadOlder(store) } }
                        .padding(.horizontal, 20)
                } else if store.more {
                    HStack {
                        Spacer()
                        ProgressView().accessibilityLabel("Loading older messages")
                        Spacer()
                    }
                    .frame(minHeight: Metrics.target)
                    .onAppear { Task { await loadOlder(store) } }
                    // Still in view after a page arrived: fetch the next one.
                    .onChange(of: store.rows.first?.id) { Task { await loadOlder(store) } }
                }
                let rows = store.rows
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    RowView(row: row,
                            toolEdges: toolEdges(rows, i),
                            streaming: isStreaming(store, i, rows.count))
                        // Full width, so keeping a row in view never moves the transcript sideways.
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 20)
                }
                if askedThere {
                    Label("Waiting for approval on your computer", systemImage: "checkmark.shield")
                        .font(.subheadline)
                        .foregroundStyle(Palette.attention)
                        .frame(maxWidth: .infinity, minHeight: Metrics.target, alignment: .leading)
                        .padding(.horizontal, 20)
                        .accessibilityIdentifier("waitingApproval")
                }
                if let ended = store.ended {
                    Label(ended, systemImage: "stop.circle")
                        .font(.subheadline)
                        .foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 20)
                        .accessibilityIdentifier("sessionEnded")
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
        .onScrollGeometryChange(for: Bool.self) { g in
            g.visibleRect.maxY >= g.contentSize.height - 40
        } action: { _, end in
            atEnd = end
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

    private func loadOlder(_ store: ConversationStore) async {
        let keep = store.rows.first?.id
        await model.loadOlder()
        if let keep, store.rows.first?.id != keep { position.scrollTo(id: keep, anchor: .top) }
    }

    private func isStreaming(_ store: ConversationStore, _ i: Int, _ count: Int) -> Bool {
        // While Pi waits for an answer, nothing is being written.
        i == count - 1 && (store.state?.status.isBusy ?? false) && store.asked == nil && !askedThere
    }

    /// One line above and one below a run of tools, none between them, as in the design.
    private func toolEdges(_ rows: [Row], _ i: Int) -> ToolEdges {
        guard case .tool = rows[i].item else { return [] }
        var edges: ToolEdges = []
        if i == rows.count - 1 || !rows[i + 1].isTool { edges.insert(.bottom) }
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

extension RemoteItem.Tool {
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
                Text(text).withoutHyphens()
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
                Text(label)
                    .font(.subheadline)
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
    @State private var open = false
    @State private var firstSeen = Date()
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { if hasOutput { open.toggle() } } label: {
                // Beside the verb there is no room for the title at the accessibility sizes: a few characters of it.
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 10) {
                        icon
                            .font(.system(size: 17)) // stays in its box at every text size, as the prompt mark does
                            .frame(width: 18, height: 18)
                            .foregroundStyle(tool.state == "error" ? Palette.danger : Palette.muted)
                            .accessibilityHidden(true)
                        Text(verb)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(tool.state == "error" ? Palette.danger : Palette.text)
                        if typeSize.isAccessibilitySize { Spacer(minLength: 0) } else { title(lines: 1) }
                        trailing
                            .font(.footnote)
                    }
                    if typeSize.isAccessibilitySize { title(lines: 3) }
                }
                .frame(minHeight: Metrics.target)
                .contentShape(Rectangle())
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(accessibilityText)
            }
            .buttonStyle(.plain)
            .accessibilityValue(!hasOutput ? "" : open ? String(localized: "Shown") : String(localized: "Hidden"))
            .accessibilityHint(hasOutput ? String(localized: "Shows or hides the output") : "")
            if open, let output = tool.shownOutput {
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
        .padding(.top, edges.contains(.top) ? 0 : -14)
    }

    private var hairline: some View {
        Rectangle().fill(Palette.border).frame(height: 1)
    }

    private func title(lines: Int) -> some View {
        Text(tool.title).withoutHyphens()
            .font(.code)
            .foregroundStyle(Palette.muted)
            .lineLimit(lines)
            .truncationMode(.middle)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var hasOutput: Bool { tool.shownOutput != nil }

    private var verb: String {
        switch tool.name {
        case "read": String(localized: "Read")
        case "edit": String(localized: "Edit")
        case "write": String(localized: "Write")
        case _ where ToolApproval.isShell(tool.name): String(localized: "Run")
        default: tool.name.prefix(1).uppercased() + tool.name.dropFirst()
        }
    }

    @ViewBuilder
    private var icon: some View {
        switch tool.name {
        case "read": Image(systemName: "doc")
        case "edit", "write": Image(systemName: "pencil")
        case _ where ToolApproval.isShell(tool.name): PromptMark().stroke(style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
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

/// Says when the link to the computer is down, inside the conversation, where the status line can't be seen.
struct ConnectionBanner: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let text {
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
