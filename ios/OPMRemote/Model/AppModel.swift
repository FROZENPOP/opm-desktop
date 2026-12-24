import Foundation
import Observation

/// Where the link to the computer stands.
enum Link: Equatable, Sendable {
    case idle
    case connecting
    case connected
    case reconnecting(attempt: Int)
    /// Unreachable for a while: the Offline screen. Retries go on in the background.
    case offline
    /// Retrying won't help until someone updates an app.
    case blocked(String)
}

/// A pairing attempt, as the Pair screen shows it.
enum PairingStep: Equatable, Sendable {
    case idle
    case connecting(name: String)
    /// Connected; the person at the computer has to choose Allow.
    case waitingForAllow(name: String)
    case failed(PairingFailure)
}

struct PairingFailure: Equatable, Sendable {
    enum Kind: Equatable, Sendable { case invalidCode, expired, denied, unreachable, updatePhone, updateComputer, other }
    var kind: Kind
    var title: String
    var message: String
}

/// The app's state and everything that changes it. Views read it and call its methods.
@MainActor @Observable
final class AppModel {
    struct Settings: Sendable {
        var backoff = Backoff()
        /// Unreachable this long: the Offline screen.
        var offlineAfter: Double = 30
        var heartbeat: Duration = .seconds(15)
        var pairTimeout: Duration = .seconds(150)
        var appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        var build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        var phoneName = "iPhone"
    }

    // MARK: State the screens show

    private(set) var computers: [PairedComputer] = []
    private(set) var current: PairedComputer?
    private(set) var isDemo = false
    private(set) var link: Link = .idle
    /// Why the computer can't be used right now, when it said (Remote control turned off).
    private(set) var linkNote: String?
    private(set) var lastConnected: Date?
    /// Nil until the first list arrives.
    private(set) var sessions: [RemoteSession]?
    private(set) var sessionsError: String?
    private(set) var conversation: ConversationStore?
    private(set) var loadingOlder = false
    private(set) var pairing: PairingStep = .idle
    /// Said on the Pair screen after the computer forgot this phone.
    var notice: String?
    /// What's typed in each session's box, kept until the computer accepts it.
    var drafts: [String: String] = [:]
    var composerError: String?
    private(set) var sending = false

    // MARK: Parts

    let settings: Settings
    private let realFactory: TransportFactory
    private var factory: TransportFactory
    private let tokens: TokenStore
    private let paired: PairedComputers
    private var connection: RemoteConnection?
    private var generation = 0
    private var attempt = 0
    private var firstFailure: Date?
    private var retryTask: Task<Void, Never>?
    private var pairingConnection: RemoteConnection?
    private var rewatching = false
    private var savedBeforeDemo: PairedComputer?

    init(factory: TransportFactory = NetworkTransportFactory(), tokens: TokenStore = Keychain(),
         defaults: UserDefaults = .standard, settings: Settings = Settings()) {
        self.realFactory = factory
        self.factory = factory
        self.tokens = tokens
        self.paired = PairedComputers(defaults: defaults)
        self.settings = settings
        computers = paired.load()
        current = computers.first { $0.id == paired.currentID } ?? computers.first
        lastConnected = current?.lastConnected
    }

    var isConnected: Bool { link == .connected }

    // MARK: Connecting

    /// Connects to the current computer now, replacing any connection or pending retry.
    func connect() {
        guard let computer = current else { return }
        retryTask?.cancel()
        retryTask = nil
        generation += 1
        let gen = generation
        connection?.close()
        connection = nil
        switch link {
        case .offline, .blocked: break
        default: link = attempt == 0 ? .connecting : .reconnecting(attempt: attempt)
        }
        Task { await run(computer, gen: gen) }
    }

    /// Back from the background, or Try again: at once, and from the start of the backoff.
    func reconnectNow() {
        guard current != nil else { return }
        if case .blocked = link { link = .connecting }
        if link == .connected, let c = connection, !c.isClosed { return }
        attempt = 0
        connect()
    }

    /// Into the background: iOS would close the connection anyway.
    func suspend() {
        retryTask?.cancel()
        retryTask = nil
        generation += 1
        connection?.close()
        connection = nil
        if link == .connected { link = .idle }
    }

    private func run(_ computer: PairedComputer, gen: Int) async {
        guard let token = isDemo ? "demo" : tokens.token(for: computer.id) else {
            forget(computer, because: String(localized: "This phone needs to be paired with \(computer.name) again."))
            return
        }
        Log.info("connecting to \(computer.host):\(computer.port)")
        let conn = RemoteConnection(transport: factory.make(host: computer.host, port: computer.port))
        conn.onPush = { [weak self] in self?.push($0) }
        conn.onEnd = { [weak self] in self?.lost($0, gen: gen) }
        do {
            try await conn.open()
            guard gen == generation else { conn.close(); return }
            connection = conn
            let hello = try await conn.request(Requests.Hello(app: settings.appVersion, token: token), timeout: .seconds(10))
            guard gen == generation else { return }
            connected(hello.computer)
            conn.startHeartbeat(every: settings.heartbeat)
            await loadSessions()
            if let store = conversation { await watch(store) }
        } catch let error as RemoteError {
            guard gen == generation else { return }
            helloFailed(error, computer: computer, gen: gen)
        } catch let error as TransportError {
            lost(error, gen: gen)
        } catch {
            lost(.closed(code: nil), gen: gen)
        }
    }

    private func connected(_ computer: RemoteComputer) {
        Log.info("connected")
        attempt = 0
        firstFailure = nil
        link = .connected
        linkNote = nil
        let now = Date()
        lastConnected = now
        guard !isDemo, var c = current else { return }
        c.lastConnected = now
        c.name = computer.name
        c.platform = computer.platform
        update(c)
    }

    private func helloFailed(_ error: RemoteError, computer: PairedComputer, gen: Int) {
        connection?.close()
        connection = nil
        switch error {
        case .server(.updatePhone, let message):
            Log.info("hello refused: update-phone")
            link = .blocked(message)
        case .server(.updateComputer, let message):
            Log.info("hello refused: update-computer")
            link = .blocked(message)
        case .server(.unauthorized, _):
            Log.info("hello refused: unauthorized")
            forget(computer, because: String(localized: "\(computer.name) no longer knows this phone. Pair again to use it."))
        default:
            lost(.closed(code: nil), gen: gen)
        }
    }

    /// The connection ended or never started: retry with backoff, and after a while show the Offline screen.
    private func lost(_ error: TransportError, gen: Int) {
        guard gen == generation else { return }
        generation += 1
        connection = nil
        if case .closed(let code) = error {
            Log.info("connection ended, code \(code.map(String.init) ?? "none")")
            if code == Remote.Close.unauthorized || code == Remote.Close.removed, let c = current {
                forget(c, because: String(localized: "\(c.name) removed this phone. Pair again to use it."))
                return
            }
            linkNote = code == Remote.Close.off
                ? String(localized: "Remote control is off in OPM Desktop on \(current?.name ?? "your computer").")
                : nil
        } else {
            Log.info("could not connect")
        }
        let now = Date()
        if firstFailure == nil { firstFailure = now }
        attempt += 1
        if now.timeIntervalSince(firstFailure ?? now) >= settings.offlineAfter {
            link = .offline
        } else if link != .offline {
            link = .reconnecting(attempt: attempt)
        }
        let delay = settings.backoff.delay(attempt: attempt)
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            self?.connect()
        }
    }

    // MARK: Pushes

    private func push(_ message: Incoming) {
        switch message {
        case .sessions(let list):
            sessions = list
        case .snapshot(let snap):
            guard let store = conversation, store.session == snap.session else { return }
            store.apply(snap)
            rewatching = false
        case .update(let update):
            guard let store = conversation else { return }
            switch store.apply(update) {
            case .applied:
                rewatching = false
            case .ignored:
                break
            case let .rewatch(epoch, after):
                guard !rewatching else { return }
                rewatching = true
                Log.info("rewatching after a gap or a new epoch")
                Task { await watch(store, epoch: epoch, after: after) }
            }
        case let .ended(session, message):
            if conversation?.session == session { conversation?.markEnded(message) }
        default:
            break
        }
    }

    // MARK: Sessions and the conversation

    func loadSessions() async {
        guard let conn = connection else { return }
        do {
            sessions = try await conn.request(Requests.Sessions()).sessions
            sessionsError = nil
        } catch let error as RemoteError {
            if sessions == nil { sessionsError = error.message }
        } catch {}
    }

    func open(_ session: String) {
        if conversation?.session == session { return }
        let store = ConversationStore(session: session)
        conversation = store
        composerError = nil
        rewatching = false
        Task { await watch(store) }
    }

    func close(_ session: String) {
        guard conversation?.session == session else { return }
        conversation = nil
        let conn = connection
        Task { _ = try? await conn?.request(Requests.Unwatch()) }
    }

    private func watch(_ store: ConversationStore) async {
        await watch(store, epoch: store.epoch, after: store.isLoaded ? store.seq : nil)
    }

    private func watch(_ store: ConversationStore, epoch: String?, after: Int?) async {
        guard let conn = connection else { return }
        do {
            _ = try await conn.request(Requests.Watch(session: store.session, epoch: epoch, after: after))
        } catch RemoteError.server(.notFound, let message) {
            store.markEnded(message)
        } catch {
            rewatching = false
        }
    }

    /// Older items, when the top of the conversation comes into view.
    func loadOlder() async {
        guard let store = conversation, store.more, !loadingOlder, let first = store.rows.first?.id, let conn = connection else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        if let reply = try? await conn.request(Requests.History(session: store.session, before: first)) {
            store.prepend(reply.items, more: reply.more)
        }
    }

    // MARK: Sending

    enum BusyMode: Sendable { case steer, queue }

    /// Sends the session's draft: a new message when idle; while it works, steers (default) or queues.
    func send(_ busyMode: BusyMode = .steer) async {
        guard let store = conversation else { return }
        let session = store.session
        let draft = drafts[session] ?? ""
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending else { return }
        guard text.count <= Remote.Limits.text else {
            composerError = String(localized: "That message is too long to send.")
            return
        }
        guard let conn = connection, isConnected else {
            composerError = String(localized: "Not connected. Your message stays here until you can send it.")
            return
        }
        let mode: Requests.Send.Mode = (store.state?.status.isBusy ?? false) ? (busyMode == .steer ? .steer : .followUp) : .prompt
        sending = true
        defer { sending = false }
        do {
            _ = try await conn.request(Requests.Send(session: session, text: text, mode: mode))
            composerError = nil
            // Keep anything typed while it was sending.
            if drafts[session] == draft { drafts[session] = "" }
        } catch let error as RemoteError {
            composerError = error.message
        } catch {
            composerError = RemoteError.disconnected.message
        }
    }

    func stop() async {
        guard let store = conversation, let conn = connection else { return }
        do {
            _ = try await conn.request(Requests.Stop(session: store.session))
        } catch let error as RemoteError {
            composerError = error.message
        } catch {}
    }

    // MARK: Pairing

    /// Pairs with the computer in `text`, a scanned or pasted pairing code.
    func pair(with text: String) async {
        guard let code = PairingCode.parse(text) else {
            pairing = .failed(.init(kind: .invalidCode, title: String(localized: "That isn’t a pairing code"),
                                    message: String(localized: "Copy the whole code from Settings > Remote control in OPM Desktop, or scan it.")))
            return
        }
        if code.v > Remote.protocolVersion {
            pairing = .failed(.init(kind: .updatePhone, title: String(localized: "Update OPM Remote"),
                                    message: String(localized: "OPM Desktop on \(code.name) is newer than this app. Update OPM Remote from the App Store, then scan again.")))
            return
        }
        if code.v < Remote.protocolVersion {
            pairing = .failed(.init(kind: .updateComputer, title: String(localized: "Update OPM Desktop"),
                                    message: String(localized: "OPM Desktop on \(code.name) is older than this app. Update OPM Desktop there, then show a new code.")))
            return
        }
        pairingConnection?.close()
        pairing = .connecting(name: code.name)
        Log.info("pairing with \(code.host):\(code.port)")
        let conn = RemoteConnection(transport: realFactory.make(host: code.host, port: code.port))
        pairingConnection = conn
        do {
            try await conn.open()
        } catch {
            guard pairingConnection === conn else { return }
            Log.info("pairing: unreachable")
            pairing = .failed(.init(kind: .unreachable, title: String(localized: "Can’t reach \(code.name)"),
                                    message: String(localized: "Check that Tailscale is connected on this phone and on the computer, and that OPM Desktop is open with Remote control on.")))
            return
        }
        guard pairingConnection === conn else { conn.close(); return }
        pairing = .waitingForAllow(name: code.name)
        do {
            let reply = try await conn.request(Requests.Pair(app: settings.appVersion, code: code.code, phone: settings.phoneName),
                                               timeout: settings.pairTimeout)
            guard pairingConnection === conn else { conn.close(); return }
            pairingConnection = nil
            try tokens.save(reply.token, for: reply.computer.id)
            Log.info("paired")
            adopt(conn, computer: PairedComputer(id: reply.computer.id, name: reply.computer.name, host: code.host,
                                                 port: code.port, platform: reply.computer.platform, lastConnected: Date()),
                  remote: reply.computer)
        } catch {
            guard pairingConnection === conn else { return }
            pairingConnection = nil
            conn.close()
            pairing = .failed(Self.failure(error, name: code.name))
            Log.info("pairing failed")
        }
    }

    private static func failure(_ error: Error, name: String) -> PairingFailure {
        switch error {
        case RemoteError.server(.codeExpired, let message):
            .init(kind: .expired, title: String(localized: "That code has expired"), message: message)
        case RemoteError.server(.denied, let message):
            .init(kind: .denied, title: String(localized: "Not allowed on \(name)"), message: message)
        case RemoteError.server(.updatePhone, let message):
            .init(kind: .updatePhone, title: String(localized: "Update OPM Remote"), message: message)
        case RemoteError.server(.updateComputer, let message):
            .init(kind: .updateComputer, title: String(localized: "Update OPM Desktop"), message: message)
        case RemoteError.timeout:
            .init(kind: .denied, title: String(localized: "Nobody answered on \(name)"),
                  message: String(localized: "Choose Allow in OPM Desktop when it asks. Show a new code and try again."))
        case RemoteError.server(_, let message):
            .init(kind: .other, title: String(localized: "Pairing didn’t work"), message: message)
        default:
            .init(kind: .unreachable, title: String(localized: "Lost \(name)"),
                  message: String(localized: "The connection dropped while pairing. Check Tailscale on both devices and try again."))
        }
    }

    /// The pairing connection is already signed in: keep it as the live one.
    private func adopt(_ conn: RemoteConnection, computer: PairedComputer, remote: RemoteComputer) {
        teardown()
        isDemo = false
        savedBeforeDemo = nil
        update(computer)
        current = computer
        paired.currentID = computer.id
        notice = nil
        pairing = .idle
        generation += 1
        let gen = generation
        conn.onPush = { [weak self] in self?.push($0) }
        conn.onEnd = { [weak self] in self?.lost($0, gen: gen) }
        connection = conn
        connected(remote)
        conn.startHeartbeat(every: settings.heartbeat)
        Task { await loadSessions() }
    }

    func cancelPairing() {
        pairingConnection?.close()
        pairingConnection = nil
        pairing = .idle
    }

    func clearPairingFailure() {
        if case .failed = pairing { pairing = .idle }
    }

    // MARK: Computers

    private func update(_ computer: PairedComputer) {
        if let i = computers.firstIndex(where: { $0.id == computer.id }) { computers[i] = computer } else { computers.append(computer) }
        if current?.id == computer.id { current = computer }
        paired.save(computers)
    }

    func switchTo(_ id: String) {
        guard let c = computers.first(where: { $0.id == id }), c.id != current?.id || isDemo else { return }
        teardown()
        isDemo = false
        current = c
        paired.currentID = c.id
        lastConnected = c.lastConnected
        attempt = 0
        connect()
    }

    /// Forgets a computer and its token on this phone.
    func remove(_ id: String) {
        tokens.remove(for: id)
        computers.removeAll { $0.id == id }
        paired.save(computers)
        guard current?.id == id else { return }
        teardown()
        current = computers.first
        paired.currentID = current?.id
        lastConnected = current?.lastConnected
        if current != nil { connect() }
    }

    private func forget(_ computer: PairedComputer, because message: String) {
        remove(computer.id)
        notice = message
    }

    /// Drops the connection and what came from it.
    private func teardown() {
        retryTask?.cancel()
        retryTask = nil
        generation += 1
        connection?.close()
        connection = nil
        link = .idle
        linkNote = nil
        sessions = nil
        sessionsError = nil
        conversation = nil
        composerError = nil
        attempt = 0
        firstFailure = nil
        rewatching = false
    }

    // MARK: Demo

    func startDemo() {
        savedBeforeDemo = current
        teardown()
        isDemo = true
        factory = DemoTransportFactory()
        current = PairedComputer(id: "demo", name: String(localized: "Demo Mac"), host: "demo", port: 0, platform: "mac")
        connect()
    }

    func exitDemo() {
        teardown()
        isDemo = false
        factory = realFactory
        drafts = [:]
        current = savedBeforeDemo
        savedBeforeDemo = nil
        lastConnected = current?.lastConnected
        if current != nil { connect() }
    }

    /// Back to the start: no computers, no tokens. For UI tests.
    func resetEverything() {
        teardown()
        tokens.removeAll()
        paired.clear()
        computers = []
        current = nil
        isDemo = false
        factory = realFactory
    }
}
