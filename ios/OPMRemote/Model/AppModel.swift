import Accessibility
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

extension Link {
    /// Not coming back by itself any moment: the page says so, with another try.
    var isOut: Bool {
        switch self {
        case .offline, .blocked: true
        default: false
        }
    }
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
        /// How long Send takes no taps after a stop put messages back in the box.
        var returnGrace: Duration = .seconds(1)
        /// A message without an answer goes out once more by itself only so long after Send was tapped.
        var repeatWithin: Duration = .seconds(60)
        /// Unreachable this long: the Offline screen.
        var offlineAfter: Double = 30
        var heartbeat: Duration = .seconds(15)
        var pairTimeout: Duration = .seconds(150)
        /// Starting a session or loading a model can take the computer a while.
        var startTimeout: Duration = .seconds(180)
        var appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        var build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        var phoneName = "iPhone"
        /// Where a dictation's words come from.
        var speech: @MainActor @Sendable () -> any SpeechSource = { LiveSpeech() }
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
    @ObservationIgnored private var olderAskedAgain = false
    private(set) var pairing: PairingStep = .idle
    /// Said on the Pair screen after the computer forgot this phone.
    var notice: String?
    /// What's typed in each session's box, kept until the computer accepts it.
    var drafts: [String: String] = [:]
    /// The photos in each box, kept and sent with what is typed there.
    var boxPhotos: [String: [BoxPhoto]] = [:]
    /// What went wrong with a box's photos.
    var photoProblem: [String: String] = [:]
    /// Someone is speaking into a box.
    var dictation: Dictation?
    var dictationProblem: BoxProblem?
    /// What this phone sent, until the computer says that Pi took it.
    var posted: [Posted] = [] { didSet { keepSent() } }
    /// The rest of the list of messages on their way: sent before the app was closed, or with a last word that nobody has
    /// read yet.
    @ObservationIgnored var remembered: [Remembered] = [] { didSet { keepSent() } }
    @ObservationIgnored var keptSent: [Sent] = []
    /// The keys of everything sent since the app started.
    @ObservationIgnored var mine: Set<String> = []
    /// What may have been sent after all, by the session whose box had it last.
    @ObservationIgnored var doubts: [String: [Doubt]] = [:]
    /// What to say in a session's page when it is opened next.
    @ObservationIgnored var notes: [String: String] = [:]
    @ObservationIgnored var lookingElsewhere = false
    /// Sessions whose last stop from this phone had no answer.
    @ObservationIgnored var lostStops: Set<String> = []
    @ObservationIgnored let images = ImageStore()
    /// What the open session's page says about its message box.
    var composerError: String? { didSet { if composerError != oldValue { sentenceSeen = false } } }
    /// Whether the page has shown that.
    @ObservationIgnored var sentenceSeen = false
    /// Sessions with a stop on its way, or whose box a stop has just put messages back into. Nothing is sent from them:
    /// a tap meant for Stop, or for what was typed, must not send what came back.
    var returning: Set<String> = []
    /// Sessions whose stop the computer hasn't answered yet: another tap on Stop would do nothing.
    private(set) var stopping: Set<String> = []
    /// What the computer in use can do beyond the first version, from its last hello.
    private(set) var features: Set<String> = []
    /// Try again was tapped and hasn't come to anything yet.
    private(set) var trying = false
    /// Sessions on their way into the archive (true) or out of it: shown there before the computer's list says so.
    var moving: [String: Bool] = [:]
    /// Sessions being moved to the computer's trash.
    var deleting: Set<String> = []
    /// Said for a moment above New session.
    var listNote: ListNote?
    @ObservationIgnored var listNoteTask: Task<Void, Never>?
    /// The archiving that Undo has to wait for.
    @ObservationIgnored var archiving: [String: Task<Void, Never>] = [:]
    /// The session this phone showed last.
    private(set) var lastLeft: String?
    /// Sessions that went away while the phone still showed them or held a message for them, newest first.
    private(set) var closed: [ClosedSession] = []
    /// Questions of the open session: what was typed for them and how their answers stand, by dialog id.
    var asks: [String: AskState] = [:]
    /// Said for a moment after a question went away without an answer from here.
    var answerNote: AnswerNote?
    /// The session being started, or why it didn't.
    var starting: Starting?
    /// A session to show now, whatever is on screen.
    var route: Route?
    /// A session just started here: what was typed for it goes out as soon as it is open.
    var firstMessage: String?

    /// Light, dark or the phone's own, kept on this phone.
    var theme: Theme { didSet { theme.keep(in: defaults) } }

    // MARK: Parts

    let settings: Settings
    private let realFactory: TransportFactory
    /// Follows from where we are, so nothing can leave the demo and keep its pretend computer.
    private var factory: TransportFactory { isDemo ? DemoTransportFactory() : realFactory }
    private let tokens: TokenStore
    private let paired: PairedComputers
    private(set) var connection: RemoteConnection?
    private var generation = 0
    /// Goes up when the phone turns to another computer: what was asked of, or shown for, the last one no longer counts.
    private(set) var era = 0
    @ObservationIgnored private var releases: [String: Task<Void, Never>] = [:]
    private var attempt = 0
    private var firstFailure: Date?
    private var retryTask: Task<Void, Never>?
    private var pairingConnection: RemoteConnection?
    private var rewatching = false
    private var attempting = false
    let defaults: UserDefaults
    private var savedBeforeDemo: PairedComputer?

    init(factory: TransportFactory = NetworkTransportFactory(), tokens: TokenStore = Keychain(),
         defaults: UserDefaults = .standard, settings: Settings = Settings()) {
        self.realFactory = factory
        self.tokens = tokens
        self.defaults = defaults
        theme = Theme(in: defaults)
        self.paired = PairedComputers(defaults: defaults)
        self.settings = settings
        computers = paired.load()
        current = computers.first { $0.id == paired.currentID } ?? computers.first
        lastConnected = current?.lastConnected
        keptSent = SentMessages(defaults: defaults).load()
        remembered = keptSent.filter { !$0.isOld }.map { Remembered(sent: $0) }
        keepSent()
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
        attempting = true
        hangUp()
        switch link {
        case .offline, .blocked: break
        default: link = attempt == 0 ? .connecting : .reconnecting(attempt: attempt)
        }
        Task { await run(computer, gen: gen) }
    }

    /// Back from the background, or Try again: at once, and from the start of the backoff.
    func reconnectNow(keepSaying: Bool = false) {
        guard current != nil else { return }
        if case .blocked = link, !keepSaying { link = .connecting }
        if link == .connected, let c = connection, !c.isClosed { return }
        attempt = 0
        // The time spent away doesn't count as unreachable.
        firstFailure = nil
        connect()
    }

    /// Try again, by hand: it shows for a moment even when the answer is immediate.
    func tryAgain() async {
        guard !trying else { return }
        trying = true
        defer { trying = false }
        reconnectNow(keepSaying: true)
        try? await Task.sleep(for: .milliseconds(700))
        while attempting { try? await Task.sleep(for: .milliseconds(50)) }
    }

    /// Lets go of the connection, and remembers when the computer was last heard over it.
    private func hangUp() {
        if let heard = connection?.lastHeard, link == .connected {
            lastConnected = heard
            if !isDemo, var c = current {
                c.lastConnected = heard
                update(c)
            }
        }
        connection?.close()
        connection = nil
        outOfTouch()
    }

    /// Into the background: iOS would close the connection anyway.
    func suspend() {
        dictation?.stop() // the microphone is for the screen that shows it; the words stay
        retryTask?.cancel()
        retryTask = nil
        generation += 1
        attempting = false
        hangUp()
        if link == .connected { link = .idle }
    }

    /// Nothing on screen is certain any more: no question can be answered, and nothing goes out by itself later.
    private func outOfTouch() {
        conversation?.setLive(false)
        firstMessage = nil
    }

    private func run(_ computer: PairedComputer, gen: Int) async {
        let token: String
        do {
            guard let saved = isDemo ? "demo" : try tokens.token(for: computer.id) else {
                forget(computer, because: String(localized: "This phone needs to be paired with \(computer.name) again."))
                return
            }
            token = saved
        } catch {
            Log.info("the Keychain can't be read")
            lost(.unreachable("keychain"), gen: gen,
                 note: String(localized: "This phone can’t read its key to \(computer.name) right now. Unlock the phone; it keeps trying."))
            return
        }
        do {
            Log.info("connecting to", address: "\(computer.host):\(computer.port)")
            let conn = RemoteConnection(transport: try factory.make(host: computer.host, port: computer.port))
            conn.onPush = { [weak self] in self?.push($0) }
            conn.onEnd = { [weak self] in self?.lost($0, gen: gen) }
            try await conn.open()
            guard gen == generation else { conn.close(); return }
            connection = conn
            let hello = try await conn.request(Requests.Hello(app: settings.appVersion, token: token), timeout: .seconds(10))
            guard gen == generation else { return }
            try Self.checkAge(of: hello.computer, sentence: String(localized: "OPM Desktop on \(hello.computer.name) is older than this app. Update OPM Desktop there."))
            connected(hello.computer)
            conn.startHeartbeat(every: settings.heartbeat)
            await catchUp(gen: gen)
            guard gen == generation else { return }
            // One that ended is opened again only when asked.
            if let store = conversation, store.ended == nil { await watch(store) }
        } catch let error as RemoteError {
            guard gen == generation else { return }
            helloFailed(error, computer: computer, gen: gen)
        } catch let error as TransportError {
            lost(error, gen: gen)
        } catch {
            lost(.closed(code: nil), gen: gen)
        }
    }

    /// Connected: the list, and what became of everything sent before.
    private func catchUp(gen: Int) async {
        let before = sessions ?? []
        if remembered.contains(where: \.sent.isOld) { remembered.removeAll(where: \.sent.isOld) }
        await loadSessions()
        guard gen == generation else { return }
        await look()
        guard gen == generation else { return }
        closeGone(before.map(\.id) + sentSessions, titles: Dictionary(before.map { ($0.id, $0.title) }, uniquingKeysWith: { a, _ in a }))
    }

    private func connected(_ computer: RemoteComputer) {
        Log.info("connected")
        attempt = 0
        attempting = false
        firstFailure = nil
        rewatching = false
        link = .connected
        features = Set(computer.features ?? [])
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
        attempting = false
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
    private func lost(_ error: TransportError, gen: Int, note: String? = nil) {
        guard gen == generation else { return }
        generation += 1
        attempting = false
        hangUp()
        switch error {
        case .closed(let code):
            Log.info("connection ended, code \(code.map(String.init) ?? "none")")
            if code == Remote.Close.unauthorized || code == Remote.Close.removed, let c = current {
                forget(c, because: String(localized: "\(c.name) removed this phone. Pair again to use it."))
                return
            }
            linkNote = code == Remote.Close.off
                ? String(localized: "Remote control is off in OPM Desktop on \(current?.name ?? "your computer").")
                : note
        case .tailscaleOff:
            Log.info("Tailscale is off")
            linkNote = String(localized: "Tailscale is off on this phone. Open the Tailscale app and connect it.")
        case .notTailscale:
            Log.info("not a Tailscale address")
            linkNote = String(localized: "The address of \(current?.name ?? "your computer") isn’t a Tailscale address, so this app doesn’t connect to it. Pair with it again.")
        case .unreachable:
            linkNote = note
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
            lookElsewhere()
        case .snapshot(let snap):
            guard let store = conversation, store.session == snap.session else { return }
            let before = (store.epoch, store.dialogs)
            store.apply(snap)
            rewatching = false
            // After a new epoch the same questions have new ids: nothing says they were answered.
            if before.0 == store.epoch { settled(store, before: before.1) }
            if firstMessage == store.session {
                firstMessage = nil
                Task { await send() }
            }
        case .update(let update):
            guard let store = conversation else { return }
            let before = store.dialogs
            switch store.apply(update) {
            case .applied:
                rewatching = false
                settled(store, before: before)
            case .ignored:
                break
            case let .rewatch(epoch, after):
                store.setLive(false)
                // After a refusal it's up to the person: asking on every update would only repeat it.
                guard !rewatching, store.problem == nil else { return }
                rewatching = true
                Log.info("rewatching after a gap or a new epoch")
                Task { await watch(store, epoch: epoch, after: after) }
            }
        case let .ended(session, message):
            if conversation?.session == session { conversation?.markEnded(message) }
        case .fates(let fates):
            hear(fates)
        default:
            break
        }
    }

    // MARK: Sessions and the conversation

    /// Whether a fresh list came.
    @discardableResult
    func loadSessions() async -> Bool {
        guard let conn = connection else { return false }
        do {
            let list = try await conn.request(Requests.Sessions()).sessions
            guard connection === conn else { return false }
            sessions = list
            sessionsError = nil
            lookElsewhere()
            return true
        } catch {
            // A lost connection says so itself, and loads the list when it's back.
            if connection === conn, sessions == nil { sessionsError = Self.sentence(error) }
            return false
        }
    }

    func open(_ session: String) {
        if let conversation {
            if conversation.session == session { return }
            keepUnseen()
            lastLeft = conversation.session
        }
        let store = ConversationStore(session: session)
        conversation = store
        composerError = notes.removeValue(forKey: session) ?? (isDoubtful(session) ? Self.doubt : nil)
        sentenceSeen = false
        answerNote = nil
        if firstMessage != session { firstMessage = nil }
        rewatching = false
        Task { await watch(store) }
    }

    func close(_ session: String) {
        guard let conversation, conversation.session == session else { return }
        lastLeft = session
        keepUnseen()
        self.conversation = nil
        let conn = connection, title = conversation.state?.title
        Task { _ = try? await conn?.request(Requests.Unwatch()) }
        // Closed just before the computer could say that it has it no more: the list does.
        if let sessions, !sessions.contains(where: { $0.id == session }) {
            Task { if await loadSessions() { closeGone([session], titles: title.map { [session: $0] } ?? [:]) } }
        }
    }

    private func watch(_ store: ConversationStore) async {
        await watch(store, epoch: store.epoch, after: store.isLoaded ? store.seq : nil)
    }

    func watch(_ store: ConversationStore, epoch: String?, after: Int?) async {
        guard let conn = connection else { return }
        do {
            _ = try await conn.request(Requests.Watch(session: store.session, epoch: epoch, after: after))
            guard connection === conn, conversation === store else { return }
            store.problem = nil
            store.olderProblem = nil
            store.setLive(true)
            await look(in: store.session)
        } catch {
            guard connection === conn, conversation === store else { return }
            let closed = await closedIfGone(store, error)
            guard !closed, connection === conn, conversation === store else { return }
            store.reopening = false
            rewatching = false
            store.problem = Self.sentence(error)
        }
    }

    /// Opens a session that ended once more. Without the epoch and place, so that it answers with all of it.
    func openAgain() {
        guard let store = conversation, store.ended != nil, !store.reopening else { return }
        guard let conn = connection else { return }
        store.problem = nil
        store.reopening = true
        Task {
            await watch(store, epoch: nil, after: nil)
            // The snapshot that ends this comes right behind the answer, unless the link went.
            if connection !== conn { store.reopening = false }
        }
    }

    /// Try again, after the computer couldn't open the session.
    func watchAgain() {
        guard let store = conversation else { return }
        store.problem = nil
        Task { await watch(store) }
    }

    static func sentence(_ error: Error) -> String {
        (error as? RemoteError ?? .disconnected).message
    }

    /// The computer doesn't know the session any more (its ids are new on every run of OPM Desktop): back to the list,
    /// which says so and keeps what was typed. `not-found` alone doesn't mean that: the session's folder may be gone, or
    /// its Pi just stopped. The session is closed only when a fresh list no longer has it; otherwise the computer's
    /// sentence is what to show.
    func closedIfGone(_ store: ConversationStore, _ error: Error) async -> Bool {
        guard case RemoteError.server(.notFound, _) = error else { return false }
        let session = store.session
        let title = store.state?.title ?? sessions?.first { $0.id == session }?.title
        guard await loadSessions(), conversation === store, sessions?.contains(where: { $0.id == session }) == false else { return false }
        let conn = connection
        await look(in: session)
        guard conversation === store, connection === conn else { return false }
        keepUnseen()
        addClosed(session, title: title)
        conversation = nil
        composerError = nil
        return true
    }

    /// A session that couldn't be started, after the person went on to something else: said on the list, with its message.
    func addNotStarted(_ said: String, message: String, photos: [Photo]) {
        let blank = message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        closed.insert(ClosedSession(session: "start-\(UUID().uuidString)", said: said, unsent: blank ? nil : message, photos: photos), at: 0)
    }

    func addCard(_ card: ClosedSession) { closed.insert(card, at: 0) }

    func addClosed(_ session: String, title: String?) {
        loseReplaced(session)
        listLost(session)
        if dictation?.box == session { dictation?.stop() }
        let doubtful = isDoubtful(session)
        let typed = drafts.removeValue(forKey: session) ?? ""
        // Nothing can say any more where these went.
        let sent = posted(in: session), waited = sent.filter { $0.stage == .there }.sorted(by: Posted.order)
        // Some of it was, if the box was left as it is and nobody has read that.
        let maybeSent = doubtful || sent.contains { $0.stage != .unsure } || notes[session]?.contains(Self.sentAsItWas) == true
        let onCards = closed.flatMap(\.keys)
        for p in sent { toBeRead(p, .unknown) }
        forgetPosted(session)
        let draft = Self.box(waited.map(\.text), typed)
        putBack(waited.flatMap(\.photos), in: session)
        let photos = photos(in: session), unready = (boxPhotos[session] ?? []).count - photos.count
        boxPhotos[session] = nil
        let blank = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        closed.removeAll { $0.session == session }
        var card = ClosedSession(session: session, title: title, unsent: blank ? nil : draft, photos: photos, unready: unready)
        card.maybeSent = card.hasMessage && maybeSent
        card.keys = remembered.filter { $0.sent.session == session && $0.last != nil && !onCards.contains($0.sent.key) }.map(\.sent.key)
        closed.insert(card, at: 0)
    }

    func dismissClosed(_ id: ClosedSession.ID) {
        closed.removeAll { $0.id == id }
    }

    /// Older items, when the top of the conversation comes into view.
    func loadOlder() async {
        guard let store = conversation, store.more, let first = store.rows.first?.id else { return }
        guard !loadingOlder else {
            olderAskedAgain = true
            return
        }
        guard let conn = connection else {
            store.olderProblem = RemoteError.disconnected.message
            return
        }
        let epoch = store.epoch
        // Another conversation by the time they come, or a newer copy of this one: they don't fit above it.
        var fits: Bool { conversation === store && store.epoch == epoch && store.rows.first?.id == first }
        loadingOlder = true
        olderAskedAgain = false
        store.olderProblem = nil
        do {
            let reply = try await conn.request(Requests.History(session: store.session, before: first))
            guard fits else { return await olderCameTooLate() }
            store.prepend(reply.items, more: reply.more)
        } catch {
            guard fits else { return await olderCameTooLate() }
            // Whatever the reason, `not-found` included: only the older messages are missing, the session stays open.
            store.olderProblem = Self.sentence(error)
        }
        loadingOlder = false
    }

    /// The conversation that came meanwhile may have asked for its own.
    private func olderCameTooLate() async {
        loadingOlder = false
        if olderAskedAgain { await loadOlder() }
    }

    // MARK: Sending

    enum BusyMode: Sendable { case steer, queue }

    /// Sends the session's draft: a new message when idle; while it works, steers (default) or queues.
    func send(_ busyMode: BusyMode = .steer) async {
        guard let store = conversation else { return }
        let session = store.session
        let draft = drafts[session] ?? ""
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let photos = photos(in: session)
        guard !text.isEmpty || !photos.isEmpty, !isPreparing(session), photosBlocked(session, model: store.state?.model) == nil,
              !sending, !confirming, !returning.contains(session), dictation?.box != session else { return }
        guard text.count <= Remote.Limits.text else {
            composerError = String(localized: "That message is too long to send.")
            return
        }
        guard let conn = connection, isConnected else {
            composerError = String(localized: "Not connected. Your message stays here until you can send it.")
            return
        }
        let mode: Requests.Send.Mode = (store.state?.status.isBusy ?? false) ? (busyMode == .steer ? .steer : .followUp) : .prompt
        var message = Posted(key: UUID().uuidString.lowercased(), computer: current?.id, session: session, title: store.state?.title,
                             epoch: store.epoch, draft: draft, text: text, photos: photos, mode: mode)
        // All of the box goes, so the doubt goes with it, and comes back if it is refused.
        message.doubts = doubts(in: session)
        doubts[session] = nil
        mine.insert(message.key)
        posted.append(message)
        photoProblem[session] = nil
        clearSentence(session)
        await post(message, over: conn)
    }

    /// Sends what `posted` holds, the first time or once more.
    func post(_ p: Posted, over conn: RemoteConnection) async {
        let session = p.session, sentIn = era
        do {
            let images = await Self.images(p.photos)
            _ = try await conn.request(Requests.Send(session: session, epoch: p.epoch, text: p.text, images: images, mode: p.mode,
                                                     key: p.key), timeout: Self.patience(p.photos))
            // Whatever is on screen by now. What was typed meanwhile stays.
            hear([p.key: .waiting])
            lostStops.remove(session)
            // The answer to a repeated one is that of the first, which may be over by now.
            if !p.repeats { await look(in: session) }
        } catch let error as RemoteError {
            guard let i = posted.firstIndex(where: { $0.key == p.key && $0.stage == .sending }) else { return }
            if case .server(_, let message) = error {
                toBeRead(p, .returned)
                posted.remove(at: i)
                // OPM Desktop started again since the first time, and knows nothing of that.
                doubt(p.doubts, in: session)
                if !p.repeats, case .server(.notFound, _) = error { doubt([Doubt(p)], in: session) }
                guard era == sentIn else { return }
                if let store = conversation, store.session == session, await closedIfGone(store, error) { return }
                if era == sentIn { tell(session, message) }
                return
            }
            // No answer: it may have arrived.
            posted[i].stage = .looking
            guard era == sentIn else { return }
            if conversation?.session == session, sentenceSeen || composerError == nil { composerError = Self.checking }
            // On whatever connection there is: a new one may have asked before this one was given up.
            if isConnected { await look(in: session) }
        } catch {
            posted.removeAll { $0.key == p.key }
            composerError = RemoteError.disconnected.message
        }
    }

    @concurrent
    private static func images(_ photos: [Photo]) async -> [Requests.Send.Image]? {
        photos.isEmpty ? nil : photos.map { .init(mimeType: "image/jpeg", data: $0.jpeg.base64EncodedString()) }
    }

    /// Longer than for a text alone, by what the photos take on a slow line.
    private static func patience(_ photos: [Photo]) -> Duration {
        .seconds(30 + photos.reduce(0) { $0 + $1.jpeg.count } / 40_000)
    }

    func stop() async {
        guard let store = conversation, let conn = connection else { return }
        let sentIn = era
        do {
            try await halt(store.session, title: store.state?.title, on: conn)
        } catch {
            guard era == sentIn else { return }
            // What came back unsure says more than that the link is down.
            if await !closedIfGone(store, error), conversation === store, !isDoubtful(store.session) { tell(store.session, Self.sentence(error)) }
        }
    }

    /// Stops a session, open or not, and puts what the computer still had waiting back into its box.
    func halt(_ session: String, title: String?, on conn: RemoteConnection) async throws {
        guard stopping.insert(session).inserted else { return }
        returning.insert(session)
        let sentIn = era
        defer {
            if era == sentIn {
                stopping.remove(session)
                stopEnded(session)
                release(session)
            }
        }
        // What Pi doesn't have yet is not to reach it after this.
        for i in posted.indices where posted[i].session == session { posted[i].repeats = false }
        do {
            let reply = try await conn.request(Requests.Stop(session: session))
            guard era == sentIn else { return }
            handBack(reply.queued, reply.keys, to: session)
            // Until the page shows that the run is over: the second tap of two is not a second stop.
            let end = ContinuousClock.now + settings.returnGrace
            while era == sentIn, isConnected, let store = conversation, store.session == session, store.state?.status.isBusy == true, .now < end {
                try? await Task.sleep(for: .milliseconds(20))
            }
        } catch {
            if case RemoteError.server = error { throw error }
            lostStops.insert(session)
            if era == sentIn { await stopLost(session) }
            throw error
        }
    }

    /// The box with these before what is typed in it, a blank line between.
    private static func box(_ queued: [String], _ draft: String) -> String {
        // One with photos alone has no words.
        let queued = queued.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard !queued.isEmpty else { return draft }
        let blank = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return (queued + (blank ? [] : [draft])).joined(separator: "\n\n")
    }

    /// Messages that waited go back into the session's box, before what is typed there.
    func giveBack(_ messages: [(text: String, photos: [Photo])], to session: String) {
        // Of photos alone that came from elsewhere nothing is here.
        let messages = messages.filter { !$0.photos.isEmpty || !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard !messages.isEmpty else { return }
        drafts[session] = Self.box(messages.map(\.text), drafts[session] ?? "")
        putBack(messages.flatMap(\.photos), in: session)
        if conversation?.session == session {
            AccessibilityNotification.Announcement(messages.count == 1 ? String(localized: "A message that was waiting is back in the message box")
                : String(localized: "\(messages.count) messages that were waiting are back in the message box")).post()
        }
    }

    /// Send comes where Stop was, so a second tap on Stop lands on it: it takes no taps for a moment after.
    func release(_ session: String) {
        releases[session]?.cancel()
        guard !(drafts[session] ?? "").isEmpty || !(boxPhotos[session] ?? []).isEmpty else { returning.remove(session); return }
        releases[session] = Task { [era] in
            try? await Task.sleep(for: settings.returnGrace)
            // Another stop may be on its way by now: that one lets go.
            if !Task.isCancelled, self.era == era, !stopping.contains(session) { returning.remove(session) }
        }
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
                                    message: Self.olderThanThis(code.name)))
            return
        }
        pairingConnection?.close()
        pairingConnection = nil
        let transport: RemoteTransport
        do {
            transport = try realFactory.make(host: code.host, port: code.port)
        } catch {
            Log.info("pairing: not a Tailscale address")
            pairing = .failed(.init(kind: .invalidCode, title: String(localized: "That isn’t a Tailscale address"),
                                    message: String(localized: "This app connects to a computer only through Tailscale, and this code has another address. Scan the code that OPM Desktop shows under Settings > Remote control.")))
            return
        }
        pairing = .connecting(name: code.name)
        Log.info("pairing with", address: "\(code.host):\(code.port)")
        let conn = RemoteConnection(transport: transport)
        pairingConnection = conn
        do {
            try await conn.open()
        } catch {
            guard pairingConnection === conn else { return }
            if error as? TransportError == .tailscaleOff {
                Log.info("pairing: Tailscale is off")
                pairing = .failed(.init(kind: .unreachable, title: String(localized: "Tailscale is off on this phone"),
                                        message: String(localized: "Open the Tailscale app and connect it, then try again.")))
                return
            }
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
            try Self.checkAge(of: reply.computer, sentence: Self.olderThanThis(code.name))
            try tokens.save(reply.token, for: reply.computer.id)
            pairingConnection = nil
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

    private static func olderThanThis(_ name: String) -> String {
        String(localized: "OPM Desktop on \(name) is older than this app. Update OPM Desktop there, then show a new code.")
    }

    /// One that can't say what became of a message isn't used at all.
    private static func checkAge(of computer: RemoteComputer, sentence: String) throws {
        guard computer.features?.contains(RemoteComputer.Feature.messageKeys) == true else { throw RemoteError.server(code: .updateComputer, message: sentence) }
    }

    private static func failure(_ error: Error, name: String) -> PairingFailure {
        switch error {
        case RemoteError.server(.codeExpired, _):
            .init(kind: .expired, title: String(localized: "This code has expired"),
                  message: String(localized: "Get a new one in OPM Desktop, Settings, Remote control."))
        case RemoteError.server(.denied, _):
            .init(kind: .denied, title: String(localized: "Not allowed on \(name)"),
                  message: String(localized: "Show a new code there, and choose Allow when it asks."))
        case RemoteError.server(.updatePhone, let message):
            .init(kind: .updatePhone, title: String(localized: "Update OPM Remote"), message: message)
        case RemoteError.server(.updateComputer, let message):
            .init(kind: .updateComputer, title: String(localized: "Update OPM Desktop"), message: message)
        case is KeychainError:
            .init(kind: .other, title: String(localized: "This phone couldn’t keep the pairing"),
                  message: String(localized: "\(name) allowed it, but the key couldn’t be saved in this phone’s Keychain. Show a new code and try again. If it happens again, restart the phone."))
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
        leaveComputer()
        update(computer)
        // The computer knows this phone by a new id now, and nothing of what the old one sent: the same key would not keep
        // a message from being sent twice.
        for i in posted.indices where posted[i].computer == computer.id { posted[i].repeats = false }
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
        Task { await catchUp(gen: gen) }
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
        keepSent()
    }

    func switchTo(_ id: String) {
        guard let c = computers.first(where: { $0.id == id }), c.id != current?.id || isDemo else { return }
        leaveComputer()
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
        remembered.removeAll { $0.sent.computer == id }
        keepSent()
        guard current?.id == id else { return }
        leaveComputer()
        current = computers.first
        paired.currentID = current?.id
        lastConnected = current?.lastConnected
        if current != nil { connect() }
    }

    private func forget(_ computer: PairedComputer, because message: String) {
        remove(computer.id)
        notice = message
    }

    /// Drops the connection and what came from it. Out of the demo, that is all of it, whatever was typed included.
    private func leaveComputer() {
        dictation?.stop() // a late word must not land in another computer's box
        dictationProblem = nil
        keepUnseen()
        if isDemo {
            isDemo = false
            savedBeforeDemo = nil
            drafts = [:]
            boxPhotos = [:]
            photoProblem = [:]
            posted.removeAll { $0.computer == current?.id }
            askAgain { _ in true }
            doubts = [:]
            notes = [:]
            lostStops = []
            lastConnected = nil
        }
        era += 1
        images.forget()
        // No answer comes from there any more. What was sent is kept, to be asked for when it is in use again.
        for i in posted.indices where posted[i].stage == .sending { posted[i].stage = .looking }
        for i in posted.indices { posted[i].isBack = false }
        returning = []
        stopping = []
        let cards = Set(closed.flatMap(\.keys))
        askAgain { cards.contains($0.sent.key) }
        closed = []
        asks = [:]
        answerNote = nil
        starting = nil
        moving = [:]
        deleting = []
        archiving = [:]
        dismissListNote()
        lastLeft = nil
        features = []
        route = nil
        firstMessage = nil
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
        guard !isDemo else { return }
        let before = current
        leaveComputer()
        savedBeforeDemo = before
        isDemo = true
        current = PairedComputer(id: "demo", name: String(localized: "Demo computer"), host: "demo", port: 0, platform: "demo")
        connect()
    }

    func exitDemo() {
        let before = savedBeforeDemo
        leaveComputer()
        // The one from before, unless it was removed meanwhile.
        current = computers.first { $0.id == before?.id } ?? computers.first
        lastConnected = current?.lastConnected
        if current != nil { connect() }
    }

    /// Back to the start: no computers, no tokens. For UI tests.
    func resetEverything() {
        leaveComputer()
        tokens.removeAll()
        paired.clear()
        remembered = []
        theme = .system
        computers = []
        current = nil
        keepSent()
    }
}
