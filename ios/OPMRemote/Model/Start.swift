import Foundation

/// A session being started on the computer.
struct Starting: Equatable {
    let id = UUID()
    var folder: String
    /// The first message, sent once the session is open.
    var message: String
    var photos: [Photo] = []
    /// Why it didn't start, as the computer said it. Nil while it is still starting.
    var problem: String?
    /// The folders or models have changed on the computer: ask for them again.
    var stale = false
}

/// "Show this session", from anywhere. A new one each time, so the same session can be asked for twice.
struct Route: Equatable {
    let id = UUID()
    var session: String
}

extension AppModel {
    var isStarting: Bool { starting != nil && starting?.problem == nil }

    /// Starts a session, once however often it is called, and shows it when it's ready.
    func start(folder: RemoteFolder, model: RemoteModel?, message: String, photos: [Photo] = []) async {
        guard !isStarting else { return }
        let mine = Starting(folder: folder.name, message: message, photos: photos)
        starting = mine
        guard message.trimmingCharacters(in: .whitespacesAndNewlines).count <= Remote.Limits.text else {
            starting?.problem = String(localized: "That message is too long to send.")
            return
        }
        guard let conn = connection, isConnected else {
            starting?.problem = String(localized: "Not connected. Try again when the phone has reached your computer.")
            return
        }
        let sentIn = era
        do {
            let session = try await conn.request(Requests.Start(folder: folder.id, model: model?.id), timeout: settings.startTimeout).session
            guard era == sentIn else { return }
            if !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { drafts[session] = message }
            putBack(photos, in: session)
            // Left meanwhile: it waits in the list, with the message in its box.
            guard starting?.id == mine.id else { return }
            starting = nil
            firstMessage = drafts[session] == nil && photos.isEmpty ? nil : session
            show(session)
        } catch {
            guard era == sentIn else { return }
            var problem = String(localized: "Your computer didn’t confirm it. The session may have started: look in the list before you start it again.")
            var stale = false
            if case RemoteError.server(let code, let sentence) = error {
                problem = sentence
                stale = code == .notFound
            }
            if starting?.id == mine.id {
                starting?.problem = problem
                starting?.stale = stale
            } else {
                addNotStarted(String(localized: "The session in \(folder.name): \(problem)"), message: message, photos: photos)
            }
        }
    }

    /// Leaves a start to go on by itself, or puts away what it said.
    func leaveStart() {
        starting = nil
    }

    func show(_ session: String) {
        route = Route(session: session)
    }

    func folders() async throws -> [RemoteFolder] {
        guard let conn = connection, isConnected else { throw RemoteError.disconnected }
        return try await conn.request(Requests.Folders()).folders
    }

    func models() async throws -> ModelsReply {
        guard let conn = connection, isConnected else { throw RemoteError.disconnected }
        return try await conn.request(Requests.Models())
    }

    /// Changes the open session's model. Nil when the computer did; otherwise what to say.
    func setModel(_ model: RemoteModel) async -> String? {
        guard let store = conversation, let conn = connection, isConnected else { return RemoteError.disconnected.message }
        do {
            _ = try await conn.request(Requests.SetModel(session: store.session, model: model.id), timeout: settings.startTimeout)
            return nil
        } catch {
            if await closedIfGone(store, error) { return nil }
            if case RemoteError.server(_, let sentence) = error { return sentence }
            return String(localized: "Your computer didn’t confirm the change. The session shows the model it uses.")
        }
    }
}
