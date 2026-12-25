import SwiftUI

/// The first screen, and the pairing sheet: what to do on the computer, then scan or paste its code.
struct PairView: View {
    @Environment(AppModel.self) private var model
    /// The very first screen offers the demo; the sheet from Settings doesn't.
    var isFirstScreen: Bool
    @State private var showScanner = false
    @State private var showPaste = false
    @State private var lastCode: String?
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The steps don't fit: what comes after them goes below, where it is seen. It stays there, or it would go back and
    /// forth. At the accessibility sizes, where the steps are cut off in plain sight, there is no room for it.
    @State private var pasteBelow = false

    var body: some View {
        UpperScroll(overflows: { if $0, model.pairing == .idle, !typeSize.isAccessibilitySize { pasteBelow = true } }) {
            VStack(alignment: .leading, spacing: 0) {
                switch model.pairing {
                case .idle: intro
                case .connecting(let name): progress(String(localized: "Connecting to \(name)…"), detail: nil)
                case .waitingForAllow(let name):
                    progress(String(localized: "Choose Allow on \(name)"),
                             detail: String(localized: "OPM Desktop asks whether this phone may control it."))
                case .failed(let failure): failed(failure)
                }
            }
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Palette.bg)
        .safeAreaInset(edge: .bottom) { buttons }
        .sheet(isPresented: $showScanner) {
            ScanSheet { text in
                showScanner = false
                start(text)
            }
        }
        .sheet(isPresented: $showPaste) {
            PasteSheet { text in
                showPaste = false
                start(text)
            }
        }
    }

    private func start(_ text: String) {
        lastCode = text
        Task { await model.pair(with: text) }
    }

    // MARK: Parts

    private var intro: some View {
        VStack(alignment: .leading, spacing: 12) {
            PromptMark()
                .stroke(Palette.accent, style: StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round))
                .frame(width: 34, height: 34)
                .frame(width: 64, height: 64)
                .background(Palette.raised, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.border))
                .accessibilityHidden(true)
            Text("Your sessions, away from your desk")
                .font(.largeTitle.bold())
                .foregroundStyle(Palette.text)
                .padding(.top, 8)
                .accessibilityAddTraits(.isHeader)
            Text("Follow and steer the models running in OPM Desktop on your own computer.")
                .font(.body)
                .foregroundStyle(Palette.muted)
            if let notice = model.notice {
                Label(notice, systemImage: "exclamationmark.circle")
                    .font(.callout)
                    .foregroundStyle(Palette.attention)
                    .padding(.top, 8)
                    .accessibilityIdentifier("pairNotice")
            }
            VStack(alignment: .leading, spacing: 20) {
                step(1, String(localized: "Install Tailscale on both"),
                     String(localized: "It connects your phone to your computer privately. Sign in to the same account on each."))
                step(2, String(localized: "Turn on Remote control"),
                     String(localized: "In OPM Desktop, open Settings, then Remote control."))
                step(3, String(localized: "Scan the code it shows"),
                     String(localized: "Then choose Allow on your computer."))
                if !pasteBelow { paste.padding(.leading, 44).padding(.top, -20) }
            }
            .padding(.top, 24)
        }
        .padding(.horizontal, 24)
    }

    private var paste: some View {
        Button { showPaste = true } label: { Text("Paste a code").textTarget() }
            .accessibilityIdentifier("pasteCode")
    }

    private func step(_ n: Int, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Text("\(n)")
                .font(.subheadline.weight(.semibold))
                .frame(width: 30, height: 30)
                .overlay(Circle().strokeBorder(Palette.border))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body.weight(.semibold)).foregroundStyle(Palette.text)
                Text(detail).font(.subheadline).foregroundStyle(Palette.muted)
            }
        }
        .foregroundStyle(Palette.text)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(String(localized: "Step \(n): \(title). \(detail)"))
    }

    private func progress(_ title: String, detail: String?) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            ProgressView()
                .controlSize(.large)
                .accessibilityHidden(true)
            Text(title)
                .font(.title2.bold())
                .foregroundStyle(Palette.text)
                .accessibilityIdentifier("pairProgress")
            if let detail {
                Text(detail).font(.body).foregroundStyle(Palette.muted)
            }
        }
        .padding(.horizontal, 24)
        .accessibilityElement(children: .combine)
    }

    private func failed(_ failure: PairingFailure) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Image(systemName: icon(failure.kind))
                .font(.system(size: 40))
                .foregroundStyle(Palette.muted)
                .accessibilityHidden(true)
            Text(failure.title)
                .font(.title2.bold())
                .foregroundStyle(Palette.text)
                .accessibilityIdentifier("pairFailureTitle")
                .accessibilityAddTraits(.isHeader)
            Text(failure.message)
                .font(.body)
                .foregroundStyle(Palette.muted)
                .accessibilityIdentifier("pairFailureMessage")
        }
        .padding(.horizontal, 24)
    }

    private func icon(_ kind: PairingFailure.Kind) -> String {
        switch kind {
        case .unreachable: "wifi.exclamationmark"
        case .updatePhone, .updateComputer: "arrow.down.app"
        case .denied: "hand.raised"
        case .expired: "clock.badge.exclamationmark"
        case .invalidCode, .other: "exclamationmark.circle"
        }
    }

    @ViewBuilder
    private var buttons: some View {
        VStack(spacing: 10) {
            switch model.pairing {
            case .idle:
                Button { showScanner = true } label: {
                    HStack(spacing: 10) {
                        LineIcon.scan.drawn().accessibilityHidden(true)
                        Text("Scan code")
                    }
                }
                .buttonStyle(WideButtonStyle(primary: true))
                .accessibilityIdentifier("scanCode")
                if pasteBelow { paste }
                if isFirstScreen {
                    Button("Try the demo") { model.startDemo() }
                        .buttonStyle(WideButtonStyle(primary: false))
                        .accessibilityIdentifier("tryDemo")
                }
            case .connecting, .waitingForAllow:
                Button("Cancel") { model.cancelPairing() }
                    .buttonStyle(WideButtonStyle(primary: false))
                    .accessibilityIdentifier("cancelPairing")
            case .failed(let failure):
                failureButtons(failure)
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(Palette.bg)
    }

    @ViewBuilder
    private func failureButtons(_ failure: PairingFailure) -> some View {
        switch failure.kind {
        case .unreachable:
            // The code was never used, so the same one can go again.
            Button("Try again") { if let lastCode { start(lastCode) } }
                .buttonStyle(WideButtonStyle(primary: true))
                .accessibilityIdentifier("pairTryAgain")
            Button("Scan another code") { model.clearPairingFailure(); showScanner = true }
                .buttonStyle(WideButtonStyle(primary: false))
        case .expired, .denied, .invalidCode, .other:
            Button("Scan a new code") { model.clearPairingFailure(); showScanner = true }
                .buttonStyle(WideButtonStyle(primary: true))
                .accessibilityIdentifier("pairScanNew")
            Button("Paste a new code") { model.clearPairingFailure(); showPaste = true }
                .buttonStyle(WideButtonStyle(primary: false))
                .accessibilityIdentifier("pairPasteNew")
        case .updatePhone, .updateComputer:
            Button("Back") { model.clearPairingFailure() }
                .buttonStyle(WideButtonStyle(primary: true))
                .accessibilityIdentifier("pairBack")
        }
    }
}

/// Pasting the code instead of scanning it: the simulator has no camera, and some people would rather copy it.
struct PasteSheet: View {
    var onCode: (String) -> Void
    @State private var text = ""
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Text("In OPM Desktop, open Settings > Remote control and copy the code under the QR code. Paste it here.")
                    .font(.body)
                    .foregroundStyle(Palette.muted)
                TextField("Pairing code", text: $text, axis: .vertical)
                    .font(.code)
                    .lineLimit(3...8)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12)
                    .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.radius))
                    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.border))
                    .focused($focused)
                    .accessibilityIdentifier("codeField")
                PasteButton(payloadType: String.self) { strings in
                    if let s = strings.first { text = s }
                }
                .frame(minHeight: Metrics.target)
                Spacer()
            }
            .padding(20)
            .background(Palette.bg)
            .navigationTitle("Paste a code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Connect") { onCode(text) }
                        .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("connectCode")
                }
            }
            .onAppear { focused = true }
        }
    }
}
