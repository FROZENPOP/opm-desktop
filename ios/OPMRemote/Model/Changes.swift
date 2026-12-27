import Foundation

/// What a session changed, ready to draw: every file's lines in small pieces, so that a page of thousands draws only
/// those in sight.
struct Changes: Equatable, Sendable {
    var files: [File] = []

    var added: Int { files.reduce(0) { $0 + $1.added } }
    var removed: Int { files.reduce(0) { $0 + $1.removed } }

    struct File: Identifiable, Equatable, Sendable {
        /// The computer's own path: a file keeps its place and stays open under it.
        var id: String
        var added: Int
        var removed: Int
        var cut: Bool
        var pieces: [Piece]
        /// The longest line, in characters of a fixed-width font.
        var columns: Int
        var lines: Int
        /// The largest line number's digits.
        var digits: Int
    }

    /// Some lines of one edit. An edit never changes, so neither do its pieces when more edits come.
    struct Piece: Identifiable, Equatable, Sendable {
        struct ID: Hashable, Sendable {
            var file: String
            var item: String
            var part: Int
        }

        var id: ID
        /// The first of its edit: a gap goes above it, unless it is the file's first.
        var startsEdit: Bool
        var lines: [Line]
    }

    struct Line: Equatable, Sendable {
        enum Kind: Sendable { case same, add, del, gap }
        /// A part of a line that holds something of the app's own.
        enum Part: Equatable, Sendable {
            case text(String)
            /// A character that can't be seen, by its code. Nothing in a file can look like this: it is drawn as a label.
            case hidden(String)
            /// So many characters that aren't drawn.
            case more(Int)

            var drawn: String {
                switch self {
                case .text(let s), .hidden(let s): s
                case .more(let n): String(localized: "\(n) more characters")
                }
            }

            var spoken: String {
                switch self {
                case .text(let s): s
                case .hidden(let code): String(localized: ", hidden character \(code), ")
                case .more(let n): String(localized: ", \(n) more characters that aren’t shown")
                }
            }
        }

        var kind: Kind
        var n: Int?
        /// The whole line as it is drawn.
        var text: String
        /// The same in parts, when some of it is the app's own. Nearly no line has them.
        var parts: [Part] = []

        init(kind: Kind, n: Int?, _ parts: [Part]) {
            self.kind = kind
            self.n = n
            text = parts.count == 1 ? parts[0].drawn : parts.map(\.drawn).joined()
            if parts.contains(where: { if case .text = $0 { false } else { true } }) { self.parts = parts }
        }

        var spoken: String { parts.isEmpty ? text : parts.map(\.spoken).joined() }
    }

    static let pieceLines = 12
    /// Past this a line is cut, and says so: no phone draws a line of a hundred thousand characters.
    static let lineLimit = 2_000

    init() {}

    init(_ files: [RemoteFileChange]) {
        self.files = files.map(File.init)
    }

    @concurrent
    static func read(_ reply: ChangesReply) async -> Changes { Changes(reply.files) }

    /// The file with this edit in it, and the edit's first piece.
    func place(of item: String) -> (file: String, piece: Piece.ID)? {
        for file in files {
            if let piece = file.pieces.first(where: { $0.id.item == item }) { return (file.id, piece.id) }
        }
        return nil
    }
}

extension Changes.File {
    init(_ file: RemoteFileChange) {
        var pieces: [Changes.Piece] = []
        var columns = 0, count = 0, highest = 0
        for edit in file.edits {
            let lines = Self.lines(edit.lines)
            count += edit.lines.count
            for (part, start) in stride(from: 0, to: lines.count, by: Changes.pieceLines).enumerated() {
                let some = Array(lines[start..<min(start + Changes.pieceLines, lines.count)])
                pieces.append(.init(id: .init(file: file.path, item: edit.item, part: part), startsEdit: part == 0, lines: some))
                for line in some {
                    columns = max(columns, Self.width(line.text))
                    highest = max(highest, line.n ?? 0)
                }
            }
        }
        self.init(id: file.path, added: file.added, removed: file.removed, cut: file.cut == true, pieces: pieces,
                  columns: columns, lines: count, digits: String(highest).count)
    }

    private static func lines(_ raw: [RemoteDiffLine]) -> [Changes.Line] {
        // Windows ends its lines with "\r\n". That is no news, unless some changed lines have it and others don't.
        let changed = raw.filter { $0.kind != "same" }
        let ends = changed.count { $0.text.unicodeScalars.last == "\r" }
        let mixed = ends > 0 && ends < changed.count
        var out: [Changes.Line] = []
        // The next number of the old and of the new file, as far as it is known.
        var old: Int?, new: Int?
        for line in raw {
            let kind: Changes.Line.Kind = line.kind == "add" ? .add : line.kind == "del" ? .del : .same
            if let n = line.n {
                // What was skipped is the same in both, so both numbers go up by it.
                let skipped = n - ((kind == .del ? old : new) ?? n)
                if skipped > 0 {
                    out.append(.init(kind: .gap, n: nil, []))
                    old = old.map { $0 + skipped }
                    new = new.map { $0 + skipped }
                }
                switch kind {
                case .del: old = n + 1
                case .add: new = n + 1
                default:
                    new = n + 1
                    old = old.map { $0 + 1 }
                }
            }
            out.append(.init(kind: kind, n: line.n, parts(line.text, end: mixed && kind != .same)))
        }
        return out
    }

    /// The line as it has to be seen: tabs as room, and whatever can't be seen or turns the direction as a label.
    static func parts(_ text: String, end: Bool) -> [Changes.Line.Part] {
        var scalars = Substring(text).unicodeScalars
        var tail: [Changes.Line.Part] = []
        if scalars.last == "\r" {
            scalars.removeLast()
            if end { tail = [.hidden("CR")] }
        }
        if scalars.count > Changes.lineLimit {
            let left = scalars.count - Changes.lineLimit
            scalars = scalars.prefix(Changes.lineLimit)
            tail.insert(.more(left), at: 0)
        }
        // Nearly every line: nothing to look at one by one.
        if scalars.allSatisfy({ $0.value >= 0x20 && $0.value < 0x7f }) { return [.text(String(scalars))] + tail }
        var out: [Changes.Line.Part] = [], run = "", column = 0
        func mark(_ code: String) {
            if !run.isEmpty { out.append(.text(run)) }
            run = ""
            out.append(.hidden(code))
        }
        for c in String(scalars) {
            if c == "\t" {
                let room = 4 - column % 4
                run += String(repeating: " ", count: room)
                column += room
            } else {
                if (c.isASCII && c >= " " && c != "\u{7f}") || isPicture(c) {
                    run.append(c)
                } else {
                    for piece in VisibleText(String(c)).pieces {
                        switch piece {
                        case .plain(let s): run += s
                        case .hidden(let code): mark(code)
                        case .lineEnd: mark("U+000A")
                        case .spaces(let n): run += String(repeating: " ", count: n)
                        }
                    }
                }
                column += 1
            }
        }
        if !run.isEmpty { out.append(.text(run)) }
        return out + tail
    }

    /// One emoji, whose joiners and variants hide nothing.
    private static func isPicture(_ c: Character) -> Bool {
        let s = c.unicodeScalars
        guard let first = s.first, first.properties.isEmoji, !first.isASCII else { return false }
        return s.allSatisfy { ($0.properties.isEmoji && !$0.isASCII) || $0.value == 0x200D || $0.value == 0xFE0F }
    }

    /// Chinese, Japanese and emoji take two places.
    static func width(_ text: String) -> Int {
        if text.utf8.count == text.unicodeScalars.count { return text.utf8.count }
        return text.reduce(0) { $0 + ($1.unicodeScalars.contains { $0.value >= 0x1100 && !(0x2000..<0x2600).contains($0.value) } ? 2 : 1) }
    }
}

extension AppModel {
    func changes(in session: String) async throws -> Changes {
        guard let conn = connection, isConnected else { throw RemoteError.disconnected }
        return await Changes.read(try await conn.request(Requests.Changes(session: session), timeout: .seconds(60)))
    }
}
