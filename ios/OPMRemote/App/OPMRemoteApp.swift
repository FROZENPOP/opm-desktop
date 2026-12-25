import SwiftUI

@main
struct OPMRemoteApp: App {
    @State private var model: AppModel
    @Environment(\.scenePhase) private var phase
    private let scheme: ColorScheme?

    init() {
        let env = ProcessInfo.processInfo.environment
        var settings = AppModel.Settings()
        settings.phoneName = UIDevice.current.name
        // Hooks for the UI tests; a normal launch sets none of these.
        if let s = env["OPM_OFFLINE_AFTER"].flatMap(Double.init) { settings.offlineAfter = s }
        if let s = env["OPM_BACKOFF_MAX"].flatMap(Double.init) { settings.backoff.max = s }
        let model = AppModel(settings: settings)
        if env["OPM_RESET"] == "1" { model.resetEverything() }
        #if DEBUG
        if let path = env["OPM_FRAME_LOG"] { FrameMeter.shared.start(path) }
        #endif
        _model = State(initialValue: model)
        scheme = switch env["OPM_APPEARANCE"] {
        case "dark": .dark
        case "light": .light
        default: nil
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(scheme)
                .onChange(of: phase, initial: true) { _, phase in
                    switch phase {
                    case .active: model.reconnectNow()
                    case .background: model.suspend()
                    default: break
                    }
                }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ZStack {
            Palette.bg.ignoresSafeArea()
            if model.current == nil {
                PairView(isFirstScreen: true)
            } else {
                MainView()
            }
        }
        .tint(Palette.accent)
        .environment(\.openURL, OpenURLAction { url in
            // Links from the model open only when they are web links.
            ["http", "https"].contains(url.scheme?.lowercased() ?? "") ? .systemAction : .discarded
        })
    }
}

/// Sessions, the conversation, and over them the Offline screen and the demo's label.
struct MainView: View {
    @Environment(AppModel.self) private var model
    @State private var path: [String] = []
    @State private var showSettings = false
    @State private var showPairing = false
    @State private var showNew = false

    var body: some View {
        VStack(spacing: 0) {
            if model.isDemo { DemoBanner() }
            ZStack {
                NavigationStack(path: $path) {
                    SessionsView(showSettings: $showSettings, showNew: $showNew)
                        .navigationDestination(for: String.self) { id in
                            // Going from one session straight to another is a new screen.
                            ConversationView(sessionID: id).id(id)
                        }
                }
                // Another computer, or out of the demo: nothing typed or scrolled in the last one stays.
                .id(model.era)
                if model.link == .offline || isBlocked {
                    OfflineView(showSettings: $showSettings, showPairing: $showPairing)
                        .transition(.opacity)
                }
            }
        }
        .sheet(isPresented: $showSettings) {
            SettingsSheet(showPairing: $showPairing)
        }
        .sheet(isPresented: $showPairing, onDismiss: { model.cancelPairing() }) {
            NavigationStack {
                PairView(isFirstScreen: false)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Cancel") { showPairing = false }
                        }
                    }
            }
        }
        .sheet(isPresented: $showNew) { NewSessionView() }
        .onChange(of: model.route) { _, route in
            guard let route else { return }
            showSettings = false
            showPairing = false
            showNew = false
            path = [route.session]
        }
        .onChange(of: model.era) {
            showPairing = false
            showNew = false
            path = []
        }
        .onChange(of: model.closed) { old, new in
            guard let latest = new.first, !old.contains(latest) else { return }
            path.removeAll { $0 == latest.session }
            AccessibilityNotification.Announcement(ClosedSessionCard.title(latest)).post()
        }
        .onChange(of: model.link) { old, new in
            let name = model.current?.name ?? ""
            if case .reconnecting = new, old == .connected {
                AccessibilityNotification.Announcement(String(localized: "Connection to \(name) lost. Reconnecting.")).post()
            } else if new == .connected, old != .connected, old != .idle {
                AccessibilityNotification.Announcement(String(localized: "Connected to \(name)")).post()
            }
        }
    }

    private var isBlocked: Bool {
        if case .blocked = model.link { return true }
        return false
    }
}

/// Says plainly that this is the demo, with the way out.
struct DemoBanner: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // Stacked at the accessibility sizes, where the button would squeeze the words.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 10))
        layout {
            if !typeSize.isAccessibilitySize {
                Image(systemName: "play.rectangle")
                    .accessibilityHidden(true)
            }
            Text("Demo: a pretend computer. Nothing here runs for real.")
                .font(.footnote)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Exit demo") { model.exitDemo() }
                .font(.footnote.weight(.semibold))
                .frame(minHeight: Metrics.target)
                .accessibilityIdentifier("exitDemo")
        }
        .padding(.horizontal, 16)
        .dynamicTypeSize(...DynamicTypeSize.accessibility3) // it stays on every screen, so it leaves them room
        .foregroundStyle(Palette.onAccent)
        .background(Palette.accent)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("demoBanner")
    }
}
