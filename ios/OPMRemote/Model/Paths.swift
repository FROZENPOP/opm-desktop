import SwiftUI

extension Text {
    /// Without the hyphen the system puts into a long word at the end of a line: in a path or a command it would read as
    /// one of its characters.
    func withoutHyphens() -> Text { typesettingLanguage(Locale.Language(identifier: "zxx")) }
}

/// Names and paths as a person has to see them before choosing one: what can't be seen in them is spelled out, and no
/// name changes the order of what is around it. The window's rules (src/renderer/src/visible-text.ts).
enum Paths {
    /// Unicode's isolates: left to right, by the text's own first letter, and the end of either.
    private static let (ltr, auto, end) = ("\u{2066}", "\u{2068}", "\u{2069}")

    /// The path with its lines ending after a separator or a space where they can, and never with a hyphen added. With
    /// Hebrew, Arabic or the like in it, every name stands by itself, and they follow each other from left to right.
    /// Only to draw: it holds characters that don't show.
    static func drawn(_ path: String) -> String {
        let mixed = hasRightToLeft(path)
        var out = ""
        var name = String.UnicodeScalarView()
        func endName() {
            guard !name.isEmpty else { return }
            out += Self.name(String(name), isolated: mixed) { s in
                s.map { $0 == " " ? " " : "\($0)\(VisibleText.joiner)" }.joined()
            }
            name = String.UnicodeScalarView()
        }
        for s in path.unicodeScalars {
            if s == "/" || s == "\\" {
                endName()
                out += "\(s)\u{200B}"
            } else {
                name.append(s)
            }
        }
        endName()
        return mixed ? ltr + out + end : out
    }

    /// A folder's, model's or session's name, by itself or inside a sentence.
    static func name(_ name: String) -> String {
        Self.name(name, isolated: hasRightToLeft(name)) { $0 }
    }

    private static func name(_ name: String, isolated: Bool, _ draw: (String) -> String) -> String {
        let text = VisibleText(name).pieces.map { piece in
            switch piece {
            case .plain(let s): return draw(s)
            // A name has no lines.
            case .lineEnd: return code("⟨U+000A⟩")
            default: return code(VisibleText.drawn(piece))
            }
        }.joined()
        func code(_ s: String) -> String { isolated ? ltr + draw(s) + end : draw(s) }
        return isolated ? auto + text + end : text
    }

    /// The blocks whose letters are read from right to left.
    private static func hasRightToLeft(_ text: String) -> Bool {
        text.unicodeScalars.contains { s in
            switch s.value {
            case 0x0590...0x08FF, 0xFB1D...0xFDFF, 0xFE70...0xFEFE, 0x10800...0x10FFF, 0x1E800...0x1EFFF: true
            default: false
            }
        }
    }
}
