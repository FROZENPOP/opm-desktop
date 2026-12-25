import SwiftUI

/// How a question of the open session stands on this phone.
struct AskState: Equatable {
    enum Phase: Equatable {
        case open
        case sending
        /// The answer went out and no reply came: it may have arrived. Never sent again by itself.
        case unconfirmed
    }

    var phase: Phase = .open
    /// What the computer said to the last answer, as it is.
    var problem: String?
    /// Typed for an `input` or `editor` question; nil until something is.
    var draft: String?
}

/// "Answered on your computer", for a moment.
struct AnswerNote: Equatable, Identifiable {
    let id = UUID()
    let session: String
    let text: String
}

extension AppModel {
    /// Sends one answer to the question on screen. `turn` is the turn that was on screen when the finger went down: if
    /// anything has changed since, this does nothing.
    func answer(_ answer: RemoteAnswer, turn: Int) async {
        guard let store = conversation, store.turn == turn, store.live, let dialog = store.asked,
              let conn = connection, isConnected, asks[dialog.id]?.phase != .sending else { return }
        let sentIn = era
        answerNote = nil
        asks[dialog.id, default: AskState()].phase = .sending
        asks[dialog.id]?.problem = nil
        do {
            _ = try await conn.request(Requests.Answer(session: store.session, dialog: dialog.id, answer: answer))
            guard era == sentIn else { return }
            asks[dialog.id] = nil
            store.answered(dialog.id)
        } catch {
            guard era == sentIn else { return }
            await refused(error, dialog.id, store)
        }
    }

    private func refused(_ error: Error, _ dialog: String, _ store: ConversationStore) async {
        guard case RemoteError.server(let code, let message) = error else {
            // No answer to the answer. If the question is still asked once caught up, it is the person's to answer again.
            if store.dialogs.contains(where: { $0.id == dialog }) {
                asks[dialog, default: AskState()].phase = .unconfirmed
            } else {
                asks[dialog] = nil
            }
            return
        }
        if code == .alreadyAnswered {
            asks[dialog] = nil
            store.answered(dialog)
            say(String(localized: "Answered on your computer"), store)
            return
        }
        asks[dialog, default: AskState()].phase = .open
        asks[dialog]?.problem = message
        // `not-found`: the session is gone, or only the question. A fresh conversation says which.
        guard code == .notFound, await !closedIfGone(store, error), conversation === store else { return }
        store.setLive(false)
        await watch(store, epoch: nil, after: nil)
    }

    /// Questions that went away: unless they were answered here, say so.
    func settled(_ store: ConversationStore, before: [RemoteDialog]) {
        let there = Set(store.dialogs.map(\.id))
        for gone in before where !there.contains(gone.id) {
            let phase = asks[gone.id]?.phase ?? .open
            // The reply is still to come, and says whose answer it was.
            if phase == .sending { continue }
            asks[gone.id] = nil
            if phase == .unconfirmed {
                say(String(localized: "Answered"), store)
            } else if store.state?.status.isBusy ?? false {
                say(String(localized: "Answered on your computer"), store)
            } else {
                // A run that ends takes its questions with it.
                say(String(localized: "No longer asked"), store)
            }
        }
    }

    private func say(_ text: String, _ store: ConversationStore) {
        guard conversation === store else { return }
        AccessibilityNotification.Announcement(text).post()
        // With the next question already on screen, it would read as if that one were answered.
        guard store.asked == nil else { return }
        answerNote = AnswerNote(session: store.session, text: text)
    }

    /// Sessions with a question waiting, other than the one that is open.
    var waitingElsewhere: [RemoteSession] {
        (sessions ?? []).filter { $0.waiting > 0 && $0.id != conversation?.session }
    }
}
