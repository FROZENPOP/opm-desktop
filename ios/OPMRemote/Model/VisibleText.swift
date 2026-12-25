import Foundation

/// Text the way a person has to see it before allowing it: every character that is invisible, or that changes the
/// direction of what follows, is spelled out. What is drawn is then all there is.
struct VisibleText: Equatable, Sendable {
    enum Piece: Equatable, Sendable {
        case plain(String)
        /// A character that can't be seen, by its code: "U+202E".
        case hidden(String)
        /// So many spaces in a row that they would push the rest out of sight.
        case spaces(Int)
        case lineEnd
    }

    private(set) var pieces: [Piece] = []

    /// Something in it can't be seen as it is.
    var hasHidden: Bool {
        pieces.contains { if case .hidden = $0 { true } else { false } }
    }

    /// Put between characters that must stay on one line.
    static let joiner = "\u{2060}"

    static let longestGap = 40
    static let mostMarks = 2

    /// `crlf`: "\r\n" is one end of a line, as Windows writes it. Not for bash, which takes the "\r" as part of the
    /// command: there it is spelled out. A "\r" by itself always is.
    init(_ text: String, crlf: Bool = false) {
        var run = String.UnicodeScalarView()
        var spaces = 0
        // Marks on the last character; nil when there is no character they could sit on.
        var marks: Int?

        func endRun() {
            if !run.isEmpty { pieces.append(.plain(String(run))) }
            run = String.UnicodeScalarView()
        }
        func endSpaces() {
            if spaces > Self.longestGap {
                endRun()
                pieces.append(.spaces(spaces))
            } else {
                for _ in 0..<spaces { run.append(" ") }
            }
            spaces = 0
        }

        let scalars = Array(text.unicodeScalars)
        for (i, s) in scalars.enumerated() {
            if crlf, s == "\r", i + 1 < scalars.count, scalars[i + 1] == "\n" { continue }
            if s == " " {
                spaces += 1
                marks = nil
                continue
            }
            endSpaces()
            if s == "\n" {
                endRun()
                pieces.append(.lineEnd)
                marks = nil
            } else if Self.isMark(s), !s.properties.isDefaultIgnorableCodePoint {
                // On nothing, or piled up over other text.
                if let n = marks, n < Self.mostMarks {
                    run.append(s)
                    marks = n + 1
                } else {
                    endRun()
                    pieces.append(.hidden(Self.code(s)))
                    marks = nil
                }
            } else if Self.isHidden(s) {
                endRun()
                pieces.append(.hidden(Self.code(s)))
                marks = nil
            } else {
                run.append(s)
                marks = 0
            }
        }
        endSpaces()
        endRun()
    }

    private static func isMark(_ s: Unicode.Scalar) -> Bool {
        switch s.properties.generalCategory {
        case .nonspacingMark, .enclosingMark: true
        default: false
        }
    }

    static func isHidden(_ s: Unicode.Scalar) -> Bool {
        switch s.properties.generalCategory {
        case .control, .format, .surrogate, .privateUse, .unassigned, .lineSeparator, .paragraphSeparator: return true
        case .spaceSeparator: return s != " "
        default: break
        }
        // Hangul fillers, variation selectors and the like; and the empty Braille cell.
        return s.properties.isDefaultIgnorableCodePoint || s.value == 0x2800
    }

    private static func code(_ s: Unicode.Scalar) -> String {
        s == "\t" ? "tab" : "U+" + String(format: "%04X", s.value)
    }

    /// What a piece is drawn as.
    static func drawn(_ piece: Piece) -> String {
        switch piece {
        case .plain(let s): s
        case .hidden(let code): "⟨\(code)⟩"
        case .spaces(let n): String(localized: "⟨\(String(n)) spaces⟩")
        case .lineEnd: "↵\n"
        }
    }

    /// On one line or several, without styles: for titles and buttons.
    var plain: String {
        pieces.map { if case .lineEnd = $0 { "\n" } else { Self.drawn($0) } }.joined()
    }

    /// For VoiceOver, which says nothing at all for a character it can't see either.
    var spoken: String {
        pieces.map { piece in
            switch piece {
            case .plain(let s): s
            case .hidden("tab"): String(localized: ", tab, ")
            case .hidden(let code): String(localized: ", hidden character \(code), ")
            case .spaces(let n): String(localized: ", \(String(n)) spaces, ")
            case .lineEnd: "\n"
            }
        }.joined()
    }

    /// The text in parts small enough to draw: a single label past some thousands of points comes out blank. Nothing is
    /// left out. A part ends with a line, and inside one only when that line alone is longer than `characters`; then at a
    /// space if it has one.
    func parts(lines: Int = 15, characters: Int = 600) -> [[Piece]] {
        var out: [[Piece]] = []
        var part: [Piece] = []
        var ends = 0
        var count = 0
        func close() {
            if !part.isEmpty { out.append(part) }
            part = []
            ends = 0
            count = 0
        }
        for (i, piece) in pieces.enumerated() {
            let endsLine = i + 1 < pieces.count && pieces[i + 1] == .lineEnd
            // At the start of a line: does it still fit?
            if count > 0, pieces[i - 1] == .lineEnd, count + lineLength(from: i, upTo: characters) > characters { close() }
            switch piece {
            case .plain(let s):
                var rest = Substring(s)
                while !rest.isEmpty {
                    var head = rest.prefix(characters - count)
                    if head.count < rest.count, let space = head.lastIndex(of: " ") { head = head[...space] }
                    part.append(.plain(String(head)))
                    count += head.count
                    rest = rest.dropFirst(head.count)
                    // The mark for the end of a line stays with it.
                    if !rest.isEmpty || (count >= characters && !endsLine) { close() }
                }
            case .lineEnd:
                part.append(piece)
                ends += 1
                if ends >= lines { close() }
            case .hidden, .spaces:
                part.append(piece)
                count += Self.drawn(piece).count
                if count >= characters, !endsLine { close() }
            }
        }
        close()
        return out
    }

    /// How long the line that starts at this piece is as drawn, or more than `most`.
    private func lineLength(from start: Int, upTo most: Int) -> Int {
        var n = 0
        for piece in pieces[start...] {
            if piece == .lineEnd || n > most { break }
            n += Self.drawn(piece).count
        }
        return n
    }
}

/// The question opm-permissions asks before a tool runs: "Allow bash: npm test", with its three options. Anything that
/// isn't exactly that is shown as the plain question it is.
struct ToolApproval: Equatable, Sendable {
    var tool: String
    /// The whole command, path or address, and the reason it asks when it gives one.
    var subject: String
    /// The computer's own words, sent back as they are.
    var once: String
    var session: String
    var deny: String

    /// The computer's shell, by the name its tool has on a Mac and on Windows.
    static func isShell(_ tool: String) -> Bool { tool == "bash" || tool == "powershell" }

    init?(_ dialog: RemoteDialog) {
        guard case let .select(_, title, options) = dialog, options.count == 3,
              Self.same(options[0], "Allow once"), Self.same(options[2], "Deny"),
              let tool = Self.between("Allow ", options[1], " for this session"), !tool.isEmpty,
              let subject = Self.between("Allow \(tool): ", title, "") else { return nil }
        self.tool = tool
        self.subject = subject
        (once, session, deny) = (options[0], options[1], options[2])
    }

    /// By code points: Swift's own comparison takes different ones for equal.
    private static func same(_ a: String, _ b: String) -> Bool { a.unicodeScalars.elementsEqual(b.unicodeScalars) }

    private static func between(_ start: String, _ text: String, _ end: String) -> String? {
        let (s, t, e) = (Array(start.unicodeScalars), Array(text.unicodeScalars), Array(end.unicodeScalars))
        guard t.count >= s.count + e.count, t.starts(with: s), t.suffix(e.count).elementsEqual(e) else { return nil }
        var out = String.UnicodeScalarView()
        out.append(contentsOf: t[s.count..<(t.count - e.count)])
        return String(out)
    }
}
