import SwiftUI

/// The message box while someone speaks: the words so far, how loud it is, and the two ways out. Both keep the words;
/// Done waits a moment for the last ones.
struct DictationBox: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let dictation: Dictation
    let text: String
    let placeholder: String

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            words
            state.frame(minHeight: 34)
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 10))
            layout {
                Button("Cancel") { dictation.stop() }
                    .buttonStyle(WideButtonStyle(primary: false))
                    .accessibilityHint("Stops at once. Your words stay in the box.")
                    .accessibilityIdentifier("dictationCancel")
                Button("Done") { dictation.done() }
                    .buttonStyle(WideButtonStyle(primary: true))
                    .disabled(dictation.phase != .listening)
                    .opacity(dictation.phase == .listening ? 1 : 0.45)
                    .accessibilityHint("Your words stay in the box. Nothing is sent.")
                    .accessibilityIdentifier("dictationDone")
            }
            // As Apple documents it for the recogniser this uses.
            Text("Your phone turns speech into text. No audio is sent.")
                .font(.footnote)
                .foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.trailing, 8)
        .padding(.bottom, 6)
        .dynamicTypeSize(...DynamicTypeSize.accessibility3) // the words and both buttons fit the smallest phone
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("dictation")
        .accessibilityAction(.magicTap) { dictation.done() }
        // The page is left, or a question takes the box's place.
        .onDisappear { dictation.stop() }
    }

    /// The end of a long text is what is being said.
    private var words: some View {
        ViewThatFits(in: .vertical) {
            spoken
            ScrollView { spoken }.defaultScrollAnchor(.bottom)
        }
        .frame(maxHeight: typeSize.isAccessibilitySize ? 130 : 150)
        .fixedSize(horizontal: false, vertical: true)
    }

    private var spoken: some View {
        Text(text.isEmpty ? placeholder : text)
            .font(.body)
            .foregroundStyle(text.isEmpty ? Palette.muted : Palette.text)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("dictatedText")
    }

    @ViewBuilder
    private var state: some View {
        switch dictation.phase {
        case .starting:
            ProgressView().accessibilityLabel("Starting")
        case .preparing(let language, let part):
            VStack(alignment: .leading, spacing: 6) {
                Text("Getting \(language) ready. This happens once.")
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                ProgressView(value: part ?? 0).accessibilityLabel(String(localized: "Getting \(language) ready"))
            }
            .accessibilityIdentifier("dictationPreparing")
        case .listening, .finishing:
            HStack(spacing: 0) {
                Bars(dictation: dictation).opacity(dictation.phase == .finishing ? 0.45 : 1)
                Spacer(minLength: 8)
                if let began = dictation.began {
                    Text(began, style: .timer)
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.trailing)
                        .accessibilityLabel("Listening")
                        .accessibilityIdentifier("dictationTime")
                }
            }
        }
    }
}

/// By itself, as it changes many times a second.
private struct Bars: View {
    let dictation: Dictation

    var body: some View {
        HStack(spacing: 3) {
            ForEach(dictation.levels.indices, id: \.self) { i in
                Capsule().fill(Palette.accent).frame(width: 3, height: 6 + 26 * dictation.levels[i])
            }
        }
        .frame(height: 34)
        .accessibilityHidden(true)
    }
}

/// Starts dictation into a box.
struct DictateButton: View {
    @Environment(AppModel.self) private var model
    let box: String
    @Binding var text: String
    var begin: () -> Void = {}

    var body: some View {
        Button {
            begin()
            model.dictate(into: box, $text)
        } label: { BoxIcon(name: "mic") }
            .buttonStyle(.plain)
            .disabled(model.sending)
            .accessibilityLabel("Dictate")
            .accessibilityIdentifier("dictate")
    }
}

/// Under a box's text: why listening didn't start, or ended.
struct DictationNote: View {
    @Environment(AppModel.self) private var model
    let box: String

    var body: some View {
        if let said = model.dictationProblem, said.box == box, said.problem != .refused {
            Text(said.problem.said)
                .font(.footnote)
                .foregroundStyle(Palette.danger)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("dictationProblem")
        }
    }
}

/// A refused microphone can only be turned on in the Settings app.
struct MicrophoneAlert: ViewModifier {
    @Environment(AppModel.self) private var model
    let box: String

    func body(content: Content) -> some View {
        content.modifier(PermissionAlert(
            shown: Binding { model.dictationProblem == .init(box: box, problem: .refused) } set: { if !$0 { model.dictationProblem = nil } },
            title: String(localized: "OPM Remote can’t use the microphone"),
            message: String(localized: "Turn on Microphone for OPM Remote in the Settings app, then try again.")))
    }
}
