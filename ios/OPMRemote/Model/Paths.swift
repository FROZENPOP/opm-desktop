import SwiftUI

extension Text {
    /// Without the hyphen the system puts into a long word at the end of a line: in a path or a command it would read as
    /// one of its characters.
    func withoutHyphens() -> Text { typesettingLanguage(Locale.Language(identifier: "zxx")) }
}

enum Paths {
    /// The path with its lines ending after a separator or a space where they can, and never with a hyphen added. Only
    /// to draw: it holds characters that don't show.
    static func drawn(_ path: String) -> String {
        path.map { c in
            c == "\\" || c == "/" ? "\(c)\u{200B}" : c == " " ? " " : "\(c)\(VisibleText.joiner)"
        }.joined()
    }
}
