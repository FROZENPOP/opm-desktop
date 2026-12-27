import Foundation

// The phone's copy of src/shared/remote.ts (ARCHITECTURE.md v14). App Store versions lag behind the desktop, so every
// decoder here ignores message types, item kinds, ops and fields it doesn't know, without losing the rest.

enum Remote {
    static let protocolVersion = 1
    static let port = 47615

    /// Close codes the phone tells apart from a lost connection.
    enum Close {
        static let unauthorized = 4001
        static let removed = 4002
        static let off = 4003
        static let tooMany = 4004
    }

    enum Limits {
        static let text = 100_000
        static let outputChars = 8_000
        static let snapshotItems = 200
        static let diffLines = 5_000
        static let messageBytes = 20 * 1024 * 1024
        static let images = 6
        static let keys = 100
        static let imageBytes = 5 * 1024 * 1024
    }
}

/// What the QR code holds, as JSON text.
struct PairingCode: Codable, Equatable, Sendable {
    var v: Int
    var host: String
    var port: Int
    var name: String
    var code: String
}

struct RemoteComputer: Codable, Equatable, Sendable {
    var id: String
    var name: String
    /// 'mac' or 'windows', or one this version doesn't know.
    var platform: String
    var app: String
    /// What it can do beyond the first version; one that lists nothing is older.
    var features: [String]?

    enum Feature {
        /// Rename, archive, unarchive and delete.
        static let manage = "manage"
        static let subagents = "subagents"
        /// Takes a key with each message and says what became of it.
        static let messageKeys = "messageKeys"
    }
}

/// A string the computer may extend: unknown values are kept, not refused.
struct RemoteStatus: RawRepresentable, Codable, Hashable, Sendable {
    var rawValue: String
    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }

    static let idle = RemoteStatus(rawValue: "idle")
    static let running = RemoteStatus(rawValue: "running")
    static let compacting = RemoteStatus(rawValue: "compacting")
    static let retrying = RemoteStatus(rawValue: "retrying")
    static let exited = RemoteStatus(rawValue: "exited")

    /// Busy enough that a new message steers or queues instead of starting a run.
    var isBusy: Bool { self == .running || self == .compacting || self == .retrying }
}

struct RemoteSession: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var title: String
    var folder: String
    /// Milliseconds since 1970.
    var updatedAt: Double
    var open: Bool
    var status: RemoteStatus
    var waiting: Int
    var activity: String?
    var archived: Bool?
    /// 'stopped' or 'failed'; nil when its last run ended normally.
    var ended: String?
    /// With `waiting`: 'approval' or 'question'.
    var waitingFor: String?

    var isArchived: Bool { archived ?? false }
    /// Works, or waits for an answer: it can only be stopped and renamed.
    var isOccupied: Bool { status.isBusy || waiting > 0 }
    var updated: Date { Date(timeIntervalSince1970: updatedAt / 1000) }
}

struct RemoteFolder: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var path: String
    var lastUsed: Double
}

struct RemoteModel: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var provider: String
    var images: Bool
}

struct RemoteImageRef: Codable, Equatable, Sendable {
    var id: String
    var mimeType: String
}

struct RemoteChangeSummary: Codable, Equatable, Sendable {
    var path: String
    var added: Int
    var removed: Int
}

/// One row of the conversation. An unknown `kind` fails to decode, so the list or op that holds it skips it.
enum RemoteItem: Codable, Equatable, Sendable, Identifiable {
    case user(id: String, text: String, images: [RemoteImageRef])
    case text(id: String, markdown: String)
    case thinking(id: String, text: String, seconds: Double?)
    case tool(Tool)
    case note(id: String, text: String, tone: String)

    struct Tool: Codable, Equatable, Sendable {
        var id: String
        /// Pi's tool name: read, edit, write, bash, …
        var name: String
        var title: String
        /// 'running', 'done' or 'error'.
        var state: String
        var seconds: Double?
        var output: String?
        var change: RemoteChangeSummary?
        /// With 'error': the run was stopped, nothing failed.
        var stopped: Bool?
        /// When it began, in milliseconds by the computer's clock.
        var startedAt: Double?
        var subagents: RemoteSubagents?

        var wasStopped: Bool { stopped ?? false }
        var failed: Bool { state == "error" && !wasStopped }
    }

    var id: String {
        switch self {
        case .user(let id, _, _), .text(let id, _), .thinking(let id, _, _), .note(let id, _, _): id
        case .tool(let t): t.id
        }
    }

    var isTool: Bool {
        if case .tool = self { return true }
        return false
    }

    private enum Keys: String, CodingKey { case id, kind, text, images, markdown, seconds, tone }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let id = try c.decode(String.self, forKey: .id)
        switch try c.decode(String.self, forKey: .kind) {
        case "user":
            self = .user(id: id, text: try c.decode(String.self, forKey: .text),
                         images: (try? c.decode(Lossy<RemoteImageRef>.self, forKey: .images))?.elements ?? [])
        case "text": self = .text(id: id, markdown: try c.decode(String.self, forKey: .markdown))
        case "thinking": self = .thinking(id: id, text: try c.decode(String.self, forKey: .text),
                                          seconds: try c.decodeIfPresent(Double.self, forKey: .seconds))
        case "tool": self = .tool(try Tool(from: decoder))
        case "note": self = .note(id: id, text: try c.decode(String.self, forKey: .text),
                                  tone: (try? c.decode(String.self, forKey: .tone)) ?? "info")
        case let kind: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown item kind \(kind)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case let .user(id, text, images):
            try c.encode(id, forKey: .id); try c.encode("user", forKey: .kind)
            try c.encode(text, forKey: .text); try c.encode(images, forKey: .images)
        case let .text(id, markdown):
            try c.encode(id, forKey: .id); try c.encode("text", forKey: .kind); try c.encode(markdown, forKey: .markdown)
        case let .thinking(id, text, seconds):
            try c.encode(id, forKey: .id); try c.encode("thinking", forKey: .kind)
            try c.encode(text, forKey: .text); try c.encodeIfPresent(seconds, forKey: .seconds)
        case let .tool(t):
            try t.encode(to: encoder)
            try c.encode("tool", forKey: .kind)
        case let .note(id, text, tone):
            try c.encode(id, forKey: .id); try c.encode("note", forKey: .kind)
            try c.encode(text, forKey: .text); try c.encode(tone, forKey: .tone)
        }
    }
}

extension RemoteItem.Tool {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        title = try c.decode(String.self, forKey: .title)
        state = try c.decode(String.self, forKey: .state)
        seconds = try? c.decodeIfPresent(Double.self, forKey: .seconds)
        output = try? c.decodeIfPresent(String.self, forKey: .output)
        change = try? c.decodeIfPresent(RemoteChangeSummary.self, forKey: .change)
        stopped = try? c.decodeIfPresent(Bool.self, forKey: .stopped)
        startedAt = try? c.decodeIfPresent(Double.self, forKey: .startedAt)
        subagents = try? c.decodeIfPresent(RemoteSubagents.self, forKey: .subagents)
    }
}

/// The helpers of one `subagent` call, in the call's order.
struct RemoteSubagents: Codable, Equatable, Sendable {
    /// 'single', 'chain' or 'parallel'.
    var mode: String
    var list: [RemoteSubagent]
}

struct RemoteSubagent: Codable, Equatable, Sendable {
    /// The agent: scout, researcher.
    var kind: String
    /// The task's first line.
    var task: String
    /// 'waiting', 'running', 'done', 'failed', 'stopped' or 'notRun'.
    var state: String
    /// The last tool and its subject, the result's first line, or why it failed.
    var line: String?
}

struct RemoteSubagentDetail: Codable, Equatable, Sendable {
    struct Step: Codable, Equatable, Sendable {
        var name: String
        var title: String
    }

    var kind: String
    var task: String
    var state: String
    var steps: [Step]
    /// Earlier steps aren't kept.
    var cut: Bool?
    var result: String?
    var reason: String?
    var turns: Int?
    var tokens: Int?
    var model: String?
}

/// Pi's extension dialogs, text in full.
enum RemoteDialog: Codable, Equatable, Sendable, Identifiable {
    case select(id: String, title: String, options: [String])
    case confirm(id: String, title: String, message: String)
    case input(id: String, title: String, placeholder: String?)
    case editor(id: String, title: String, text: String?)

    var id: String {
        switch self {
        case .select(let id, _, _), .confirm(let id, _, _), .input(let id, _, _), .editor(let id, _, _): id
        }
    }

    var title: String {
        switch self {
        case .select(_, let t, _), .confirm(_, let t, _), .input(_, let t, _), .editor(_, let t, _): t
        }
    }

    private enum Keys: String, CodingKey { case id, kind, title, options, message, placeholder, text }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let id = try c.decode(String.self, forKey: .id)
        let title = try c.decode(String.self, forKey: .title)
        switch try c.decode(String.self, forKey: .kind) {
        case "select": self = .select(id: id, title: title, options: try c.decode([String].self, forKey: .options))
        case "confirm": self = .confirm(id: id, title: title, message: try c.decode(String.self, forKey: .message))
        case "input": self = .input(id: id, title: title, placeholder: try c.decodeIfPresent(String.self, forKey: .placeholder))
        case "editor": self = .editor(id: id, title: title, text: try c.decodeIfPresent(String.self, forKey: .text))
        case let kind: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown dialog kind \(kind)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(id, forKey: .id)
        try c.encode(title, forKey: .title)
        switch self {
        case let .select(_, _, options): try c.encode("select", forKey: .kind); try c.encode(options, forKey: .options)
        case let .confirm(_, _, message): try c.encode("confirm", forKey: .kind); try c.encode(message, forKey: .message)
        case let .input(_, _, placeholder): try c.encode("input", forKey: .kind); try c.encodeIfPresent(placeholder, forKey: .placeholder)
        case let .editor(_, _, text): try c.encode("editor", forKey: .kind); try c.encodeIfPresent(text, forKey: .text)
        }
    }
}

enum RemoteAnswer: Encodable, Equatable, Sendable {
    case value(String)
    case confirmed(Bool)
    case cancelled

    private enum Keys: String, CodingKey { case value, confirmed, cancelled }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .value(let v): try c.encode(v, forKey: .value)
        case .confirmed(let b): try c.encode(b, forKey: .confirmed)
        case .cancelled: try c.encode(true, forKey: .cancelled)
        }
    }
}

/// The open session's changing facts.
struct RemoteState: Codable, Equatable, Sendable {
    var title: String
    var folder: String
    var status: RemoteStatus
    var model: RemoteModel?
    var contextUsed: Double?
    var tokensPerSecond: Double?
    var queue: Queue

    struct Queue: Codable, Equatable, Sendable {
        var steering: [String]
        var followUp: [String]
        static let empty = Queue(steering: [], followUp: [])

        init(steering: [String], followUp: [String]) {
            self.steering = steering
            self.followUp = followUp
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            steering = (try? c.decode([String].self, forKey: .steering)) ?? []
            followUp = (try? c.decode([String].self, forKey: .followUp)) ?? []
        }
    }

    init(title: String, folder: String, status: RemoteStatus, model: RemoteModel? = nil, contextUsed: Double? = nil,
         tokensPerSecond: Double? = nil, queue: Queue = .empty) {
        self.title = title
        self.folder = folder
        self.status = status
        self.model = model
        self.contextUsed = contextUsed
        self.tokensPerSecond = tokensPerSecond
        self.queue = queue
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = try c.decode(String.self, forKey: .title)
        folder = try c.decode(String.self, forKey: .folder)
        status = try c.decode(RemoteStatus.self, forKey: .status)
        model = try? c.decodeIfPresent(RemoteModel.self, forKey: .model)
        contextUsed = try? c.decodeIfPresent(Double.self, forKey: .contextUsed)
        tokensPerSecond = try? c.decodeIfPresent(Double.self, forKey: .tokensPerSecond)
        queue = (try? c.decode(Queue.self, forKey: .queue)) ?? .empty
    }
}

/// One change to the open session. An unknown op fails to decode, so the update skips it and applies the rest.
enum RemoteOp: Codable, Equatable, Sendable {
    case put(RemoteItem)
    case append(id: String, text: String)
    case drop(id: String)
    case state(RemoteState)
    case dialog(RemoteDialog)
    case dialogGone(id: String)

    private enum Keys: String, CodingKey { case op, item, id, text, state, dialog }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .op) {
        case "put": self = .put(try c.decode(RemoteItem.self, forKey: .item))
        case "append": self = .append(id: try c.decode(String.self, forKey: .id), text: try c.decode(String.self, forKey: .text))
        case "drop": self = .drop(id: try c.decode(String.self, forKey: .id))
        case "state": self = .state(try c.decode(RemoteState.self, forKey: .state))
        case "dialog": self = .dialog(try c.decode(RemoteDialog.self, forKey: .dialog))
        case "dialogGone": self = .dialogGone(id: try c.decode(String.self, forKey: .id))
        case let op: throw DecodingError.dataCorruptedError(forKey: .op, in: c, debugDescription: "Unknown op \(op)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .put(let item): try c.encode("put", forKey: .op); try c.encode(item, forKey: .item)
        case let .append(id, text): try c.encode("append", forKey: .op); try c.encode(id, forKey: .id); try c.encode(text, forKey: .text)
        case .drop(let id): try c.encode("drop", forKey: .op); try c.encode(id, forKey: .id)
        case .state(let s): try c.encode("state", forKey: .op); try c.encode(s, forKey: .state)
        case .dialog(let d): try c.encode("dialog", forKey: .op); try c.encode(d, forKey: .dialog)
        case .dialogGone(let id): try c.encode("dialogGone", forKey: .op); try c.encode(id, forKey: .id)
        }
    }
}

struct RemoteDiffLine: Codable, Equatable, Sendable {
    /// 'same', 'add' or 'del'.
    var kind: String
    var n: Int?
    var text: String
}

struct RemoteFileChange: Codable, Equatable, Sendable {
    var path: String
    var added: Int
    var removed: Int
    var edits: [Edit]
    var cut: Bool?

    struct Edit: Codable, Equatable, Sendable {
        var item: String
        var lines: [RemoteDiffLine]
    }
}

extension RemoteFileChange.Edit {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        item = try c.decode(String.self, forKey: .item)
        lines = try c.decode(Lossy<RemoteDiffLine>.self, forKey: .lines).elements
    }
}

extension RemoteFileChange {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        path = try c.decode(String.self, forKey: .path)
        added = try c.decode(Int.self, forKey: .added)
        removed = try c.decode(Int.self, forKey: .removed)
        edits = try c.decode(Lossy<Edit>.self, forKey: .edits).elements
        cut = try? c.decodeIfPresent(Bool.self, forKey: .cut)
    }
}

/// Error codes; unknown ones are kept as they are.
struct RemoteErrorCode: RawRepresentable, Codable, Hashable, Sendable {
    var rawValue: String
    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }

    static let updatePhone = RemoteErrorCode(rawValue: "update-phone")
    static let updateComputer = RemoteErrorCode(rawValue: "update-computer")
    static let unauthorized = RemoteErrorCode(rawValue: "unauthorized")
    static let codeExpired = RemoteErrorCode(rawValue: "code-expired")
    static let denied = RemoteErrorCode(rawValue: "denied")
    static let notFound = RemoteErrorCode(rawValue: "not-found")
    static let alreadyAnswered = RemoteErrorCode(rawValue: "already-answered")
    static let invalid = RemoteErrorCode(rawValue: "invalid")
    static let busy = RemoteErrorCode(rawValue: "busy")
    static let tooMany = RemoteErrorCode(rawValue: "too-many")
    static let failed = RemoteErrorCode(rawValue: "failed")
}

// MARK: - Arrays that skip what they can't read

/// Decodes every element it can and skips the rest, so one unknown item kind doesn't lose the list.
struct Lossy<Element: Decodable>: Decodable {
    var elements: [Element]

    init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        var out: [Element] = []
        if let n = c.count { out.reserveCapacity(n) }
        while !c.isAtEnd {
            if let e = try? c.decode(Element.self) {
                out.append(e)
            } else {
                // A failed decode doesn't move past the element; this does.
                _ = try c.decode(Skip.self)
            }
        }
        elements = out
    }

    private struct Skip: Decodable {
        init(from decoder: Decoder) throws {}
    }
}
