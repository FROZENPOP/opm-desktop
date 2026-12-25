import SwiftUI
import UIKit

/// Text drawn exactly as it is, for something a person is about to allow: every character in its order from left to
/// right, whatever script it is in, never hyphenated, and nothing invisible left invisible.
/// A line on the screen ends only at a space, or inside a word that is longer than a whole line. Left to itself, iOS
/// also ends one after "/" or "-", and then "./ build" and "./build" can look the same. Where the text itself starts a
/// new line, a mark says so.
struct ExactText: View {
    let text: VisibleText
    var code = true

    var body: some View {
        // Said whole, as one element. Drawn in parts, since one label can only be so tall.
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(text.parts().enumerated()), id: \.offset) { _, part in
                ExactLabel(pieces: part, code: code)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text.spoken)
        .accessibilityAddTraits(.isStaticText)
    }
}

private struct ExactLabel: UIViewRepresentable {
    let pieces: [VisibleText.Piece]
    let code: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    func makeUIView(context: Context) -> UILabel {
        let label = UILabel()
        label.numberOfLines = 0
        label.isAccessibilityElement = false
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return label
    }

    func updateUIView(_ label: UILabel, context: Context) {
        label.attributedText = Self.attributed(pieces, font: Self.font(code: code, typeSize))
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UILabel, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width < .infinity else { return nil }
        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: size.height)
    }

    static func font(code: Bool, _ size: DynamicTypeSize) -> UIFont {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
        let points = UIFont.preferredFont(forTextStyle: code ? .subheadline : .body, compatibleWith: traits).pointSize
        return code ? .monospacedSystemFont(ofSize: points, weight: .regular) : .systemFont(ofSize: points)
    }

    static func attributed(_ pieces: [VisibleText.Piece], font: UIFont) -> NSAttributedString {
        let out = NSMutableAttributedString()
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byWordWrapping
        paragraph.baseWritingDirection = .leftToRight
        paragraph.alignment = .left
        paragraph.hyphenationFactor = 0
        paragraph.lineSpacing = 3
        let base: [NSAttributedString.Key: Any] = [
            .font: font, .foregroundColor: UIColor(Palette.text), .paragraphStyle: paragraph, .ligature: 0,
            // Overridden to left to right, so Hebrew or Arabic letters can't reorder a command either.
            .writingDirection: [NSWritingDirection.leftToRight.rawValue | NSWritingDirectionFormatType.override.rawValue]
        ]
        for piece in pieces {
            var a = base
            switch piece {
            case .plain: break
            case .hidden, .spaces:
                a[.foregroundColor] = UIColor(Palette.attention)
                a[.font] = UIFont(descriptor: font.fontDescriptor.withSymbolicTraits(.traitBold) ?? font.fontDescriptor, size: font.pointSize)
            case .lineEnd: a[.foregroundColor] = UIColor(Palette.muted)
            }
            out.append(NSAttributedString(string: VisibleText.drawn(piece), attributes: a))
        }
        // A part that ends with a line would otherwise draw an empty one after it.
        if out.string.hasSuffix("\n") { out.deleteCharacters(in: NSRange(location: out.length - 1, length: 1)) }
        keepWordsWhole(out)
        return out
    }

    /// Joins the characters between two spaces with U+2060, which has no width and allows no break. One that is in the
    /// text itself is never drawn as such: `VisibleText` spells it out.
    private static func keepWordsWhole(_ text: NSMutableAttributedString) {
        func simple(_ c: Character) -> Bool { c.isASCII && (c.isLetter || c.isNumber) }
        let string = text.string
        var joins: [Int] = []
        var last: Character?
        for i in string.indices {
            let c = string[i]
            if let last, !last.isWhitespace, !c.isWhitespace, !(simple(last) && simple(c)) {
                joins.append(i.utf16Offset(in: string))
            }
            last = c
        }
        for at in joins.reversed() {
            text.insert(NSAttributedString(string: VisibleText.joiner, attributes: text.attributes(at: at - 1, effectiveRange: nil)), at: at)
        }
    }
}

#if DEBUG
extension ExactText {
    /// What the labels draw, for tests.
    static func drawn(_ text: VisibleText) -> [NSAttributedString] {
        text.parts().map { ExactLabel.attributed($0, font: .systemFont(ofSize: 15)) }
    }
}
#endif
