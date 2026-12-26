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
    /// What the box held that may have been sent before.
    var doubts: [Doubt] = []
    let at = ContinuousClock.now
    let date = Date()
    var stage = Stage.sending
    /// May go out by itself once more, under the same key.
    var repeats = true
    /// The box's content went out in a later message: what is typed there now is nothing of this one.
    var leftBox = false
    /// Returned while a stop of this phone waits for its answer, which says in what order things come back.
    var isBack = false

    /// What is kept of it if iOS ends the app.
    var sent: Sent? { computer.map { Sent(key: key, computer: $0, session: session, photos: photos.count, at: date) } }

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
    /// The messages it tells of, kept on the phone's list until the card has been on screen.
    var keys: [String] = []

    var hasMessage: Bool { unsent != nil || !photos.isEmpty || unready > 0 }
}

extension AppModel {
    static let checking = String(localized: "Your computer didn’t confirm your message. Checking whether it arrived…")
    static let doubt = String(localized: "Your message may not have been sent. Check before you send it again.")
    static let sentAsItWas = String(localized: "Your message was sent as it was before you changed it. What is in the message box wasn’t sent.")
    static let lost = String(localized: "A message you sent didn’t reach Pi. It is no longer in the message box.")
    static let perhapsLost = String(localized: "A message you sent may not have reached Pi. It is no longer in the message box.")
    static let unknown = String(localized: "Your computer can’t say whether Pi got your message, so it is back in the message box. It may have been sent. Check before you send it again.")

    /// A message is on its way. Nothing else is sent until that is over.
    var sending: Bool { posted.contains { $0.stage == .sending } }

    /// Whether this session's last message is still being asked for; sending waits for that.
    var confirming: Bool {
        guard let session = conversation?.session else { return false }
        return posted.contains { $0.session == session && $0.stage == .looking }
    }

    /// Of the computer in use.
    func posted(in session: String) -> [Posted] { posted.filter { $0.session == session && $0.computer == current?.id } }

    /// Said in the session's page, now or when it is opened next, after what nobody has seen yet. That something in the
    /// box may have been sent is never covered by it. `old` is what it says better.
    func tell(_ session: String, _ sentence: String, insteadOf old: String? = nil) {
        var said = conversation?.session == session ? (sentenceSeen ? nil : composerError) : notes[session]
        if said == Self.checking || said == Self.doubt { said = nil }
        if let s = said, s.hasSuffix(" " + Self.doubt) { said = String(s.dropLast(Self.doubt.count + 1)) }
        if let old { said = said?.replacingOccurrences(of: old, with: "").trimmingCharacters(in: .whitespaces) }
        var all = sentence
        if let said, !said.isEmpty {
            all = said.contains(sentence) || (sentence == Self.doubt && said.contains(Self.unknown)) ? said : "\(said) \(sentence)"
        }
        if isDoubtful(session), !all.contains(Self.doubt), !all.contains(Self.unknown) { all += " " + Self.doubt }
        if conversation?.session == session {
            let again = sentenceSeen && composerError == all
            composerError = all
            if again { sawBox() }
        } else {
            notes[session] = all
        }
    }

    /// A message goes out, and what was said before is over. Not that one is lost, if nobody can have seen that yet.
    func clearSentence(_ session: String) {
        let said = composerError ?? ""
        let lost = sentenceSeen ? [] : [Self.lost, Self.perhapsLost, lossSentence(session)].compactMap(\.self).filter(said.contains)
        composerError = lost.isEmpty ? nil : lost.joined(separator: " ")
    }

    /// The page showed its message box or the sentence about it.
    func sawBox() {
        guard let session = conversation?.session else { return }
        sentenceSeen = true
        let onCards = Set(closed.flatMap(\.keys))
        remembered.removeAll { $0.sent.session == session && $0.last != nil && !onCards.contains($0.sent.key) }
    }

    /// The list showed its cards.
    func sawCards() {
        let keys = Set(closed.flatMap(\.keys))
        guard remembered.contains(where: { keys.contains($0.sent.key) }) else { return }
        remembered.removeAll { keys.contains($0.sent.key) }
    }

    /// What said so is gone before anyone saw it: the computer is asked once more.
    func askAgain(_ which: (Remembered) -> Bool) {
        for i in remembered.indices where remembered[i].last != nil && which(remembered[i]) { remembered[i] = Remembered(sent: remembered[i].sent) }
    }

    /// The page goes. A sentence that it never showed, because a question or the end of the session had its place, is for
    /// the next time.
    func keepUnseen() {
        guard let session = conversation?.session, let said = composerError, !sentenceSeen, said != Self.checking, said != Self.doubt else { return }
        notes[session] = said
    }

    /// What is in the box may have been sent.
    func isDoubtful(_ session: String) -> Bool { !doubts(in: session).isEmpty }

    /// Of what may have been sent, what is still in the box.
    func doubts(in session: String) -> [Doubt] {
        (doubts[session] ?? []).filter { $0.isIn(drafts[session] ?? "", boxPhotos[session] ?? []) }
    }

    func doubt(_ more: [Doubt], in session: String) {
        for d in more where doubts[session]?.contains(where: { $0.key == d.key }) != true { doubts[session, default: []].append(d) }
    }

    private func noDoubt(_ key: String, in session: String) {
        doubts[session]?.removeAll { $0.key == key }
        for i in posted.indices where posted[i].session == session { posted[i].doubts.removeAll { $0.key == key } }
    }

    /// It is known now what became of a message without an answer.
    func unsay(_ session: String) {
        let shown = conversation?.session == session
        guard let said = shown ? composerError : notes[session] else { return }
        var now: String? = said
        if isDoubtful(session) {
            // Something else in the box is still in doubt.
            if said == Self.checking { now = Self.doubt }
        } else if said == Self.checking || said == Self.doubt {
            now = nil
        } else if said.hasSuffix(" " + Self.doubt) {
            now = String(said.dropLast(Self.doubt.count + 1))
        }
        guard now != said else { return }
        if shown { composerError = now } else { notes[session] = now }
    }

    // MARK: What is kept when iOS ends the app

    /// Writes down what is on its way, and what hasn't been said or seen yet. Of paired computers only.
    func keepSent() {
        let list = (posted.compactMap(\.sent) + remembered.map(\.sent)).filter { s in computers.contains { $0.id == s.computer } }
        guard list != keptSent else { return }
        keptSent = list
        SentMessages(defaults: defaults).save(list)
    }

    /// What to say about the messages of a session that are gone from the phone.
    private func lossSentence(_ session: String) -> String? {
        let lost = remembered.filter { $0.isLost && $0.sent.session == session && $0.sent.computer == current?.id }
        let whole = lost.filter { !$0.textIsBack }, photos = lost.filter(\.textIsBack)
        var said: [String] = []
        if !whole.isEmpty {
            let sure = whole.allSatisfy { $0.last == .returned }, pictures = whole.contains { $0.sent.photos > 0 }
            if whole.count == 1 {
                said.append(sure ? String(localized: "A message you sent before the app was closed didn’t reach Pi.")
                    : String(localized: "A message you sent before the app was closed may not have reached Pi."))
                said.append(pictures ? String(localized: "It and its photos are no longer in this app.") : String(localized: "It is no longer in this app."))
            } else {
                said.append(sure ? String(localized: "Messages you sent before the app was closed didn’t reach Pi.")
                    : String(localized: "Messages you sent before the app was closed may not have reached Pi."))
                said.append(pictures ? String(localized: "They and their photos are no longer in this app.") : String(localized: "They are no longer in this app."))
            }
        }
        if !photos.isEmpty {
            said.append(photos.count == 1 ? String(localized: "The photos of a message you sent before the app was closed are no longer in this app.")
                : String(localized: "The photos of messages you sent before the app was closed are no longer in this app."))
        }
        return said.isEmpty ? nil : said.joined(separator: " ")
    }

    /// Changes what is remembered of a session, and says what is lost by that: in its page, or on the list if it is gone.
    private func lose(in session: String, _ change: (inout [Remembered]) -> Void) {
        let before = lossSentence(session)
        change(&remembered)
        guard let now = lossSentence(session), now != before else { return }
        if conversation?.session != session, let sessions, !sessions.contains(where: { $0.id == session }) {
            listLost(session)
        } else {
            tell(session, now, insteadOf: before)
        }
    }

    /// It isn't in the box any more, and Pi doesn't have it, or may not. What is in the box now is nothing of it.
    private func sayLost(_ p: Posted, _ fate: Fate) {
        let sentence = fate == .returned ? Self.lost : Self.perhapsLost
        if conversation?.session != p.session, let sessions, !sessions.contains(where: { $0.id == p.session }) {
            notes[p.session] = [notes[p.session], sentence].compactMap(\.self).joined(separator: " ")
            listLost(p.session)
        } else {
            tell(p.session, sentence)
        }
    }

    /// The session goes with the page, or is gone: nothing can say any more what became of these.
    func loseReplaced(_ session: String) {
        for p in posted(in: session) where p.stage != .unsure && isReplaced(p) {
            posted.removeAll { $0.key == p.key }
            toBeRead(p, .unknown)
            notes[session] = [notes[session], Self.perhapsLost].compactMap(\.self).joined(separator: " ")
        }
    }

    /// The session is gone, so the list says it.
    func listLost(_ session: String) {
        for sentence in [Self.lost, Self.perhapsLost] where notes[session]?.contains(sentence) == true {
            notes[session] = notes[session]?.replacingOccurrences(of: sentence, with: "").trimmingCharacters(in: .whitespaces)
            var card = ClosedSession(session: "sent-\(UUID().uuidString)", said: sentence)
            let onCards = Set(closed.flatMap(\.keys))
            card.keys = remembered.filter { $0.sent.session == session && $0.last != nil && $0.isSaid && !onCards.contains($0.sent.key) }.map(\.sent.key)
            addCard(card)
        }
        guard let said = lossSentence(session) else { return }
        var card = ClosedSession(session: "sent-\(UUID().uuidString)", said: said)
        for i in remembered.indices where remembered[i].sent.session == session && remembered[i].isLost {
            remembered[i].isSaid = true
            card.keys.append(remembered[i].sent.key)
        }
        addCard(card)
    }

    // MARK: What the computer says

    func hear(_ news: [String: Fate]) {
        var back: [String: [(message: Posted, fate: Fate)]] = [:]
        hearOfEarlier(news)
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
                toBeRead(p, fate)
                posted.remove(at: i)
                if p.stage == .there {
                    back[p.session, default: []].append((p, fate))
                } else {
                    noDoubt(p.key, in: p.session)
                    doubt(p.doubts, in: p.session)
                    unsay(p.session)
                    if isReplaced(p) { sayLost(p, fate) } // or the box has it still
                }
            case .unknown:
                // One that the box still holds is for `look` to decide.
                guard p.stage == .there else { continue }
                toBeRead(p, fate)
                posted.remove(at: i)
                back[p.session, default: []].append((p, fate))
            }
        }
        for (session, list) in back { putBack(list, to: session) }
    }

    /// News of messages from before the app was closed.
    private func hearOfEarlier(_ news: [String: Fate]) {
        var lost: Set<String> = []
        for (key, fate) in news {
            guard let i = remembered.firstIndex(where: { $0.sent.key == key && $0.last == nil }) else { continue }
            switch fate {
            case .waiting: break
            case .taken: remembered.remove(at: i)
            case .returned where stopping.contains(remembered[i].sent.session): remembered[i].isBack = true
            case .returned, .unknown: lost.insert(remembered[i].sent.session)
            }
        }
        for session in lost {
            lose(in: session) { all in
                for i in all.indices where all[i].sent.session == session && all[i].last == nil && !(all[i].isBack && stopping.contains(session)) {
                    if let fate = news[all[i].sent.key], fate == .returned || fate == .unknown { all[i].last = fate }
                }
            }
        }
    }

    /// It is in its box, again or still, and nobody may see that before iOS ends the app.
    func toBeRead(_ p: Posted, _ fate: Fate) {
        if let sent = p.sent { remembered.append(Remembered(sent: sent, last: fate, isSaid: true)) }
    }

    /// It leaves the box. What a stop put before it meanwhile stays, and so do words added to it.
    private func arrived(_ i: Int) {
        let p = posted[i]
        guard p.stage != .there else { return }
        posted[i].stage = .there
        noDoubt(p.key, in: p.session)
        for old in p.doubts {
            noDoubt(old.key, in: p.session)
            if let j = posted.firstIndex(where: { $0.key == old.key }) { posted[j].leftBox = true }
        }
        boxPhotos[p.session]?.removeAll { b in p.photos.contains { $0.id == b.id } }
        var changed = false
        if !p.leftBox, let now = drafts[p.session], !now.isEmpty, !p.text.isEmpty || now == p.draft {
            let words = now.trimmingCharacters(in: .whitespacesAndNewlines)
            if words == p.text {
                drafts[p.session] = ""
            } else if let rest = Self.box(now, without: p.draft) ?? Self.box(now, without: p.text) {
                drafts[p.session] = rest
            } else {
                changed = !words.isEmpty
            }
        }
        unsay(p.session)
        if changed { tell(p.session, Self.sentAsItWas) }
        // A tap from before this could be read doesn't send what is left.
        if !(drafts[p.session] ?? "").isEmpty || !(boxPhotos[p.session] ?? []).isEmpty {
            returning.insert(p.session)
            release(p.session)
        }
    }

    /// The box without a message that was sent from it. Nil if it isn't there by itself: no words are taken out then.
    static func box(_ now: String, without sent: String) -> String? {
        if now == sent { return "" }
        if sent.isEmpty { return nil }
        // What a stop gives back goes before it.
        let end = "\n\n" + sent
        if now.hasSuffix(end) { return String(now.dropLast(end.count)) }
        guard now.hasPrefix(sent), now.dropFirst(sent.count).first?.isNewline == true else { return nil }
        var rest = now.dropFirst(sent.count)
        while let line = rest.firstIndex(where: \.isNewline), rest[..<line].allSatisfy(\.isWhitespace) { rest = rest[rest.index(after: line)...] }
        return rest.allSatisfy(\.isWhitespace) ? "" : String(rest)
    }

    /// Messages that Pi won't get, or may not have got, without an answer to a stop of this phone. With a stop elsewhere
    /// the text is there as well, but nothing says so, and one text too many is better than none.
    private func putBack(_ list: [(message: Posted, fate: Fate)], to session: String) {
        let messages = list.map(\.message).sorted(by: Posted.order)
        returning.insert(session)
        giveBack(messages.map { ($0.text, $0.photos) }, to: session)
        release(session)
        if list.contains(where: { $0.fate == .unknown }) {
            doubt(list.filter { $0.fate == .unknown }.map { Doubt($0.message) }, in: session)
            tell(session, Self.unknown)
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
            toBeRead(p, .returned)
            if p.stage == .there || isReplaced(p) { messages.append((p.text, p.photos)) } // or the box has it still
        }
        giveBack(messages, to: session)
        lostStops.remove(session)
        // Of those from before the app was closed only the text is there to give back.
        let earlier = Set(keys.compactMap { $0 })
        lose(in: session) { all in
            for i in all.indices where earlier.contains(all[i].sent.key) && all[i].last == nil {
                all[i].last = .returned
                all[i].textIsBack = true
                all[i].isSaid = all[i].sent.photos == 0
            }
        }
    }

    /// The stop is over: what came back without being in its answer.
    func stopEnded(_ session: String) {
        let keys = posted.filter { $0.session == session && $0.isBack }.map(\.key)
            + remembered.filter { $0.sent.session == session && $0.isBack && $0.last == nil }.map(\.sent.key)
        hear(Dictionary(uniqueKeysWithValues: keys.map { ($0, .returned) }))
    }

    /// The stop has no answer: what it took back is asked for when the computer is there again.
    func stopLost(_ session: String) async {
        if isConnected { await look(in: session) }
    }

    // MARK: Asking

    /// Asks the computer what became of everything sent, or of what was sent in one session. A message it never had goes
    /// out once more if the page still shows it just as it was; the same key keeps it from being sent twice.
    func look(in session: String? = nil) async {
        guard let conn = connection else { return }
        let asked = posted.filter { $0.computer == current?.id && $0.stage != .sending && (session == nil || $0.session == session) }
        let keys = asked.map(\.key) + remembered.filter {
            $0.last == nil && $0.sent.computer == current?.id && (session == nil || $0.sent.session == session)
        }.map(\.sent.key)
        guard !keys.isEmpty else { return }
        for start in stride(from: 0, to: keys.count, by: Remote.Limits.keys) {
            do {
                let fates = try await conn.request(Requests.Fates(keys: Array(keys[start..<min(start + Remote.Limits.keys, keys.count)]))).fates
                guard connection === conn else { return }
                // Something may have become of it since it was asked.
                hear(fates.filter { key, fate in fate != .unknown || asked.first { $0.key == key }?.stage == stage(of: key) })
            } catch RemoteError.disconnected {
                return
            } catch {
                guard connection === conn else { return }
            }
        }
        posted.removeAll { $0.stage == .unsure && !stillIn($0) }
        for p in asked where p.stage == .looking && stage(of: p.key) == .looking {
            guard let i = posted.firstIndex(where: { $0.key == p.key }) else { continue }
            if canRepeat(posted[i]) {
                posted[i].stage = .sending
                posted[i].repeats = false
                let again = posted[i]
                Task { await post(again, over: conn) }
            } else if !stillIn(p) {
                // Nothing there to be sent twice.
                posted.remove(at: i)
                doubt(p.doubts, in: p.session)
                unsay(p.session)
                if isReplaced(p) {
                    toBeRead(p, .unknown)
                    sayLost(p, .unknown)
                }
            } else {
                posted[i].stage = .unsure
                doubt(p.doubts + [Doubt(p)], in: p.session)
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
        !p.leftBox && Doubt(p).isIn(drafts[p.session] ?? "", boxPhotos[p.session] ?? [])
    }

    /// The person put something else in its place, or nothing, before anyone could say what became of it.
    func isReplaced(_ p: Posted) -> Bool { p.stage != .there && !p.leftBox && !stillIn(p) }

    /// The box is just as it was sent.
    func holds(_ p: Posted) -> Bool {
        drafts[p.session] ?? "" == p.draft && (boxPhotos[p.session] ?? []).map(\.id) == p.photos.map(\.id)
    }

    // MARK: Sessions that go

    /// Messages in sessions that are gone since: the last word on them can come after the list.
    func lookElsewhere() {
        guard let sessions else { return }
        let gone = Set(sentSessions.filter { id in id != conversation?.session && !sessions.contains { $0.id == id } })
        guard !gone.isEmpty, !lookingElsewhere else { return }
        lookingElsewhere = true
        let conn = connection
        Task {
            for session in gone { await look(in: session) }
            lookingElsewhere = false
            if connection === conn { closeGone(gone) }
        }
    }

    /// Where something was sent whose last word hasn't been said here.
    var sentSessions: [String] {
        posted.filter { $0.computer == current?.id }.map(\.session)
            + remembered.filter { !$0.isSaid && $0.sent.computer == current?.id }.map(\.sent.session)
    }

    /// What this phone still holds for sessions that the computer no longer has is said on the list.
    func closeGone(_ ids: some Sequence<String>, titles: [String: String] = [:]) {
        guard let sessions else { return }
        for id in ids where id != conversation?.session && !sessions.contains(where: { $0.id == id }) {
            loseReplaced(id)
            listLost(id)
            let waits = posted(in: id)
            guard !waits.isEmpty || !(drafts[id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !(boxPhotos[id] ?? []).isEmpty else { continue }
            addClosed(id, title: titles[id] ?? waits.first?.title)
        }
    }

    /// Nothing sent in this session matters any more.
    func forgetPosted(_ session: String) {
        posted.removeAll { $0.session == session }
        doubts[session] = nil
        notes[session] = nil
        lostStops.remove(session)
    }
}
