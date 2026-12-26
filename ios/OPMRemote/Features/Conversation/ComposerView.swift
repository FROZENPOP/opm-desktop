import SwiftUI

/// The message box: sends when idle; while the model works, steers (the default) or queues, and Stop stops.
struct ComposerView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    let store: ConversationStore
    /// Called as a message goes out, so the conversation shows it and its answer.
    var onSend: () -> Void = {}
    @State private var mode: AppModel.BusyMode = .steer
    @FocusState private var focused: Bool
    @State private var choosingModel = false

    private var busy: Bool { store.state?.status.isBusy ?? false }

    private var draft: Binding<String> {
        Binding(get: { model.drafts[store.session] ?? "" }, set: { model.drafts[store.session] = $0 })
    }

    private var dictating: Bool { model.dictation?.box == store.session }

    private var hasContent: Bool {
        !draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !(model.boxPhotos[store.session] ?? []).isEmpty
    }

    private var canSend: Bool {
        hasContent && !model.confirming && !returning && model.isConnected && !model.isPreparing(store.session)
            && model.photosBlocked(store.session, model: store.state?.model) == nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            queued
            PageSentence()
            VStack(alignment: .leading, spacing: 4) {
                // At the largest sizes the words need the room; the photos are back when it ends.
                if !(dictating && typeSize.isAccessibilitySize) { PhotoStrip(box: store.session, to: store.state?.model) }
                if let dictation = model.dictation, dictation.box == store.session {
                    DictationBox(dictation: dictation, text: draft.wrappedValue, placeholder: placeholder).padding(.top, 2)
                } else {
                    TextField(placeholder, text: draft, prompt: Text(placeholder).foregroundStyle(Palette.muted), axis: .vertical)
                        .font(.body)
                        .foregroundStyle(Palette.text)
                        .lineLimit(1...(typeSize.isAccessibilitySize ? 4 : 6))
                        .focused($focused)
                        .accessibilityLabel("Message")
                        .accessibilityIdentifier("messageField")
                        .padding(.top, 2)
                    DictationNote(box: store.session)
                    controls
                }
            }
            .modifier(MicrophoneAlert(box: store.session))
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .padding(.top, 12)
            .padding(.bottom, 6)
            .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.composerRadius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.composerRadius).strokeBorder(Palette.border))
            .opacity(model.link.isOut ? 0.5 : 1)
            // Nothing to send it to: the keyboard makes room for reading. A tap brings it back.
            .onChange(of: model.link.isOut) { _, out in if out { focused = false } }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .padding(.top, 4)
        .background(Palette.bg)
        .onAppear { model.sawBox() }
        .onChange(of: draft.wrappedValue) { model.sawBox() }
        .onChange(of: model.boxPhotos[store.session]?.count) { model.sawBox() }
        .sheet(isPresented: $choosingModel) { ModelSheet(store: store) }
    }

    private var placeholder: String {
        if model.link.isOut { return String(localized: "You can send when it’s back") }
        guard busy else { return String(localized: "Message") }
        return mode == .steer ? String(localized: "Steer this run…") : String(localized: "Queue a message…")
    }

    @ViewBuilder
    private var controls: some View {
        // The words get rows of their own at the largest sizes; the buttons share the last one.
        if typeSize.isAccessibilitySize {
            VStack(alignment: .trailing, spacing: 4) {
                sendMode
                modelButton
                HStack(spacing: 4) {
                    adding
                    Spacer(minLength: 4)
                    going
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        } else {
            HStack(spacing: 4) {
                adding
                sendMode
                Spacer(minLength: 4)
                modelButton
                going
            }
        }
    }

    private var adding: some View {
        HStack(spacing: 2) {
            PhotoButton(box: store.session, to: store.state?.model)
            DictateButton(box: store.session, text: draft) { focused = false }
        }
        .padding(.leading, -12) // the icon stands under the text, its target around it
    }

    @ViewBuilder
    private var sendMode: some View {
        // The box's own words say what it does; the choice comes with something to send.
        if busy, hasContent || focused {
            Picker("When to send", selection: $mode) {
                Text("Steer").tag(AppModel.BusyMode.steer)
                Text("Queue").tag(AppModel.BusyMode.queue)
            }
            .pickerStyle(.menu)
            .tint(Palette.muted)
            .fixedSize()
            .frame(minHeight: Metrics.target)
            .accessibilityIdentifier("sendMode")
        }
    }

    private var modelButton: some View {
        Button { choosingModel = true } label: {
            Text(meta(store.state?.model?.name ?? String(localized: "Choose a model")))
                .font(.footnote)
                .foregroundStyle(Palette.muted)
                .lineLimit(1)
                .frame(minWidth: Metrics.target, minHeight: Metrics.target, alignment: .trailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!model.isConnected)
        .accessibilityLabel(String(localized: "Model: \(store.state?.model?.name ?? String(localized: "none"))"))
        .accessibilityHint("Changes the model")
        .accessibilityIdentifier("changeModel")
    }

    private var going: some View {
        HStack(spacing: 8) {
            if busy {
                Button { Task { await model.stop() } } label: {
                    RoundedRectangle(cornerRadius: 3)
                        .fill(Palette.stopGlyph)
                        .frame(width: 14, height: 14)
                        .frame(width: Metrics.target, height: Metrics.target)
                        .background(Palette.stopFill, in: Circle())
                }
                .disabled(model.stopping.contains(store.session))
                .opacity(model.stopping.contains(store.session) ? 0.45 : 1)
                .accessibilityLabel("Stop")
                .accessibilityIdentifier("stop")
            }
            if hasContent || !busy {
                Button {
                    onSend()
                    Task { await model.send(mode) }
                } label: {
                    SendArrow()
                        .frame(width: Metrics.target, height: Metrics.target)
                        .background(Palette.accent, in: Circle())
                }
                .disabled(!canSend || model.sending)
                .opacity(canSend ? 1 : 0.45)
                .accessibilityLabel(sendLabel)
                .accessibilityHint(model.isConnected ? "" : String(localized: "Not connected"))
                .accessibilityIdentifier("send")
            }
        }
    }

    private var returning: Bool { model.returning.contains(store.session) }

    private var sendLabel: String {
        guard busy else { return String(localized: "Send") }
        return mode == .steer ? String(localized: "Steer") : String(localized: "Queue")
    }

    private func meta(_ name: String) -> String {
        if let tps = store.state?.tokensPerSecond, busy { return "\(name) · \(Int(tps.rounded())) tok/s" }
        return name
    }

    /// Messages waiting to steer or follow the run.
    @ViewBuilder
    private var queued: some View {
        let q = store.state?.queue ?? .empty
        if !q.steering.isEmpty || !q.followUp.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(q.steering.enumerated()), id: \.offset) { _, text in chip(String(localized: "Steering"), text) }
                ForEach(Array(q.followUp.enumerated()), id: \.offset) { _, text in chip(String(localized: "Queued"), text) }
            }
            .accessibilityIdentifier("queue")
        }
    }

    private func chip(_ kind: String, _ text: String) -> some View {
        HStack(spacing: 6) {
            Text(kind).fontWeight(.semibold).foregroundStyle(Palette.accent)
            // With photos alone there are no words, and the computer says no more of it.
            Text(text.isEmpty ? String(localized: "Photo") : text).foregroundStyle(Palette.text).lineLimit(2)
        }
        .font(.footnote)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Palette.raised, in: Capsule())
        .overlay(Capsule().strokeBorder(Palette.border))
        .accessibilityElement(children: .combine)
    }
}

/// Sized to its 44-point circle: past xxxLarge it would spill out.
struct SendArrow: View {
    var body: some View {
        Image(systemName: "arrow.up")
            .font(.body.weight(.semibold))
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .foregroundStyle(Palette.onAccent)
    }
}

/// What became of what was sent from this page, when that has to be said. It counts as seen once it is on screen.
struct PageSentence: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let error = model.composerError {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.circle").accessibilityHidden(true)
                Text(error)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // The whole sentence: the transcript gives way, not this.
                    .fixedSize(horizontal: false, vertical: true)
                Button { model.composerError = nil } label: {
                    Image(systemName: "xmark")
                        .frame(width: Metrics.target, height: Metrics.target)
                        .contentShape(Rectangle())
                }
                    .accessibilityLabel("Dismiss")
            }
            .font(.subheadline)
            .dynamicTypeSize(...DynamicTypeSize.accessibility2) // leaves room for the box and the keyboard
            .foregroundStyle(Palette.danger)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("composerError")
            .onAppear { model.sawBox() }
            .onChange(of: error) { model.sawBox() }
        }
    }
}
