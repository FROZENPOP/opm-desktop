import Accessibility
import Foundation

/// What became of a message that this phone sent. The computer says so; the phone never works it out. All but `waiting` are
/// last words.
enum Fate: String, Sendable {
    /// On its way to Pi, in its queue, or just out of it.
    case waiting
    /// In the conversation.
    case taken
    /// Not in the conversation, and never will be: taken out of the queue, or Pi ended first.
    case returned
    /// The computer never had it, or can't tell any more.
    case unknown
}

/// A message that this phone sent, kept with its photos until the computer says that Pi took it.
struct Posted: Equatable, Sendable {
    enum Stage: Equatable, Sendable {
        /// On its way. The box still holds it, as in the next two.
        case sending
        /// No answer came: the computer is asked.
        case looking
        /// Nobody can say; the person has been told, and may have sent it again. It still leaves the box if it turns up.
        case unsure
        /// The computer has it, and the box doesn't any more.
        case there
    }

    /// One for each message. The computer sends nothing twice under the same one.
    let key: String
    let computer: String?
    let session: String
    let title: String?
    /// Of the page that was shown.
    let epoch: String?
    /// The box's text as it was sent, before trimming.
    let draft: String
    let text: String
    /// The box's photos that went with it.
    let photos: [Photo]
    let mode: Requests.Send.Mode
    /// For a computer that keeps no account: the messages with photos that were there before.
    var before: Set<String> = []
    let at = ContinuousClock.now
    var stage = Stage.sending
    /// May go out by itself once more, under the same key.
    var repeats = true
    /// Returned while a stop of this phone waits for its answer, which says in what order things come back.
    var isBack = false

    /// Pi's order: those that steer first, each kind as it was sent.
    static func order(_ a: Posted, _ b: Posted) -> Bool {
        (a.mode == .steer) == (b.mode == .steer) ? a.at < b.at : a.mode == .steer
    }
}

/// A session that is no longer there, said on the session list, with what was typed in it and not sent.
struct ClosedSession: Equatable, Identifiable {
    let id = UUID()
    /// The id it had; the computer gives it a new one if it still has the session.
    let session: String
    var title: String?
    /// What to say instead of that it was closed.
    var said: String?
    var unsent: String?
    var photos: [Photo] = []
    /// Photos that weren't ready yet, so they aren't here.
    var unready = 0
    /// The message went out and no answer came, so it may have arrived after all.
    var maybeSent = false

    var hasMessage: Bool { unsent != nil || !photos.isEmpty || unready > 0 }
}

extension AppModel {
    static let checking = String(localized: "Your computer didn’t confirm your message. Checking whether it arrived…")
    static let doubt = String(localized: "Your message may not have been sent. Check before you send it again.")

    /// The computer keeps an account of what this phone sends.
    var keepsAccount: Bool { features.contains(RemoteComputer.Feature.messageKeys) }

    /// A message is on its way. Nothing else is sent until that is over.
    var sending: Bool { posted.contains { $0.stage == .sending } }

    /// Whether this session's last message is still being asked for; sending waits for that.
    var confirming: Bool {
        guard let session = conversation?.session else { return false }
        return posted.contains { $0.session == session && $0.stage == .looking }
    }

    /// Of the computer in use.
    func posted(in session: String) -> [Posted] { posted.filter { $0.session == session && $0.computer == current?.id } }

    /// Said in the session's page, now or when it is opened next.
    func tell(_ session: String, _ sentence: String) {
        if conversation?.session == session { composerError = sentence } else { notes[session] = sentence }
    }

    /// What is in the box may have been sent.
    func isDoubtful(_ session: String) -> Bool {
        doubts.contains(session) && !((drafts[session] ?? "").isEmpty && (boxPhotos[session] ?? []).isEmpty)
    }

    /// It is known now what became of a message without an answer.
    func unsay(_ session: String) {
        if conversation?.session == session, composerError == Self.checking || composerError == Self.doubt { composerError = nil }
    }

    // MARK: What the computer says

    func hear(_ news: [String: Fate]) {
        var back: [String: [(message: Posted, fate: Fate)]] = [:]
        for (key, fate) in news {
            guard let i = posted.firstIndex(where: { $0.key == key }) else { continue }
            let p = posted[i]
            switch fate {
            case .waiting:
                arrived(i)
            case .taken:
                arrived(i)
                posted.remove(at: i)
            case .returned where p.stage == .there && stopping.contains(p.session):
                posted[i].isBack = true
            case .returned:
                posted.remove(at: i)
                if p.stage == .there {
                    back[p.session, default: []].append((p, fate))
                } else {
                    unsay(p.session) // the box has it still
                }
            case .unknown:
                // One that the box still holds is for `look` to decide.
                guard p.stage == .there else { continue }
                posted.remove(at: i)
                back[p.session, default: []].append((p, fate))
            }
        }
        for (session, list) in back { putBack(list, to: session) }
    }

    /// It leaves the box, and what a stop put before it meanwhile stays.
    private func arrived(_ i: Int) {
        let p = posted[i]
        guard p.stage != .there else { return }
        posted[i].stage = .there
        unsay(p.session)
        doubts.remove(p.session)
        boxPhotos[p.session]?.removeAll { b in p.photos.contains { $0.id == b.id } }
        guard let now = drafts[p.session] else { return }
        if now == p.draft { drafts[p.session] = "" } else if now.hasSuffix("\n\n" + p.draft) { drafts[p.session] = String(now.dropLast(p.draft.count + 2)) }
    }

    /// Messages that Pi won't get, or may not have got, without an answer to a stop of this phone. With a stop elsewhere
    /// the text is there as well, but nothing says so, and one text too many is better than none.
    private func putBack(_ list: [(message: Posted, fate: Fate)], to session: String) {
        let messages = list.map(\.message).sorted(by: Posted.order)
        returning.insert(session)
        giveBack(messages.map { ($0.text, $0.photos) }, to: session)
        release(session)
        if list.contains(where: { $0.fate == .unknown }) {
            doubts.insert(session)
            tell(session, String(localized: "Your computer can’t say whether Pi got your message, so it is back in the message box. It may have been sent. Check before you send it again."))
        } else if lostStops.contains(session) {
            tell(session, String(localized: "Your computer didn’t confirm the stop. What you sent and was still waiting is back in the message box."))
        } else {
            tell(session, String(localized: "Pi didn’t get your message: it was stopped elsewhere, or Pi ended. It is back in the message box; its text may be where it was stopped, too."))
        }
    }

    /// What this phone's stop took out of the queue, as its answer says it. `keys` names this phone's messages.
    func handBack(_ texts: [String], _ keys: [String?], to session: String) {
        var messages: [(text: String, photos: [Photo])] = []
        for (i, text) in texts.enumerated() {
            let key = i < keys.count ? keys[i] : nil
            guard let key, mine.contains(key) else { messages.append((text, [])); continue }
            // One that isn't there any more is back already.
            guard let at = posted.firstIndex(where: { $0.key == key }) else { continue }
            let p = posted.remove(at: at)
            if p.stage == .there { messages.append((p.text, p.photos)) }
        }
        giveBack(messages, to: session)
        lostStops.remove(session)
        if !keepsAccount { stoppedWithoutAccount(session, gaveBack: !texts.isEmpty) }
    }

    /// The stop is over: what came back without being in its answer.
    func stopEnded(_ session: String) {
        hear(Dictionary(uniqueKeysWithValues: posted.filter { $0.session == session && $0.isBack }.map { ($0.key, .returned) }))
    }

    /// The stop has no answer: what it took back is asked for when the computer is there again.
    func stopLost(_ session: String) async {
        if !keepsAccount {
            hear(unknown(posted.filter { $0.session == session && $0.stage == .there }))
        } else if isConnected {
            await look(in: session)
        }
    }

    private func unknown(_ messages: [Posted]) -> [String: Fate] {
        Dictionary(messages.map { ($0.key, .unknown) }, uniquingKeysWith: { a, _ in a })
    }

    // MARK: Asking

    /// Asks the computer what became of everything sent, or of what was sent in one session. A message it never had goes
    /// out once more if the page still shows it just as it was; the same key keeps it from being sent twice.
    func look(in session: String? = nil) async {
        guard let conn = connection else { return }
        let asked = posted.filter { $0.computer == current?.id && $0.stage != .sending && (session == nil || $0.session == session) }
        guard !asked.isEmpty else { return }
        if keepsAccount {
            for start in stride(from: 0, to: asked.count, by: Remote.Limits.keys) {
                let part = asked[start..<min(start + Remote.Limits.keys, asked.count)]
                do {
                    let fates = try await conn.request(Requests.Fates(keys: part.map(\.key))).fates
                    guard connection === conn else { return }
                    // Something may have become of it since it was asked.
                    hear(fates.filter { key, fate in fate != .unknown || part.contains { $0.key == key && $0.stage == stage(of: key) } })
                } catch RemoteError.disconnected {
                    return
                } catch {
                    guard connection === conn else { return }
                }
            }
        }
        posted.removeAll { $0.stage == .unsure && !stillIn($0) }
        for p in asked where p.stage == .looking && stage(of: p.key) == .looking {
            guard let i = posted.firstIndex(where: { $0.key == p.key }) else { continue }
            if keepsAccount, canRepeat(posted[i]) {
                posted[i].stage = .sending
                posted[i].repeats = false
                let again = posted[i]
                Task { await post(again, over: conn) }
            } else {
                posted[i].stage = .unsure
                doubts.insert(p.session)
                tell(p.session, Self.doubt)
                // A tap that was on its way before this could be read doesn't send it.
                returning.insert(p.session)
                release(p.session)
            }
        }
    }

    private func stage(of key: String) -> Posted.Stage? { posted.first { $0.key == key }?.stage }

    /// Soon enough to be what the person wants, and on screen.
    private func canRepeat(_ p: Posted) -> Bool {
        p.repeats && !sending && conversation?.session == p.session && conversation?.epoch == p.epoch && !returning.contains(p.session)
            && dictation?.box != p.session && holds(p) && ContinuousClock.now - p.at < settings.repeatWithin
    }

    /// Some of it is in the box.
    private func stillIn(_ p: Posted) -> Bool {
        p.photos.isEmpty ? (drafts[p.session] ?? "").hasSuffix(p.draft) : (boxPhotos[p.session] ?? []).contains { b in p.photos.contains { $0.id == b.id } }
    }

    /// The box is just as it was sent.
    func holds(_ p: Posted) -> Bool {
        drafts[p.session] ?? "" == p.draft && (boxPhotos[p.session] ?? []).map(\.id) == p.photos.map(\.id)
    }

    // MARK: Sessions that go

    /// Messages in sessions that are gone since: the last word on them can come after the list.
    func lookElsewhere() {
        guard let sessions else { return }
        let gone = Set(posted.filter { p in
            p.computer == current?.id && p.session != conversation?.session && !sessions.contains { $0.id == p.session }
        }.map(\.session))
        guard !gone.isEmpty, !lookingElsewhere else { return }
        lookingElsewhere = true
        let conn = connection
        Task {
            for session in gone { await look(in: session) }
            lookingElsewhere = false
            if connection === conn { closeGone(gone) }
        }
    }

    /// What this phone still holds for sessions that the computer no longer has is said on the list.
    func closeGone(_ ids: some Sequence<String>, titles: [String: String] = [:]) {
        guard let sessions else { return }
        for id in ids where id != conversation?.session && !sessions.contains(where: { $0.id == id }) {
            let waits = posted(in: id)
            guard !waits.isEmpty || !(drafts[id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !(boxPhotos[id] ?? []).isEmpty else { continue }
            addClosed(id, title: titles[id] ?? waits.first?.title)
        }
    }

    /// Nothing sent in this session matters any more.
    func forgetPosted(_ session: String) {
        posted.removeAll { $0.session == session }
        doubts.remove(session)
        notes[session] = nil
        lostStops.remove(session)
    }

    // MARK: A computer without the account

    /// An older computer tells only the texts of what waits. Once the conversation has as many new messages with photos as
    /// this phone sent, all of them were taken. If the run ends without that, they come back, with a word. Texts come back
    /// with a stop.
    func followWithoutAccount(_ store: ConversationStore, late: Bool = false) {
        guard !keepsAccount, store.isLoaded else { return }
        // One that may have arrived would be taken for another.
        let sent = posted.filter { $0.session == store.session && !$0.photos.isEmpty }
        if let first = sent.first, sent.allSatisfy({ $0.stage == .there && $0.epoch == store.epoch }) {
            let new = store.items.filter { if case let .user(id, _, images) = $0 { !images.isEmpty && !first.before.contains(id) } else { false } }.map(\.id)
            if new.count >= sent.count {
                posted.removeAll { p in sent.contains { $0.key == p.key } }
                for i in posted.indices { posted[i].before.formUnion(new) }
            }
        }
        guard store.state?.queue == .empty, !sending, !stopping.contains(store.session) else { return }
        posted.removeAll { $0.session == store.session && $0.stage == .there && $0.photos.isEmpty }
        let lost = posted.filter { $0.session == store.session && $0.stage == .there }
        guard !lost.isEmpty, store.state?.status.isBusy != true else { return }
        if late { return hear(unknown(lost)) }
        // It leaves the queue a moment before it shows.
        Task {
            try? await Task.sleep(for: settings.confirmGrace)
            if conversation === store { followWithoutAccount(store, late: true) }
        }
    }

    func followWithoutAccount(_ session: String) {
        if let store = conversation, store.session == session { followWithoutAccount(store) }
    }

    private func stoppedWithoutAccount(_ session: String, gaveBack: Bool) {
        // Nothing waited: the conversation shows whether they were taken.
        guard gaveBack else { return }
        let photos = posted(in: session).filter { $0.stage == .there }.sorted(by: Posted.order).flatMap(\.photos)
        posted.removeAll { $0.session == session && $0.stage == .there }
        guard !photos.isEmpty else { return }
        giveBack([("", photos)], to: session)
        doubts.insert(session)
        tell(session, String(localized: "The photos of your last messages are back in the message box, but they may have been sent. Check before you send it again."))
    }
}
