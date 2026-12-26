import Foundation

// Messages on the wire: requests from the phone, replies and pushes from the computer.

struct Snapshot: Decodable, Equatable, Sendable {
    var session: String
    var epoch: String
    var seq: Int
    var state: RemoteState
    var items: [RemoteItem]
    var more: Bool
    var dialogs: [RemoteDialog]
    /// The computer's clock as it was sent, in milliseconds.
    var now: Double?

    init(session: String, epoch: String, seq: Int, state: RemoteState, items: [RemoteItem], more: Bool, dialogs: [RemoteDialog], now: Double? = nil) {
        self.now = now
        self.session = session
        self.epoch = epoch
        self.seq = seq
        self.state = state
        self.items = items
        self.more = more
        self.dialogs = dialogs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        session = try c.decode(String.self, forKey: .session)
        epoch = try c.decode(String.self, forKey: .epoch)
        seq = try c.decode(Int.self, forKey: .seq)
        state = try c.decode(RemoteState.self, forKey: .state)
        items = try c.decode(Lossy<RemoteItem>.self, forKey: .items).elements
        more = (try? c.decode(Bool.self, forKey: .more)) ?? false
        dialogs = (try? c.decode(Lossy<RemoteDialog>.self, forKey: .dialogs))?.elements ?? []
        now = try? c.decodeIfPresent(Double.self, forKey: .now)
    }

    private enum CodingKeys: String, CodingKey { case session, epoch, seq, state, items, more, dialogs, now }
}

struct Update: Decodable, Equatable, Sendable {
    var session: String
    var epoch: String
    var seq: Int
    var ops: [RemoteOp]

    init(session: String, epoch: String, seq: Int, ops: [RemoteOp]) {
        self.session = session
        self.epoch = epoch
        self.seq = seq
        self.ops = ops
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        session = try c.decode(String.self, forKey: .session)
        epoch = try c.decode(String.self, forKey: .epoch)
        seq = try c.decode(Int.self, forKey: .seq)
        ops = try c.decode(Lossy<RemoteOp>.self, forKey: .ops).elements
    }

    private enum CodingKeys: String, CodingKey { case session, epoch, seq, ops }
}

/// Everything the computer sends. `unknown` is a message type this version doesn't know, which the phone ignores.
enum Incoming: Equatable, Sendable {
    /// `frame` is the whole message; the request that waits for it decodes its `data`.
    case ok(id: String, frame: Data)
    case error(id: String, code: RemoteErrorCode, message: String)
    case sessions([RemoteSession])
    case snapshot(Snapshot)
    case update(Update)
    /// The last word on messages of this phone, in whatever session. In no fixed order with the updates.
    case fates([String: Fate])
    case ended(session: String, message: String?)
    case unknown(type: String)

    private struct Envelope: Decodable {
        var t: String
        var id: String?
    }

    private struct ErrorReply: Decodable {
        var code: RemoteErrorCode
        var message: String
    }

    private struct SessionsPush: Decodable {
        var sessions: Lossy<RemoteSession>
    }

    private struct Ended: Decodable {
        var session: String
        var message: String?
    }

    /// Nil when the frame isn't a message at all (not JSON, no `t`, or a known type with a broken shape).
    static func decode(_ frame: Data) -> Incoming? {
        let decoder = JSONDecoder()
        guard let env = try? decoder.decode(Envelope.self, from: frame) else { return nil }
        switch env.t {
        case "ok":
            guard let id = env.id else { return nil }
            return .ok(id: id, frame: frame)
        case "error":
            guard let id = env.id, let e = try? decoder.decode(ErrorReply.self, from: frame) else { return nil }
            return .error(id: id, code: e.code, message: e.message)
        case "sessions":
            guard let p = try? decoder.decode(SessionsPush.self, from: frame) else { return nil }
            return .sessions(p.sessions.elements)
        case "snapshot":
            guard let s = try? decoder.decode(Snapshot.self, from: frame) else { return nil }
            return .snapshot(s)
        case "update":
            guard let u = try? decoder.decode(Update.self, from: frame) else { return nil }
            return .update(u)
        case "fates":
            guard let f = try? decoder.decode(Fates.self, from: frame) else { return nil }
            return .fates(f.fates)
        case "ended":
            guard let e = try? decoder.decode(Ended.self, from: frame) else { return nil }
            return .ended(session: e.session, message: e.message)
        default:
            return .unknown(type: env.t)
        }
    }
}

/// Decodes the `data` of an `ok` reply.
struct OkReply<T: Decodable>: Decodable {
    var data: T
}

// MARK: - Replies

struct Empty: Codable, Equatable, Sendable {}

struct HelloReply: Decodable, Equatable, Sendable {
    var protocolVersion: Int
    var computer: RemoteComputer
    private enum CodingKeys: String, CodingKey { case protocolVersion = "protocol", computer }
}

struct PairReply: Decodable, Equatable, Sendable {
    var token: String
    var protocolVersion: Int
    var computer: RemoteComputer
    private enum CodingKeys: String, CodingKey { case token, protocolVersion = "protocol", computer }
}

struct SessionsReply: Decodable, Equatable, Sendable {
    var sessions: [RemoteSession]
    init(from decoder: Decoder) throws {
        sessions = try decoder.container(keyedBy: CodingKeys.self).decode(Lossy<RemoteSession>.self, forKey: .sessions).elements
    }
    private enum CodingKeys: String, CodingKey { case sessions }
}

struct FoldersReply: Decodable, Equatable, Sendable {
    var folders: [RemoteFolder]
    init(from decoder: Decoder) throws {
        folders = try decoder.container(keyedBy: CodingKeys.self).decode(Lossy<RemoteFolder>.self, forKey: .folders).elements
    }
    private enum CodingKeys: String, CodingKey { case folders }
}

struct ModelsReply: Decodable, Equatable, Sendable {
    var models: [RemoteModel]
    var current: String?
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        models = try c.decode(Lossy<RemoteModel>.self, forKey: .models).elements
        current = try? c.decodeIfPresent(String.self, forKey: .current)
    }
    private enum CodingKeys: String, CodingKey { case models, current }
}

struct StartReply: Decodable, Equatable, Sendable {
    var session: String
}

struct StopReply: Decodable, Equatable, Sendable {
    /// What Pi still held and now won't get, steering first.
    var queued: [String]
    /// Beside each of them its key, if this phone sent it.
    var keys: [String?]
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        queued = (try? c.decode([String].self, forKey: .queued)) ?? []
        keys = (try? c.decode([String?].self, forKey: .keys)) ?? []
    }
    private enum CodingKeys: String, CodingKey { case queued, keys }
}

/// What became of messages, by their keys. A word that this version doesn't know is none.
struct Fates: Decodable, Equatable, Sendable {
    var fates: [String: Fate]
    init(from decoder: Decoder) throws {
        fates = try decoder.container(keyedBy: CodingKeys.self).decode([String: String].self, forKey: .fates).compactMapValues(Fate.init)
    }
    private enum CodingKeys: String, CodingKey { case fates }
}

struct HistoryReply: Decodable, Equatable, Sendable {
    var items: [RemoteItem]
    var more: Bool
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = try c.decode(Lossy<RemoteItem>.self, forKey: .items).elements
        more = (try? c.decode(Bool.self, forKey: .more)) ?? false
    }
    private enum CodingKeys: String, CodingKey { case items, more }
}

struct ChangesReply: Decodable, Equatable, Sendable {
    var files: [RemoteFileChange]
    init(from decoder: Decoder) throws {
        files = try decoder.container(keyedBy: CodingKeys.self).decode(Lossy<RemoteFileChange>.self, forKey: .files).elements
    }
    private enum CodingKeys: String, CodingKey { case files }
}

struct ImageReply: Decodable, Equatable, Sendable {
    var mimeType: String
    var data: String
}

// MARK: - Requests

/// A request's body and the type of its reply.
protocol RemoteRequest: Encodable, Sendable {
    associatedtype Reply: Decodable & Sendable
    static var type: String { get }
    /// So much to send that it takes a while.
    var isLarge: Bool { get }
}

extension RemoteRequest {
    var isLarge: Bool { false }
}

enum Requests {
    struct Hello: RemoteRequest {
        typealias Reply = HelloReply
        static let type = "hello"
        var protocolVersion = Remote.protocolVersion
        var app: String
        var token: String
        private enum CodingKeys: String, CodingKey { case protocolVersion = "protocol", app, token }
    }

    struct Pair: RemoteRequest {
        typealias Reply = PairReply
        static let type = "pair"
        var protocolVersion = Remote.protocolVersion
        var app: String
        var code: String
        var phone: String
        private enum CodingKeys: String, CodingKey { case protocolVersion = "protocol", app, code, phone }
    }

    struct Sessions: RemoteRequest {
        typealias Reply = SessionsReply
        static let type = "sessions"
    }

    struct Folders: RemoteRequest {
        typealias Reply = FoldersReply
        static let type = "folders"
    }

    struct Models: RemoteRequest {
        typealias Reply = ModelsReply
        static let type = "models"
    }

    struct Start: RemoteRequest {
        typealias Reply = StartReply
        static let type = "start"
        var folder: String
        var model: String?
    }

    struct Watch: RemoteRequest {
        typealias Reply = Empty
        static let type = "watch"
        var session: String
        var epoch: String?
        var after: Int?
    }

    struct Unwatch: RemoteRequest {
        typealias Reply = Empty
        static let type = "unwatch"
    }

    struct History: RemoteRequest {
        typealias Reply = HistoryReply
        static let type = "history"
        var session: String
        var before: String
    }

    struct Send: RemoteRequest {
        typealias Reply = Empty
        static let type = "send"
        enum Mode: String, Encodable, Sendable { case prompt, steer, followUp }
        struct Image: Encodable, Sendable {
            var mimeType: String
            var data: String
        }
        var session: String
        /// Of the conversation that was on screen when Send was tapped. The computer refuses it in any other.
        var epoch: String?
        var text: String
        var images: [Image]?
        var mode: Mode
        /// Made here, one for each message: the computer sends none twice, and says by it what became of the message.
        var key: String?
        var isLarge: Bool { images != nil }
    }

    struct Stop: RemoteRequest {
        typealias Reply = StopReply
        static let type = "stop"
        var session: String
    }

    /// What became of these messages, in whatever session.
    struct Fates: RemoteRequest {
        typealias Reply = OPMRemote.Fates
        static let type = "fates"
        var keys: [String]
    }

    struct Rename: RemoteRequest {
        typealias Reply = Empty
        static let type = "rename"
        var session: String
        var name: String
    }

    struct Archive: RemoteRequest {
        typealias Reply = Empty
        static let type = "archive"
        var session: String
    }

    struct Unarchive: RemoteRequest {
        typealias Reply = Empty
        static let type = "unarchive"
        var session: String
    }

    struct Delete: RemoteRequest {
        typealias Reply = Empty
        static let type = "delete"
        var session: String
    }

    struct Subagent: RemoteRequest {
        typealias Reply = RemoteSubagentDetail
        static let type = "subagent"
        var session: String
        var item: String
        var index: Int
    }

    struct SetModel: RemoteRequest {
        typealias Reply = Empty
        static let type = "setModel"
        var session: String
        var model: String
    }

    struct Answer: RemoteRequest {
        typealias Reply = Empty
        static let type = "answer"
        var session: String
        var dialog: String
        var answer: RemoteAnswer
    }

    struct Changes: RemoteRequest {
        typealias Reply = ChangesReply
        static let type = "changes"
        var session: String
    }

    struct Image: RemoteRequest {
        typealias Reply = ImageReply
        static let type = "image"
        var session: String
        var image: String
    }
}

/// `{ "t": type, "id": id, ...body }`.
struct Envelope<Body: RemoteRequest>: Encodable {
    var id: String
    var body: Body

    private enum Keys: String, CodingKey { case t, id }

    func encode(to encoder: Encoder) throws {
        try body.encode(to: encoder)
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(Body.type, forKey: .t)
        try c.encode(id, forKey: .id)
    }

    func json() throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return String(decoding: try encoder.encode(self), as: UTF8.self)
    }
}
