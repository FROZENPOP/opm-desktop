import SwiftUI

@main
struct OPMRemoteApp: App {
    @State private var model: AppModel
    private let cover: PageCover
    @Environment(\.scenePhase) private var phase

    init() {
        var settings = AppModel.Settings()
        settings.phoneName = UIDevice.current.name
        // Hooks for the UI tests, in debug builds only.
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        if let s = env["OPM_OFFLINE_AFTER"].flatMap(Double.init) { settings.offlineAfter = s }
        if let s = env["OPM_BACKOFF_MAX"].flatMap(Double.init) { settings.backoff.max = s }
        if let kind = StandInSpeech.kind { settings.speech = { StandInSpeech(kind) } }
        // Tailscale counts as off while this file is there.
        let off = env["OPM_TAILSCALE_OFF"]
        let factory = NetworkTransportFactory { off.map(FileManager.default.fileExists(atPath:)) == true ? nil : Tailscale.phoneAddress(for: $0) }
        #else
        let factory = NetworkTransportFactory()
        #endif
        let model = AppModel(factory: factory, settings: settings)
        #if DEBUG
        if env["OPM_RESET"] == "1" { model.resetEverything() }
        if let path = env["OPM_FRAME_LOG"] { FrameMeter.shared.start(path) }
        if let theme = env["OPM_APPEARANCE"].flatMap(Theme.init) { model.theme = theme }
        #endif
        _model = State(initialValue: model)
        cover = PageCover { model.theme.style }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .background(Themed(theme: model.theme))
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

/// A page behind the list.
enum Screen: Hashable {
    case session(String)
    case archived
    case subagent(session: String, item: String, index: Int)
    /// From one edit's row, or for all of them.
    case changes(session: String, item: String?)

    /// The session it shows something of.
    var session: String? {
        switch self {
        case .session(let id), .subagent(let id, _, _), .changes(let id, _): id
        case .archived: nil
        }
    }
}

/// Sessions, the conversation, and over the list the Offline screen, and the demo's label.
struct MainView: View {
    @Environment(AppModel.self) private var model
    @State private var path: [Screen] = []
    @State private var showSettings = false
    @State private var showPairing = false
    @State private var showNew = false
    @State private var pages = PageStack()

    var body: some View {
        VStack(spacing: 0) {
            if model.isDemo { DemoBanner() }
            ZStack {
                NavigationStack(path: opening) {
                    SessionsView(showSettings: $showSettings, showNew: $showNew, isFront: path.isEmpty && !covered,
                                 covered: covered, open: { if path.isEmpty { path = [$0] } })
                        .background(PageStackProbe(stack: pages))
                        .navigationDestination(for: Screen.self) { screen in
                            switch screen {
                            // Going from one session straight to another is a new screen.
                            case .session(let id): ConversationView(sessionID: id).id(id)
                            case .archived: ArchivedView()
                            case let .subagent(session, item, index): SubagentView(session: session, item: item, index: index)
                            case let .changes(session, item): ChangesView(session: session, item: item)
                            }
                        }
                }
                .accessibilityHidden(covered)
                // Another computer, or out of the demo: nothing typed or scrolled in the last one stays.
                .id(model.era)
                if covered {
                    OfflineView(showSettings: $showSettings, showPairing: $showPairing)
                        .accessibilityElement(children: .contain)
                        .accessibilityAddTraits(.isModal)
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
            path = [.session(route.session)]
        }
        .onChange(of: path) { _, path in
            if let open = model.conversation?.session, !path.contains(.session(open)) { model.close(open) }
        }
        .onChange(of: model.era) {
            showPairing = false
            showNew = false
            path = []
        }
        .onChange(of: model.closed) { old, new in
            guard let latest = new.first, !old.contains(latest) else { return }
            // One page for one action: when the reader is swiping it away just now, that is the action.
            pages.whenStill { path.removeAll { $0.session == latest.session } }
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

    /// The path, with the keyboard put away before a page opens over the one being typed in. Coming back, iOS shows the
    /// keyboard again but not the room for it: it would cover the box.
    private var opening: Binding<[Screen]> {
        Binding { path } set: { new in
            if new.count > path.count {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            path = new
        }
    }

    /// The Offline screen is the list's. A page that is open stays, and says so itself.
    private var covered: Bool { model.link.isOut && path.isEmpty }
}

/// Says plainly that this is the demo, with the way out.
struct DemoBanner: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 10) {
            if !typeSize.isAccessibilitySize {
                Image(systemName: "play.rectangle")
                    .accessibilityHidden(true)
            }
            // One word at the accessibility sizes, where the button would squeeze more.
            Text(typeSize.isAccessibilitySize ? String(localized: "Demo") : String(localized: "Demo: a pretend computer. Nothing here runs for real."))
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
