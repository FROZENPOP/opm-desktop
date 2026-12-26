import SwiftUI

/// What Pi asks, in place of the message box until it is answered. The buttons come after the whole text: a long
/// command has to be scrolled past to allow it. Only the one that refuses is always in reach.
struct AskCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.verticalSizeClass) private var room
    let store: ConversationStore
    let dialog: RemoteDialog
    let turn: Int
    let taps: TapGuard
    /// It waited behind a page that has just closed.
    var afterPage = false

    @State private var height: CGFloat = 0
    /// The field and its buttons together.
    @State private var writingHeight: CGFloat = 0
    @State private var more = false
    @State private var answersInSight = false
    /// What there is for the part that scrolls.
    @State private var space: CGFloat = 0
    @State private var making = RoomForKeyboard()
    @FocusState private var typing: Bool
    @AccessibilityFocusState private var heard: Bool

    private var approval: ToolApproval? { ToolApproval(dialog) }
    private var ask: AskState { model.asks[dialog.id] ?? AskState() }
    private var ready: Bool { store.live && model.isConnected && ask.phase != .sending }
    /// With the keyboard up on a phone held sideways, or at the largest text sizes, there is room for one thing at a time:
    /// Cancel comes after the answer then, instead of staying below it.
    private var tight: Bool { typing && (room == .compact || typeSize.isAccessibilitySize) }
    /// Sideways that is one line: the field and its buttons share it.
    private var oneLine: Bool { typing && room == .compact }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { reader in
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if let approval { tool(approval) } else { question }
                        whose
                        status
                        VStack(spacing: 9) {
                            if let approval { choices(approval) } else { answers }
                            if tight { refusal }
                        }
                        .disabled(!ready)
                        .opacity(ready ? 1 : 0.45)
                        .onScrollVisibilityChange(threshold: 0.01) { answersInSight = $0 }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 20)
                    .padding(.bottom, 9)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                }
                .scrollBounceBehavior(typing ? .always : .basedOnSize)
                .scrollDismissesKeyboard(.interactively)
                .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height - $0.visibleRect.maxY > 24 } action: { _, below in more = below }
                // Never when the card gets smaller by itself, under someone who scrolls up to read.
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                    making.comes()
                    showWriting(reader)
                }
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                    showWriting(reader)
                    making.ends()
                }
                .onScrollPhaseChange { _, phase in if phase == .interacting { making.ends() } }
                .onScrollGeometryChange(for: CGFloat.self) { $0.containerSize.height } action: { _, now in
                    space = now
                    showWriting(reader)
                }
                .frame(maxHeight: max(height, 1)) // or the room there is, if that is less
                .overlay(alignment: .bottom) { if more && !answersInSight && !typing { moreBelow } } // never over a button
            }
            if !tight {
                // In a scroll view of its own that never scrolls: a plain button beside one is what VoiceOver comes to first.
                ScrollView {
                    refusal
                        .disabled(!ready)
                        .opacity(ready ? 1 : 0.45)
                        .padding(.horizontal, 16)
                        .padding(.top, more ? 9 : 0)
                        .padding(.bottom, 16)
                }
                .scrollDisabled(true)
                .fixedSize(horizontal: false, vertical: true)
                .overlay(alignment: .top) { if more { Rectangle().fill(Palette.border).frame(height: 1) } }
            }
        }
        .background(Palette.raised)
        .clipShape(RoundedRectangle(cornerRadius: 26))
        .overlay(RoundedRectangle(cornerRadius: 26).strokeBorder(Palette.border))
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .padding(.top, 4)
        .background(Palette.bg)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("askCard")
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _ in taps.moved() }
        .onAppear {
            taps.shows(turn)
            AccessibilityNotification.Announcement(String(localized: "Needs approval")).post()
        }
        // VoiceOver starts at the top of the page as another closes: here it goes on to what is asked, never to an answer.
        .task {
            guard afterPage else { return }
            try? await Task.sleep(for: .milliseconds(900))
            if !Task.isCancelled { heard = true }
        }
        .onDisappear { taps.hides(turn) }
    }

    /// The keyboard takes room: the field with its Send in sight, not the field alone above Cancel.
    private func showWriting(_ reader: ScrollViewProxy) {
        guard making.scrolls(typing && (oneLine || writingHeight <= space), taps) else { return }
        reader.scrollTo(Self.writing, anchor: oneLine ? .center : .bottom)
    }

    // MARK: What is asked

    @ViewBuilder
    private func tool(_ approval: ToolApproval) -> some View {
        let subject = VisibleText(approval.subject, crlf: approval.tool == "powershell") // in any other tool a CR may be part of it
        heading(Self.heading(approval.tool)).accessibilityFocused($heard)
        VStack(alignment: .leading, spacing: 6) {
            Text(VisibleText(approval.tool).plain)
                .font(.system(.footnote, design: .monospaced).weight(.semibold))
                .foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(String(localized: "Tool: \(VisibleText(approval.tool).spoken)"))
                .accessibilityIdentifier("askTool")
            ExactText(text: subject)
                .accessibilityIdentifier("askCommand")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(Palette.bgSunken, in: RoundedRectangle(cornerRadius: 12))
        hiddenNote(subject)
    }

    @ViewBuilder
    private var question: some View {
        heading(kindHeading).accessibilityFocused($heard)
        let title = VisibleText(dialog.title, crlf: true)
        ExactText(text: title, code: false)
            .accessibilityIdentifier("askTitle")
        hiddenNote(title)
        if case .confirm(_, _, let message) = dialog, !message.isEmpty {
            let text = VisibleText(message, crlf: true)
            ExactText(text: text, code: false)
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .background(Palette.bgSunken, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityIdentifier("askMessage")
            hiddenNote(text)
        }
    }

    private func heading(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: "shield")
                .foregroundStyle(Palette.attention)
                .accessibilityHidden(true)
            Text(text)
                .foregroundStyle(Palette.text)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("askHeading")
            if store.dialogs.count > 1 {
                Text("1 of \(store.dialogs.count)")
                    .font(.footnote)
                    .foregroundStyle(Palette.muted)
                    .accessibilityIdentifier("askCount")
            }
        }
        .font(.title3.weight(.semibold))
    }

    static func heading(_ tool: String) -> String {
        switch tool {
        case _ where ToolApproval.isShell(tool): String(localized: "Run this command?")
        case "edit": String(localized: "Edit this file?")
        case "write": String(localized: "Write this file?")
        case "read": String(localized: "Read this file?")
        case "web_fetch": String(localized: "Open this page?")
        case "web_search": String(localized: "Search the web for this?")
        default: String(localized: "Allow this?")
        }
    }

    private var kindHeading: String {
        switch dialog {
        case .select: String(localized: "Pi asks you to choose")
        case .confirm: String(localized: "Pi asks yes or no")
        case .input, .editor: String(localized: "Pi asks you to write")
        }
    }

    @ViewBuilder
    private func hiddenNote(_ text: VisibleText) -> some View {
        if text.hasHidden {
            Label("It holds characters you can’t normally see. They are shown in ⟨ ⟩.", systemImage: "exclamationmark.triangle")
                .font(.footnote)
                .foregroundStyle(Palette.attention)
                .accessibilityIdentifier("askHidden")
        }
    }

    private var whose: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("“\(VisibleText(store.state?.title ?? "").plain)”")
                .foregroundStyle(Palette.text)
            Text("In \(VisibleText(store.state?.folder ?? "").plain), on \(model.current?.name ?? String(localized: "your computer"))")
                .foregroundStyle(Palette.muted)
        }
        .font(.subheadline)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("askSession")
    }

    @ViewBuilder
    private var status: some View {
        if ask.phase == .sending {
            HStack(spacing: 8) {
                ProgressView()
                Text("Sending your answer…").font(.subheadline).foregroundStyle(Palette.muted)
            }
            .accessibilityElement(children: .combine)
        } else if !ready {
            Text("Not connected. You can answer when the phone is back in touch.")
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
                .accessibilityIdentifier("askOffline")
        } else if ask.phase == .unconfirmed {
            warning(String(localized: "Your computer didn’t confirm your answer, and it is still asking. Answer again."))
        } else if let problem = ask.problem {
            warning(problem)
        }
    }

    private func warning(_ text: String) -> some View {
        Label(text, systemImage: "exclamationmark.circle")
            .font(.subheadline)
            .foregroundStyle(Palette.attention)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("askProblem")
    }

    private var moreBelow: some View {
        Label("More below", systemImage: "arrow.down")
            .font(.footnote.weight(.semibold))
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .foregroundStyle(Palette.text)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(Palette.bgSunken, in: Capsule())
            .overlay(Capsule().strokeBorder(Palette.border))
            .padding(.bottom, 10)
            .allowsHitTesting(false)
            .accessibilityHidden(true) // VoiceOver goes on to the next element by itself
    }

    // MARK: Answers

    /// Every answer goes through here: only a tap on what is on screen now counts.
    private func send(_ answer: RemoteAnswer) {
        guard taps.allows(turn) else { return }
        typing = false
        Task { await model.answer(answer, turn: turn) }
    }

    @ViewBuilder
    private func choices(_ approval: ToolApproval) -> some View {
        Button("Allow once") { send(.value(approval.once)) }
            .buttonStyle(AskButtonStyle(kind: .primary))
            .accessibilityIdentifier("allowOnce")
        Button(ToolApproval.isShell(approval.tool) ? String(localized: "Allow commands for this session")
               : String(localized: "Allow \(VisibleText(approval.tool).plain) for this session")) { send(.value(approval.session)) }
            .buttonStyle(AskButtonStyle(kind: .plain))
            .accessibilityIdentifier("allowSession")
    }

    /// Under the scrolling part, so it never takes scrolling to say no.
    @ViewBuilder
    private var refusal: some View {
        if let approval {
            Button("Deny") { send(.value(approval.deny)) }
                .buttonStyle(AskButtonStyle(kind: .deny))
                .accessibilityIdentifier("deny")
        } else {
            Button("Cancel") { send(.cancelled) }
                .buttonStyle(AskButtonStyle(kind: .quiet))
                .accessibilityIdentifier("askCancel")
        }
    }

    @ViewBuilder
    private var answers: some View {
        switch dialog {
        case .select(_, _, let options):
            ForEach(Array(options.enumerated()), id: \.offset) { i, option in
                Button { send(.value(option)) } label: { Text(VisibleText(option).plain) }
                    .buttonStyle(AskButtonStyle(kind: .plain))
                    .accessibilityLabel(VisibleText(option).spoken)
                    .accessibilityIdentifier("option-\(i)")
            }
        case .confirm:
            Button("Yes") { send(.confirmed(true)) }
                .buttonStyle(AskButtonStyle(kind: .primary))
                .accessibilityIdentifier("confirmYes")
            Button("No") { send(.confirmed(false)) }
                .buttonStyle(AskButtonStyle(kind: .plain))
                .accessibilityIdentifier("confirmNo")
        case let .input(_, title, placeholder):
            writing(title, placeholder: placeholder ?? "", lines: 1...4)
        case .editor(_, let title, _):
            writing(title, placeholder: "", lines: 3...(typeSize.isAccessibilitySize ? 6 : 10))
        }
    }

    private static let writing = "writing"

    @ViewBuilder
    private func writing(_ title: String, placeholder: String, lines: ClosedRange<Int>) -> some View {
        // The same field in either layout, so it keeps the keyboard.
        let layout = oneLine ? AnyLayout(HStackLayout(spacing: 9)) : AnyLayout(VStackLayout(spacing: 9))
        layout {
            field(title, placeholder: placeholder, lines: oneLine ? 1...1 : lines)
            HStack(spacing: 9) {
                submit
                if typing { hideKeyboard }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { writingHeight = $0 }
        .id(Self.writing)
        let typed = VisibleText(draft.wrappedValue, crlf: true)
        if typed.hasHidden {
            // An editor can come filled in with characters its box doesn't show.
            hiddenNote(typed)
            ExactText(text: typed).accessibilityIdentifier("askFieldExact")
        }
    }

    private var draft: Binding<String> {
        Binding {
            if let typed = model.asks[dialog.id]?.draft { return typed }
            if case .editor(_, _, let text) = dialog { return text ?? "" }
            return ""
        } set: {
            // As the question goes, the field may still report its last value.
            guard store.dialogs.contains(where: { $0.id == dialog.id }) else { return }
            model.asks[dialog.id, default: AskState()].draft = $0
        }
    }

    private func field(_ title: String, placeholder: String, lines: ClosedRange<Int>) -> some View {
        TextField(placeholder, text: draft, prompt: Text(placeholder).foregroundStyle(Palette.muted), axis: .vertical)
            .font(.body)
            .foregroundStyle(Palette.text)
            .lineLimit(lines)
            .fixedSize(horizontal: false, vertical: true) // no taller than its text
            .focused($typing)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .padding(12)
            .frame(minHeight: Metrics.target)
            .background(Palette.bgSunken, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityLabel(VisibleText(title).spoken)
            .accessibilityIdentifier("askField")
    }

    @ViewBuilder
    private var submit: some View {
        if oneLine {
            Button { send(.value(draft.wrappedValue)) } label: {
                SendArrow().frame(width: Metrics.target, height: Metrics.target).background(Palette.accent, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Send answer")
            .accessibilityIdentifier("askSubmit")
        } else {
            Button("Send answer") { send(.value(draft.wrappedValue)) }
                .buttonStyle(AskButtonStyle(kind: .primary))
                .accessibilityIdentifier("askSubmit")
        }
    }

    private var hideKeyboard: some View {
        Button { typing = false } label: {
            Image(systemName: "keyboard.chevron.compact.down")
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .foregroundStyle(Palette.text)
                .frame(width: Metrics.target, height: Metrics.target)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Hide keyboard")
        .accessibilityIdentifier("askHideKeyboard")
    }
}

/// The card's full-width buttons. Which is which is in the words; the colours only repeat it.
struct AskButtonStyle: ButtonStyle {
    enum Kind { case primary, plain, deny, quiet }
    var kind: Kind

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.buttonRadius)
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(kind == .primary ? Palette.onAccent : kind == .deny ? Palette.attention : Palette.text)
            .background(kind == .primary ? Palette.accent : .clear, in: shape)
            .overlay(shape.strokeBorder(kind == .primary ? Palette.accent : kind == .quiet ? .clear : Palette.border))
            .opacity(configuration.isPressed ? 0.75 : 1)
            .contentShape(shape)
    }
}

/// "Answered on your computer", for a few seconds.
struct AnswerNoteView: View {
    @Environment(AppModel.self) private var model
    let note: AnswerNote

    var body: some View {
        Label(note.text, systemImage: "checkmark")
            .font(.subheadline)
            .foregroundStyle(Palette.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 20)
            .padding(.vertical, 6)
            .background(Palette.bg)
            .accessibilityIdentifier("answerNote")
            .task(id: note.id) {
                try? await Task.sleep(for: .seconds(6))
                if !Task.isCancelled, model.answerNote?.id == note.id { model.answerNote = nil }
            }
    }
}

/// On top of every other screen while a session waits for an answer: one tap shows it.
struct WaitingBanner: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if let first = model.waitingElsewhere.first, model.sessions != nil {
            Button { model.show(first.id) } label: {
                HStack(spacing: 10) {
                    Image(systemName: "shield")
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 1) {
                        // Whole, however little room there is; what is asked gives way.
                        Text(SessionWords.waiting(first)).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                        Text(detail(first)).font(.footnote).foregroundStyle(Palette.text).lineLimit(typeSize.isAccessibilitySize ? 3 : 2)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .accessibilityHidden(true)
                }
                .foregroundStyle(Palette.attention)
                .padding(.horizontal, 20)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: Metrics.target)
                .background(Palette.raised, ignoresSafeAreaEdges: [])
                .overlay(alignment: .bottom) { Rectangle().fill(Palette.border).frame(height: 1) }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .dynamicTypeSize(...DynamicTypeSize.accessibility3) // on top of every screen, so it leaves them room
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityHint("Shows the question")
            .accessibilityIdentifier("waitingBanner")
        }
    }

    private func detail(_ first: RemoteSession) -> String {
        var said = VisibleText(first.title).plain
        if let activity = first.activity, !activity.isEmpty { said += " · " + VisibleText(activity).plain }
        let others = model.waitingElsewhere.count - 1
        return others > 0 ? String(localized: "\(said), and \(others) more") : said
    }
}

/// When the card scrolls by itself: only as the keyboard comes in, and not once the reader has a finger on it.
@MainActor
struct RoomForKeyboard {
    private var due = false

    /// The card can be smaller already, or get smaller in a moment.
    mutating func comes() { due = true }
    mutating func ends() { due = false }

    /// Whether it scrolls to its field now, if it `should`; Send can come up where something else was, so a
    /// tap has to be a new one.
    func scrolls(_ should: Bool, _ taps: TapGuard) -> Bool {
        guard due, should else { return false }
        taps.moved()
        return true
    }
}
