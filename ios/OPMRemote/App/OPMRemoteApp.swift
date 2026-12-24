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

    var body: some View {
        VStack(spacing: 0) {
            if model.isDemo { DemoBanner() }
            ZStack {
                NavigationStack(path: $path) {
                    SessionsView(showSettings: $showSettings)
                        .navigationDestination(for: String.self) { id in
                            ConversationView(sessionID: id)
                        }
                }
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
        .onChange(of: model.current?.id) {
            showPairing = false
            path = []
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

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "play.rectangle")
                .accessibilityHidden(true)
            Text("Demo: a pretend computer. Nothing here runs for real.")
                .font(.footnote)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Exit demo") { model.exitDemo() }
                .font(.footnote.weight(.semibold))
                .frame(minHeight: Metrics.target)
                .accessibilityIdentifier("exitDemo")
        }
        .padding(.horizontal, 16)
        .foregroundStyle(Palette.onAccent)
        .background(Palette.accent)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("demoBanner")
    }
}
