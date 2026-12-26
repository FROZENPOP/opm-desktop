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
        /// After catching up, how long a message whose reply was lost may take to show.
        var confirmGrace: Duration = .milliseconds(1500)
        /// How long Send takes no taps after a stop put messages back in the box.
        var returnGrace: Duration = .seconds(1)
        /// After catching up, how long a stop whose answer was lost may still take to empty the queue.
        var lateStop: Duration = .seconds(30)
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
    /// What waits in each session.
    @ObservationIgnored var lines: [String: QueueLine] = [:]
    @ObservationIgnored let images = ImageStore()
    var composerError: String?
    private(set) var sending = false
    /// Sessions with a stop on its way, or whose box a stop has just put messages back into. Nothing is sent from them:
    /// a tap meant for Stop, or for what was typed, must not send what came back.
    private(set) var returning: Set<String> = []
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
    private var unconfirmed: [String: Unconfirmed] = [:]
    @ObservationIgnored private var releases: [String: Task<Void, Never>] = [:]
    /// Sessions left while messages waited in them, as they were then.
    @ObservationIgnored private var left: [String: ConversationStore] = [:]
    /// By session: what waited when a stop went out, until its answer is in or the conversation shows where it went.
    private var held: [String: HeldQueue] = [:]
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
        Log.info("connecting to", address: "\(computer.host):\(computer.port)")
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
            let before = sessions
            await loadSessions()
            guard gen == generation else { return }
            keepDrafts(of: before)
            // One that ended is opened again only when asked.
            if let store = conversation {
                if store.ended == nil { await watch(store) } else { Task { await recover(store) } }
            }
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
        if case .closed(let code) = error {
            Log.info("connection ended, code \(code.map(String.init) ?? "none")")
            if code == Remote.Close.unauthorized || code == Remote.Close.removed, let c = current {
                forget(c, because: String(localized: "\(c.name) removed this phone. Pair again to use it."))
                return
            }
            linkNote = code == Remote.Close.off
                ? String(localized: "Remote control is off in OPM Desktop on \(current?.name ?? "your computer").")
                : note
        } else {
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
            keepHeld()
        case .snapshot(let snap):
            guard let store = conversation, store.session == snap.session else { return }
            let before = (store.epoch, store.dialogs)
            store.apply(snap)
            rewatching = false
            noteHeld(store)
            followLine(store)
            checkUnconfirmed(store)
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
                noteHeld(store)
                followLine(store)
                checkUnconfirmed(store)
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
            keepHeld()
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
            leave(conversation)
        }
        let store = ConversationStore(session: session)
        conversation = store
        composerError = nil
        answerNote = nil
        if firstMessage != session { firstMessage = nil }
        rewatching = false
        Task { await watch(store) }
    }

    func close(_ session: String) {
        guard let conversation, conversation.session == session else { return }
        leave(conversation)
        self.conversation = nil
        let conn = connection
        Task { _ = try? await conn?.request(Requests.Unwatch()) }
    }

    private func leave(_ store: ConversationStore) {
        lastLeft = store.session
        if store.isLoaded { left[store.session] = store.ended == nil && !Baseline.queue(store).isEmpty ? store : nil }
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
            Task { await recover(store) }
            await confirm(store)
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

    private func addClosed(_ session: String, title: String?) {
        if dictation?.box == session { dictation?.stop() }
        let typed = drafts.removeValue(forKey: session) ?? ""
        // Nothing can say any more where these went.
        let waited = held.removeValue(forKey: session)?.texts ?? []
        let draft = Self.box(waited, typed)
        putBack(lines[session]?.takeLost(waited, ended: true) ?? [], in: session)
        lines[session] = nil
        let photos = photos(in: session), unready = (boxPhotos[session] ?? []).count - photos.count
        boxPhotos[session] = nil
        let maybeSent = unconfirmed.removeValue(forKey: session)?.draft == typed || !waited.isEmpty
        let blank = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        closed.removeAll { $0.session == session }
        var card = ClosedSession(session: session, title: title, unsent: blank ? nil : draft, photos: photos, unready: unready)
        card.maybeSent = card.hasMessage && maybeSent
        closed.insert(card, at: 0)
    }

    /// Messages typed in sessions that `before` listed and the computer no longer has.
    private func keepDrafts(of before: [RemoteSession]?) {
        guard let before, let sessions else { return }
        let there = Set(sessions.map(\.id))
        for s in before where !there.contains(s.id) && s.id != conversation?.session {
            guard !(drafts[s.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !(boxPhotos[s.id] ?? []).isEmpty else { continue }
            addClosed(s.id, title: s.title)
        }
    }

    /// The same for what a lost stop took out of the queue of a session that is gone since.
    private func keepHeld() {
        guard let sessions else { return }
        for (id, h) in held where h.lost && h.computer == current?.id && id != conversation?.session && !sessions.contains(where: { $0.id == id }) {
            addClosed(id, title: h.title)
        }
    }

    func dismissClosed(_ id: ClosedSession.ID) {
        closed.removeAll { $0.id == id }
    }

    /// Older items, when the top of the conversation comes into view.
    func loadOlder() async {
        guard let store = conversation, store.more, !loadingOlder, let first = store.rows.first?.id else { return }
        guard let conn = connection else {
            store.olderProblem = RemoteError.disconnected.message
            return
        }
        loadingOlder = true
        store.olderProblem = nil
        defer { loadingOlder = false }
        do {
            let reply = try await conn.request(Requests.History(session: store.session, before: first))
            unconfirmed[store.session]?.ignore(reply.items)
            held[store.session]?.ignore(reply.items)
            lines[store.session]?.ignore(reply.items)
            store.prepend(reply.items, more: reply.more)
        } catch {
            // Whatever the reason, `not-found` included: only the older messages are missing, the session stays open.
            store.olderProblem = Self.sentence(error)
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
        let sentIn = era
        let epoch = store.epoch // now, not after the photos are ready: the page can show another conversation by then
        followLine(store)
        let outgoing = Unconfirmed(draft: draft, text: text, photos: photos, mode: mode, place: lines[session]?.next ?? 0, store: store)
        unconfirmed[session] = nil
        photoProblem[session] = nil
        sending = true
        defer { sending = false }
        do {
            let images = await Self.images(photos)
            _ = try await conn.request(Requests.Send(session: session, epoch: epoch, text: text, images: images, mode: mode), timeout: Self.patience(photos))
            guard era == sentIn else { return }
            composerError = nil
            lines[session]?.isMine(outgoing, answered: true)
            // The page was closed meanwhile. A stop from the list needs to know what was there before.
            if conversation !== store, store.isLoaded { left[session] = left[session] ?? store }
            // Keep anything typed while it was sending.
            took(outgoing, from: session)
        } catch let error as RemoteError {
            guard era == sentIn else { return }
            if case .server(_, let message) = error {
                if await !closedIfGone(store, error), era == sentIn, conversation?.session == session { composerError = message }
                return
            }
            // No answer: it may have arrived. Look once caught up, and never send it a second time unasked.
            unconfirmed[session] = outgoing
            guard let shown = conversation, shown.session == session else { return }
            composerError = String(localized: "Your computer didn’t confirm your message. Checking whether it arrived…")
            checkUnconfirmed(shown)
            if connection === conn { await confirm(store) }
        } catch {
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

    /// Who is still in line. A stop on its way doesn't change that: what is taken up meanwhile isn't handed back.
    private func followLine(_ store: ConversationStore) {
        let session = store.session
        lines[session, default: QueueLine()].follow(store, sending: sending || unconfirmed[session] != nil,
                                                    stopping: stopping.contains(session) || held[session] != nil)
    }

    /// Whether this session's last message is still being looked for; sending waits for that.
    var confirming: Bool {
        guard let session = conversation?.session, let u = unconfirmed[session] else { return false }
        return !u.settled
    }

    /// The message turned up in the conversation or the queue: it was sent after all.
    private func checkUnconfirmed(_ store: ConversationStore) {
        guard let u = unconfirmed[store.session], u.arrived(in: store) else { return }
        unconfirmed[store.session] = nil
        lines[store.session]?.isMine(u, answered: false)
        took(u, from: store.session)
        composerError = nil
    }

    /// After watching again: everything missed comes before the answer to one more request. Then a moment for the
    /// message to show, and if it hasn't, say so. It is still looked for after that, in case it's late.
    private func confirm(_ store: ConversationStore) async {
        guard unconfirmed[store.session]?.settled == false, let conn = connection else { return }
        do {
            _ = try await conn.request(Requests.Sessions())
        } catch RemoteError.disconnected {
            return
        } catch {}
        try? await Task.sleep(for: settings.confirmGrace)
        guard connection === conn, conversation === store, store.isLoaded else { return }
        checkUnconfirmed(store)
        guard unconfirmed[store.session] != nil else { return }
        unconfirmed[store.session]?.settled = true
        composerError = String(localized: "Your message may not have been sent. Check before you send it again.")
    }

    func stop() async {
        guard let store = conversation, let conn = connection else { return }
        let sentIn = era
        do {
            try await halt(store.session, title: store.state?.title, on: conn)
        } catch {
            guard era == sentIn else { return }
            if await !closedIfGone(store, error), conversation === store { composerError = Self.sentence(error) }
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
                release(session)
            }
        }
        // An earlier stop may have been lost, and what it took not found yet.
        let earlier = held[session]
        held[session] = earlier ?? HeldQueue(computer: current?.id, title: title)
        held[session]?.lost = false
        if earlier == nil { lines[session]?.stopGoesOut() }
        // Stopped from the list: what was waiting when this phone last had it open.
        if let store = conversation, store.session == session, store.isLoaded { noteHeld(store) } else if let store = left[session] { held[session]?.note(store) }
        left[session] = nil
        for m in lines[session]?.unseen ?? [] where earlier == nil { held[session]?.add(m.text, steers: m.steers) }
        do {
            let queued = try await conn.request(Requests.Stop(session: session)).queued
            guard era == sentIn else { return }
            held[session]?.remove(queued)
            if earlier == nil { held[session] = nil } else { lose(session) }
            let back = lines[session]?.takeBack(queued, all: earlier == nil)
            giveBack(queued, with: back?.photos ?? [], to: session)
            if back?.sure == false { composerError = String(localized: "Your message may not have been sent. Check before you send it again.") }
        } catch {
            if era == sentIn { lose(session) }
            throw error
        }
    }

    func forgetHeld(_ session: String) {
        held[session] = nil
        left[session] = nil
        lines[session] = nil
    }

    private func noteHeld(_ store: ConversationStore) {
        if held[store.session]?.lost == false { held[store.session]?.note(store) }
    }

    /// No answer will say what waited in this session: look for it, now or when it is watched again.
    private func lose(_ session: String) {
        held[session]?.lost = true
        if held[session]?.texts.isEmpty == true { held[session] = nil }
        if let store = conversation, store.session == session, isConnected { Task { await recover(store) } }
    }

    /// After a stop whose answer was lost: what the computer no longer has goes back into the box, once, and is never
    /// sent from here. What it still has stays there; the stop may only be late, so that is watched for a while.
    private func recover(_ store: ConversationStore) async {
        let session = store.session
        guard held[session]?.lost == true, let conn = connection else { return }
        // Everything missed comes before this answer.
        _ = try? await conn.request(Requests.Sessions())
        let end = ContinuousClock.now + settings.lateStop
        var last: [String] = []
        while connection === conn, conversation === store, store.isLoaded, let h = held[session], h.lost {
            let missing = h.missing(in: store)
            // Twice in a row: a message leaves the queue a moment before it shows in the conversation.
            if !missing.isEmpty, missing == last {
                let sure = h.isSure(in: store) && unconfirmed[session] == nil
                held[session]?.remove(missing)
                returning.insert(session)
                giveBack(missing, with: lines[session]?.takeLost(missing) ?? [], to: session)
                release(session)
                composerError = sure
                    ? String(localized: "Your computer didn’t confirm the stop. What was still waiting is back in the message box.")
                    : String(localized: "Your computer didn’t confirm the stop. What was waiting is back in the message box, but it may have been sent. Check before you send it again.")
            } else if missing.isEmpty, !h.isWaiting(in: store) || ContinuousClock.now > end {
                held[session] = nil
            }
            last = missing
            try? await Task.sleep(for: settings.confirmGrace)
        }
    }

    /// The box with these before what is typed in it, a blank line between.
    private static func box(_ queued: [String], _ draft: String) -> String {
        // One with photos alone has no words.
        let queued = queued.filter { !Baseline.key($0).isEmpty }
        guard !queued.isEmpty else { return draft }
        let blank = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return (queued + (blank ? [] : [draft])).joined(separator: "\n\n")
    }

    /// Messages a stop took out of the queue go back into the session's box, before what is typed there.
    func giveBack(_ queued: [String], with photos: [Photo] = [], to session: String) {
        guard !queued.isEmpty else { return }
        drafts[session] = Self.box(queued, drafts[session] ?? "")
        putBack(photos, in: session)
        // Photos alone that came from elsewhere: nothing of them is here.
        let nothing = photos.isEmpty && queued.allSatisfy { Baseline.key($0).isEmpty }
        if conversation?.session == session, !nothing {
            AccessibilityNotification.Announcement(queued.count == 1 ? String(localized: "A message that was waiting is back in the message box")
                : String(localized: "\(queued.count) messages that were waiting are back in the message box")).post()
        }
    }

    /// Send comes where Stop was, so a second tap on Stop lands on it: it takes no taps for a moment after.
    private func release(_ session: String) {
        releases[session]?.cancel()
        guard !(drafts[session] ?? "").isEmpty || !(boxPhotos[session] ?? []).isEmpty else { returning.remove(session); return }
        releases[session] = Task { [era] in
            try? await Task.sleep(for: settings.returnGrace)
            // Another stop may be on its way by now: that one lets go.
            if !Task.isCancelled, self.era == era, !stopping.contains(session) { returning.remove(session) }
        }
    }

    /// The message was sent: it leaves the box, and what a stop put before it meanwhile stays.
    private func took(_ sent: Unconfirmed, from session: String) {
        let draft = sent.draft
        boxPhotos[session]?.removeAll { p in sent.photos.contains { $0.id == p.id } }
        guard let now = drafts[session] else { return }
        if now == draft { drafts[session] = "" } else if now.hasSuffix("\n\n" + draft) { drafts[session] = String(now.dropLast(draft.count + 2)) }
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
        Log.info("pairing with", address: "\(code.host):\(code.port)")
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
        if isDemo {
            isDemo = false
            savedBeforeDemo = nil
            drafts = [:]
            boxPhotos = [:]
            photoProblem = [:]
            lines = [:]
            held = held.filter { $0.value.computer != current?.id }
            lastConnected = nil
        }
        era += 1
        images.forget()
        // No answer comes from there any more. What waited is kept like what was typed, for when it is in use again.
        returning = []
        stopping = []
        left = [:]
        for session in held.keys { held[session]?.lost = true }
        held = held.filter { !$0.value.texts.isEmpty }
        unconfirmed = [:]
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
        theme = .system
        computers = []
        current = nil
    }
}
