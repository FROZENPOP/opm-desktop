import SwiftUI

/// What the list says for a moment: something was archived, or why something wasn't done.
struct ListNote: Equatable, Identifiable {
    let id = UUID()
    var text: String
    /// Archived just now: Undo brings it back.
    var undo: String?
}

/// Where a computer puts what is deleted, in its own words.
enum Trash {
    static func name(_ platform: String?) -> String {
        switch platform {
        case "mac": String(localized: "Trash")
        case "windows": String(localized: "Recycle Bin")
        default: String(localized: "trash")
        }
    }

    static func question(_ title: String) -> String { String(localized: "Delete “\(Paths.name(title))”?") }
    static func explanation(_ platform: String?, on name: String) -> String {
        String(localized: "It moves to the \(Trash.name(platform)) on \(name).")
    }
}

/// What can be done with a session right now, from its row, its menu or its title. The computer has the last word.
struct SessionActions: Equatable {
    enum Action: Equatable { case stop, rename, archive, unarchive, delete }

    /// The swipe buttons, the outermost first.
    var swipe: [Action] = []
    var menu: [Action] = []
    /// Only what can be undone at once.
    var fullSwipe = false

    init(_ session: RemoteSession, features: Set<String>, connected: Bool) {
        guard connected else { return }
        let manage = features.contains(RemoteComputer.Feature.manage)
        if session.isOccupied {
            swipe = [.stop]
            menu = manage ? [.stop, .rename] : [.stop]
        } else if manage {
            let put: Action = session.isArchived ? .unarchive : .archive
            swipe = [put, .delete]
            menu = [.rename, put, .delete]
            fullSwipe = true
        }
    }
}

extension AppModel {
    // MARK: What the list shows

    /// The computer's list, with what is on its way into or out of the archive already there.
    var shownSessions: [RemoteSession]? {
        guard !moving.isEmpty else { return sessions }
        return sessions?.map { s in
            guard let archived = moving[s.id] else { return s }
            var s = s
            s.archived = archived
            return s
        }
    }

    func actions(for session: RemoteSession) -> SessionActions {
        SessionActions(session, features: features, connected: isConnected && !deleting.contains(session.id))
    }

    /// The session last left, while it is still in the list to go back to.
    var backTo: RemoteSession? {
        guard let lastLeft, !deleting.contains(lastLeft) else { return nil }
        return shownSessions?.first { $0.id == lastLeft && !$0.isArchived }
    }

    // MARK: Doing it

    /// Puts it away at once; the computer's answer follows.
    func archive(_ session: RemoteSession) {
        guard isConnected, archiving[session.id] == nil else { return }
        moving[session.id] = true
        say(String(localized: "Archived “\(session.title)”"), undo: session.id)
        let task = Task { [era] in
            await move(session, archived: true)
            if self.era == era { archiving[session.id] = nil }
        }
        archiving[session.id] = task
    }

    func undoArchive(_ session: String) {
        guard let s = sessions?.first(where: { $0.id == session }) else { return dismissListNote() }
        dismissListNote()
        guard isConnected else { return say(Self.notConnected) }
        moving[session] = false
        Task { [era] in
            // One after the other: the computer may still be closing it.
            await archiving[session]?.value
            guard self.era == era else { return }
            unarchive(s)
        }
    }

    func unarchive(_ session: RemoteSession) {
        dismissListNote()
        guard isConnected else { return say(Self.notConnected) }
        moving[session.id] = false
        Task { await move(session, archived: false) }
    }

    private func move(_ session: RemoteSession, archived: Bool) async {
        let problem = await ask(session, archived ? .archive : .unarchive) { conn in
            if archived {
                _ = try await conn.request(Requests.Archive(session: session.id), timeout: self.settings.startTimeout)
            } else {
                _ = try await conn.request(Requests.Unarchive(session: session.id), timeout: self.settings.startTimeout)
            }
        }
        guard let problem else { return }
        if moving[session.id] == archived { moving[session.id] = nil }
        if !problem.isEmpty { say(problem) }
    }

    /// The row stays, dimmed, until the computer says it is done.
    func delete(_ session: RemoteSession) async {
        guard isConnected else { return say(Self.notConnected) }
        guard deleting.insert(session.id).inserted else { return }
        dismissListNote()
        let draft = drafts[session.id]
        let photos = boxPhotos[session.id]
        let problem = await ask(session, .delete) { conn in
            _ = try await conn.request(Requests.Delete(session: session.id), timeout: self.settings.startTimeout)
            // Gone because this phone asked: nothing typed in it is missed.
            if self.drafts[session.id] == draft { self.drafts[session.id] = nil }
            if self.boxPhotos[session.id] == photos { self.boxPhotos[session.id] = nil }
            self.forgetPosted(session.id)
            self.remembered.removeAll { $0.sent.session == session.id }
        }
        guard let problem else { return }
        deleting.remove(session.id)
        if !problem.isEmpty { say(problem) }
    }

    /// As much of a name as the computer takes: 200, counted as JavaScript does.
    static func cut(_ name: String) -> String {
        var name = name
        while name.utf16.count > 200 { name.removeLast() }
        return name
    }

    func rename(_ session: RemoteSession, to name: String) async {
        // Return can come before the field has cut what was typed or pasted.
        let name = Self.cut(name.trimmingCharacters(in: .whitespacesAndNewlines)).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name != session.title else { return }
        dismissListNote()
        guard isConnected else { return say(Self.notConnected) }
        if let problem = await ask(session, .rename, { _ = try await $0.request(Requests.Rename(session: session.id, name: name)) }), !problem.isEmpty { say(problem) }
    }

    func stop(_ session: RemoteSession) async {
        // The open one says what went wrong in its own box.
        if conversation?.session == session.id { return await stop() }
        dismissListNote()
        let problem = await ask(session, .stop) { conn in
            try await self.halt(session.id, title: session.title, on: conn)
        }
        if let problem, !problem.isEmpty { say(problem) }
    }

    /// Asks once and then looks at the computer's own list, which decides. Never asks again by itself. Nil when another
    /// computer is in use by now, empty when it was done, otherwise what to say.
    private func ask(_ session: RemoteSession, _ action: SessionActions.Action, _ request: (RemoteConnection) async throws -> Void) async -> String? {
        guard let conn = connection, isConnected else { return Self.notConnected }
        let sentIn = era
        var problem = ""
        do {
            try await request(conn)
        } catch {
            problem = Self.refusal(error, action, session.title, platform: current?.platform)
        }
        guard era == sentIn else { return nil }
        // With the link down, the list comes with the next connection.
        if connection === conn { await loadSessions() }
        return era == sentIn ? problem : nil
    }

    static let notConnected = String(localized: "Not connected. Nothing was changed.")

    static func refusal(_ error: Error, _ action: SessionActions.Action, _ title: String, platform: String?) -> String {
        guard case RemoteError.server(let code, let sentence) = error else {
            let unsure = String(localized: "Not sure that worked. The list will show it when you’re connected again.")
            // Only the answer holds what a stop took out of the queue.
            return action == .stop ? unsure + " " + String(localized: "Messages that were waiting may be lost.") : unsure
        }
        switch code {
        case .busy: return String(localized: "“\(title)” is working again. Stop it first.")
        case .notFound: return String(localized: "“\(title)” is no longer on the computer.")
        case .failed where action == .delete && sentence.contains(Trash.name(platform)):
            return String(localized: "Couldn’t move it to the \(Trash.name(platform)). Nothing was deleted.")
        default: return sentence
        }
    }

    // MARK: Saying it

    /// Long enough to read and to reach Undo; longer with VoiceOver, which reads it out first.
    func say(_ text: String, undo: String? = nil) {
        listNoteTask?.cancel()
        let note = ListNote(text: text, undo: undo)
        listNote = note
        AccessibilityNotification.Announcement(undo == nil ? text : String(localized: "\(text). Undo is above New session.")).post()
        let seconds: Double = UIAccessibility.isVoiceOverRunning ? 15 : 6
        listNoteTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled, self?.listNote == note { self?.listNote = nil }
        }
    }

    func dismissListNote() {
        listNoteTask?.cancel()
        listNote = nil
    }

    // MARK: Subagents

    func subagent(_ index: Int, of item: String, in session: String) async throws -> RemoteSubagentDetail {
        guard let conn = connection, isConnected else { throw RemoteError.disconnected }
        return try await conn.request(Requests.Subagent(session: session, item: item, index: index))
    }

    // MARK: The way back in

    /// The tab at the right edge shows itself the first three times there is something to go back to.
    func shouldPeek() -> Bool {
        let seen = defaults.integer(forKey: Self.peeksKey)
        guard seen < 3, backTo != nil else { return false }
        defaults.set(seen + 1, forKey: Self.peeksKey)
        return true
    }
    private static let peeksKey = "backPeeks"
}
