import Foundation
import Observation

/// One row of the conversation. A class, so a streaming append redraws only its own row.
@MainActor @Observable
final class Row: Identifiable {
    let id: String
    var item: RemoteItem
    /// For a running tool when the computer doesn't say when it began.
    let seen = Date()
    /// Its output, or what was thought, is shown. Kept here, as the row is drawn only near the screen.
    var open = false

    init(_ item: RemoteItem) {
        id = item.id
        self.item = item
    }
}

/// The watched session as the phone shows it: a snapshot, then updates applied in `seq` order.
@MainActor @Observable
final class ConversationStore {
    let session: String
    private(set) var epoch: String?
    private(set) var seq = 0
    private(set) var state: RemoteState?
    private(set) var rows: [Row] = []
    /// Older items exist (`history`).
    private(set) var more = false
    private(set) var dialogs: [RemoteDialog] = []
    /// Names what is asked right now. It changes whenever another question comes to the front, the same one comes with
    /// other words, or the phone has been out of touch: an answer meant for an earlier turn is never sent.
    private(set) var turn = ConversationStore.nextTurn()
    /// Watched over the present connection with nothing missing, so `dialogs` is what the computer really asks.
    private(set) var live = false
    /// Set when the computer says the session ended.
    private(set) var ended: String?
    /// Being opened again after it ended.
    var reopening = false
    /// How far the computer's clock is ahead of this phone's, in seconds.
    private(set) var clock: TimeInterval = 0
    /// The computer couldn't open or continue this session: its sentence. Watching again clears it.
    var problem: String?
    /// The same for older items.
    var olderProblem: String?
    /// Goes up on every change, so the view can follow the end.
    private(set) var revision = 0

    @ObservationIgnored private var index: [String: Int] = [:]

    enum Outcome: Equatable {
        case applied
        /// Already seen, or for another session: nothing to do.
        case ignored
        /// Watch again: with the epoch and last seq for a gap, with neither when the numbering started again.
        case rewatch(epoch: String?, after: Int?)
    }

    init(session: String) {
        self.session = session
    }

    var isLoaded: Bool { epoch != nil }

    /// Never the same twice, in this session or another.
    private static func nextTurn() -> Int {
        lastTurn += 1
        return lastTurn
    }
    private static var lastTurn = 0

    /// The question to answer: the oldest one waiting.
    var asked: RemoteDialog? { ended == nil ? dialogs.first : nil }

    /// The connection carries this session again, or no longer does.
    func setLive(_ on: Bool) {
        guard live != on else { return }
        live = on
        if on { turn = Self.nextTurn() }
    }

    /// The computer took the answer.
    func answered(_ id: String) {
        dropDialog(id)
    }

    /// A snapshot replaces everything, whatever came before.
    func apply(_ snap: Snapshot) {
        guard snap.session == session else { return }
        let open = snap.epoch == epoch ? Set(rows.filter(\.open).map(\.id)) : []
        epoch = snap.epoch
        seq = snap.seq
        clock = snap.now.map { $0 / 1000 - Date().timeIntervalSince1970 } ?? 0
        state = snap.state
        rows = snap.items.map(Row.init)
        for row in rows where open.contains(row.id) { row.open = true }
        more = snap.more
        dialogs = snap.dialogs
        turn = Self.nextTurn()
        ended = nil
        reopening = false
        problem = nil
        olderProblem = nil
        reindex()
        revision += 1
    }

    @discardableResult
    func apply(_ update: Update) -> Outcome {
        guard update.session == session, let epoch else { return .ignored }
        // A stale epoch: the computer numbered again, so what we have may not match. Start over.
        guard update.epoch == epoch else { return .rewatch(epoch: nil, after: nil) }
        if update.seq <= seq { return .ignored }
        if update.seq > seq + 1 { return .rewatch(epoch: epoch, after: seq) }
        seq = update.seq
        for op in update.ops { apply(op) }
        revision += 1
        return .applied
    }

    /// When the tool began, by this phone's clock.
    func began(_ tool: RemoteItem.Tool) -> Date? {
        tool.startedAt.map { Date(timeIntervalSince1970: $0 / 1000 - clock) }
    }

    func markEnded(_ message: String?) {
        ended = message ?? String(localized: "This session ended.")
        dialogs = []
        turn = Self.nextTurn()
        if var s = state {
            s.status = .exited
            state = s
        }
        revision += 1
    }

    /// Older items from `history`, oldest first, go before what we have.
    func prepend(_ items: [RemoteItem], more: Bool) {
        let fresh = items.filter { index[$0.id] == nil }
        rows.insert(contentsOf: fresh.map(Row.init), at: 0)
        self.more = more
        reindex()
    }

    private func apply(_ op: RemoteOp) {
        switch op {
        case .put(let item):
            if let i = index[item.id] {
                // The page takes a row to stay what it is: a tool, or none.
                if rows[i].item.isTool == item.isTool { rows[i].item = item } else { rows[i] = Row(item) }
            } else {
                index[item.id] = rows.count
                rows.append(Row(item))
            }
        case let .append(id, text):
            guard let i = index[id] else { return }
            let row = rows[i]
            switch row.item {
            case let .text(id, markdown): row.item = .text(id: id, markdown: markdown + text)
            case let .thinking(id, old, seconds): row.item = .thinking(id: id, text: old + text, seconds: seconds)
            case var .tool(tool):
                let joined = (tool.output ?? "") + text
                tool.output = joined.count > Remote.Limits.outputChars ? String(joined.suffix(Remote.Limits.outputChars)) : joined
                row.item = .tool(tool)
            case .user, .note: break
            }
        case .drop(let id):
            guard let i = index[id] else { return }
            rows.remove(at: i)
            reindex()
        case .state(let s):
            state = s
        case .dialog(let d):
            // A question that was there already may ask something else now.
            if let i = dialogs.firstIndex(where: { $0.id == d.id }) { dialogs[i] = d } else { dialogs.append(d) }
            if dialogs.first?.id == d.id { turn = Self.nextTurn() }
        case .dialogGone(let id):
            dropDialog(id)
        }
    }

    private func dropDialog(_ id: String) {
        guard let i = dialogs.firstIndex(where: { $0.id == id }) else { return }
        dialogs.remove(at: i)
        if i == 0 { turn = Self.nextTurn() }
    }

    private func reindex() {
        index = Dictionary(rows.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { _, last in last })
    }

    /// The items as plain values, for tests and the demo.
    var items: [RemoteItem] { rows.map(\.item) }
}
