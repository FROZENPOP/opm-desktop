import SwiftUI

/// The words for a subagent call and its helpers.
enum SubagentWords {
    static func heading(_ call: RemoteSubagents?) -> String {
        guard let call else { return String(localized: "Subagents") }
        if call.list.count == 1 { return String(localized: "1 subagent") }
        return call.mode == "chain" ? String(localized: "\(call.list.count) subagents in a row") : String(localized: "\(call.list.count) subagents")
    }

    /// "scout" reads "Scout".
    static func kind(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }

    static func state(_ state: String) -> String {
        switch state {
        case "waiting": String(localized: "Waiting")
        case "running": String(localized: "Running")
        case "done": String(localized: "Done")
        case "failed": String(localized: "Failed")
        case "stopped": String(localized: "Stopped")
        case "notRun": String(localized: "Not run")
        default: kind(state)
        }
    }

    /// In a row, the one it waits for is the one before it.
    static func waiting(_ index: Int, chain: Bool) -> String {
        chain && index > 0 ? String(localized: "Waiting for step \(index)") : String(localized: "Waiting")
    }

    /// What is going on, after the kind: the state where it needs saying, then the line. `code`: the line is a tool's.
    static func line(_ one: RemoteSubagent, _ index: Int, chain: Bool) -> (state: String?, line: String?, code: Bool) {
        let line = one.line.flatMap { $0.isEmpty ? nil : $0 }
        return switch one.state {
        case "running": (nil, line ?? String(localized: "Starting"), line != nil)
        case "waiting": (nil, waiting(index, chain: chain), false)
        case "notRun", "failed": (state(one.state), one.state == "failed" ? line : nil, false)
        case "stopped": (state(one.state), line, true)
        default: (nil, line ?? state(one.state), false)
        }
    }

    /// Which step a chain is at, counted from one.
    static func step(_ call: RemoteSubagents) -> Int {
        let at = call.list.firstIndex { $0.state == "running" } ?? call.list.firstIndex { $0.state == "waiting" }
        return (at ?? max(0, call.list.count - 1)) + 1
    }

    static func spoken(_ one: RemoteSubagent, _ index: Int, chain: Bool) -> String {
        let said = line(one, index, chain: chain)
        let start = one.state == "waiting" ? kind(one.kind) : "\(kind(one.kind)), \(state(one.state).lowercased())"
        let last = said.state == said.line ? nil : said.line
        return ([start, one.task] + (one.state == "done" && last == state("done") ? [] : [last].compactMap(\.self)))
            .map { ".!?…".contains($0.last ?? " ") ? $0 : $0 + "." }
            .joined(separator: " ")
    }

    /// "qwen3:8b · 6 turns · 18k tokens read."
    static func facts(_ d: RemoteSubagentDetail) -> String {
        var parts: [String] = []
        if let model = d.model, !model.isEmpty { parts.append(model) }
        if let turns = d.turns, turns > 0 { parts.append(turns == 1 ? String(localized: "1 turn") : String(localized: "\(turns) turns")) }
        if let tokens = d.tokens, tokens > 0 {
            parts.append(tokens < 1000 ? String(localized: "\(tokens) tokens read") : String(localized: "\(Int((Double(tokens) / 1000).rounded()))k tokens read"))
        }
        let can = String(localized: "Subagents can look at files but not change them.")
        return parts.isEmpty ? can : parts.joined(separator: " · ") + ". " + can
    }
}

/// How one subagent stands: a turning ring, a check, a cross, a square or a clock.
struct SubagentMark: View {
    var state: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isOffPage) private var isOffPage

    var body: some View {
        SwiftUI.Group {
            switch state {
            case "running":
                // Not an endless animation: the ring stands still for Reduce Motion, and off screen it costs nothing.
                TimelineView(.animation(minimumInterval: 1.0 / 20, paused: reduceMotion || isOffPage)) { context in
                    ring.rotationEffect(.degrees(reduceMotion ? 0 : context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.2) * 300))
                }
            case "done": Image(systemName: "checkmark").foregroundStyle(Palette.connected)
            case "failed": Image(systemName: "xmark").foregroundStyle(Palette.danger)
            case "stopped": RoundedRectangle(cornerRadius: 2).fill(Palette.muted).frame(width: 9, height: 9)
            default: Image(systemName: "clock").foregroundStyle(Palette.muted)
            }
        }
        .font(.system(size: 14, weight: .semibold)) // stays in its box at every text size
        .frame(width: 18, height: 18)
        .accessibilityHidden(true)
    }

    private var ring: some View {
        ZStack {
            Circle().stroke(Palette.border, lineWidth: 2)
            Circle().trim(from: 0, to: 0.3).stroke(Palette.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
        }
        .frame(width: 13, height: 13)
    }
}

/// A `subagent` call among the tool rows: a heading, and one line pair for each helper.
struct SubagentGroup: View {
    let session: String
    let tool: RemoteItem.Tool
    let began: Date
    let edges: ToolEdges
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            heading
            if let call = tool.subagents {
                ForEach(Array(call.list.enumerated()), id: \.offset) { i, one in
                    NavigationLink(value: Screen.subagent(session: session, item: tool.id, index: i)) { row(one, i, chain: call.mode == "chain") }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("subagent-\(i)")
                }
            }
        }
        .padding(.bottom, tool.subagents == nil ? 0 : 6)
        .overlay(alignment: .top) { Rectangle().fill(Palette.border).frame(height: 1) }
        .overlay(alignment: .bottom) { Rectangle().fill(Palette.border).frame(height: 1) }
        .onChange(of: tool.state) { old, new in
            if old == "running", new != "running", !tool.wasStopped {
                AccessibilityNotification.Announcement(String(localized: "Subagents finished")).post()
            }
        }
    }

    private var heading: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            HStack(spacing: 10) {
                LineIcon.branch.drawn(18)
                    .accessibilityHidden(true)
                    .foregroundStyle(tool.state == "running" ? Palette.accent : Palette.muted)
                Text(SubagentWords.heading(tool.subagents))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Palette.text)
            }
            if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
            time
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(tool.state == "running" ? Palette.accent : Palette.muted)
        }
        .frame(maxWidth: .infinity, minHeight: Metrics.target, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("subagents")
    }

    @ViewBuilder
    private var time: some View {
        if tool.state == "running" {
            if let call = tool.subagents {
                TimelineView(.periodic(from: began, by: 1)) { context in
                    let clock = ToolRow.clock(context.date.timeIntervalSince(began))
                    Text(call.mode == "chain" && call.list.count > 1
                         ? String(localized: "Step \(SubagentWords.step(call)) of \(call.list.count) · \(clock)") : clock)
                }
            } else {
                Text("Starting")
            }
        } else if tool.wasStopped {
            Text(tool.seconds.map { String(localized: "Stopped after \(ToolRow.duration($0))") } ?? String(localized: "Stopped"))
        } else if let s = tool.seconds {
            Text(ToolRow.duration(s))
        }
    }

    private func row(_ one: RemoteSubagent, _ i: Int, chain: Bool) -> some View {
        let quiet = one.state == "waiting" || one.state == "notRun"
        let lines = typeSize.isAccessibilitySize ? 3 : typeSize > .large ? 2 : 1
        return HStack(alignment: .top, spacing: 10) {
            SubagentMark(state: one.state).padding(.top, 2)
            VStack(alignment: .leading, spacing: 2) {
                Text(one.task).withoutHyphens()
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(quiet ? Palette.muted : Palette.text)
                    .lineLimit(lines)
                second(one, i, chain: chain).withoutHyphens()
                    .font(.footnote)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(lines)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .foregroundStyle(Palette.muted)
                .frame(maxHeight: .infinity)
        }
        .padding(.vertical, 7)
        .frame(minHeight: 56)
        .fixedSize(horizontal: false, vertical: true)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel(SubagentWords.spoken(one, i, chain: chain))
    }

    private func second(_ one: RemoteSubagent, _ i: Int, chain: Bool) -> Text {
        let said = SubagentWords.line(one, i, chain: chain)
        var out = Text(SubagentWords.kind(one.kind))
        if let state = said.state {
            out = Text("\(out) · \(one.state == "failed" ? Text(state).foregroundStyle(Palette.danger).fontWeight(.semibold) : Text(state))")
        }
        if let line = said.line { out = Text("\(out) · \(said.code ? Text(line).font(.code) : Text(line))") }
        return out
    }
}

/// One subagent: its task and result in full, and its last steps.
struct SubagentView: View {
    @Environment(AppModel.self) private var model
    let session: String
    let item: String
    let index: Int
    @State private var detail: RemoteSubagentDetail?
    @State private var problem: String?

    private var store: ConversationStore? { model.conversation?.session == session ? model.conversation : nil }

    private var call: RemoteSubagents? {
        for row in store?.rows ?? [] where row.id == item {
            if case .tool(let tool) = row.item { return tool.subagents }
        }
        return nil
    }

    private var one: RemoteSubagent? { call.flatMap { $0.list.indices.contains(index) ? $0.list[index] : nil } }

    /// Whatever changes about it in the conversation, and a new connection, ask again.
    private struct Key: Equatable {
        var one: RemoteSubagent?
        var live: Bool
        var asked: Int
    }
    @State private var asked = 0

    private var state: String { one?.state ?? detail?.state ?? "" }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if let detail {
                    parts(detail)
                } else if let problem {
                    ProblemView(message: problem) { self.problem = nil; asked += 1 }
                } else {
                    ProgressView("Loading…").foregroundStyle(Palette.muted).frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityIdentifier("subagentPage")
        .background(Palette.bg)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            // At large sizes it would leave little of the page: it goes at the end of it then.
            if let detail, !typeSize.isAccessibilitySize { foot(detail).padding(.horizontal, 20).padding(.vertical, 12).background(Palette.bg) }
        }
        .pageHeader(SubagentWords.kind(one?.kind ?? detail?.kind ?? ""), [title, state.isEmpty ? "" : SubagentWords.state(state)].filter { !$0.isEmpty }.joined(separator: " · "))
        .task(id: Key(one: one, live: model.isConnected && (store?.live ?? false), asked: asked)) { await load() }
    }

    @Environment(\.dynamicTypeSize) private var typeSize

    private var title: String { store?.state?.title ?? model.sessions?.first { $0.id == session }?.title ?? "" }

    private func load() async {
        // News can come many times a second while it works.
        if detail != nil { try? await Task.sleep(for: .milliseconds(300)) }
        guard !Task.isCancelled, model.isConnected else { return }
        do {
            let fresh = try await model.subagent(index, of: item, in: session)
            guard !Task.isCancelled else { return }
            detail = fresh
            problem = nil
        } catch {
            guard !Task.isCancelled, detail == nil, model.isConnected else { return }
            problem = AppModel.sentence(error)
        }
    }

    private func foot(_ d: RemoteSubagentDetail) -> some View {
        Text(SubagentWords.facts(d))
            .font(.footnote)
            .foregroundStyle(Palette.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("subagentFacts")
    }

    @ViewBuilder
    private func parts(_ d: RemoteSubagentDetail) -> some View {
        label(String(localized: "Task"))
        Text(d.task).withoutHyphens()
            .font(.body)
            .foregroundStyle(Palette.text)
            .prose()
            .modifier(Copyable(text: d.task))
            .accessibilityIdentifier("subagentTask")
        if !d.steps.isEmpty {
            label(String(localized: "Last steps")).padding(.top, 6)
            VStack(alignment: .leading, spacing: 0) {
                if d.cut == true {
                    Text("Earlier steps aren’t kept.")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                        .padding(.vertical, 8)
                        .accessibilityIdentifier("subagentCut")
                }
                ForEach(Array(d.steps.enumerated()), id: \.offset) { i, s in step(s).accessibilityIdentifier("step-\(i)") }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .top) { Rectangle().fill(Palette.border).frame(height: 1) }
            .overlay(alignment: .bottom) { Rectangle().fill(Palette.border).frame(height: 1) }
        }
        label(String(localized: "Result")).padding(.top, 6)
        result(d)
        if typeSize.isAccessibilitySize { foot(d).padding(.top, 12) }
    }

    @ViewBuilder
    private func result(_ d: RemoteSubagentDetail) -> some View {
        if let reason = d.reason, !reason.isEmpty, d.state == "failed" || d.state == "stopped" {
            Text(reason).withoutHyphens()
                .font(.body)
                .foregroundStyle(d.state == "failed" ? Palette.danger : Palette.muted)
                .modifier(Copyable(text: reason))
                .accessibilityIdentifier("subagentReason")
        }
        if let result = d.result, !result.isEmpty {
            MarkdownView(markdown: result, copies: true, lazy: true).equatable()
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("subagentResult")
        } else if (d.reason ?? "").isEmpty || d.state == "running" || d.state == "waiting" {
            let words = switch d.state {
            case "running": String(localized: "Not finished yet")
            case "waiting": SubagentWords.waiting(index, chain: call?.mode == "chain")
            case "done": String(localized: "It gave no result.")
            default: SubagentWords.state(d.state)
            }
            Text(words).font(.body).foregroundStyle(Palette.muted).accessibilityIdentifier("subagentNoResult")
        }
    }

    private func label(_ text: String) -> some View {
        Text(text)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Palette.muted)
            .accessibilityAddTraits(.isHeader)
    }

    private func step(_ s: RemoteSubagentDetail.Step) -> some View {
        HStack(alignment: typeSize.isAccessibilitySize ? .top : .center, spacing: 10) {
            ToolIcon(name: s.name).foregroundStyle(Palette.muted)
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 10))
            layout {
                Text(ToolIcon.verb(s.name)).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text)
                Text(s.title).withoutHyphens()
                    .font(.code)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                    .truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, typeSize.isAccessibilitySize ? 6 : 0)
        .frame(minHeight: Metrics.target)
        .accessibilityElement(children: .combine)
    }
}
