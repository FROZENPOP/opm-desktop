import SwiftUI

/// The block structure of a model's markdown. Built for text that is still arriving: an unclosed code fence is a code
/// block to the end, a half-written table row is still a row. Raw HTML is never rendered: it stays text.
enum MarkdownBlock: Equatable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case list(ordered: Bool, items: [ListItem])
    case code(language: String, text: String)
    case quote(String)
    case table(header: [String], rows: [[String]])
    case rule

    var isCode: Bool {
        if case .code = self { return true }
        return false
    }

    struct ListItem: Equatable {
        var marker: String
        var depth: Int
        var text: String
    }

    /// Without parsing: whether there may be a code block.
    static func hasCode(_ markdown: String) -> Bool { markdown.contains("```") || markdown.contains("~~~") }

    static func parse(_ markdown: String) -> [MarkdownBlock] {
        let lines = markdown.replacing("\r\n", with: "\n").components(separatedBy: "\n")
        var blocks: [MarkdownBlock] = []
        var paragraph: [String] = []
        var i = 0

        func flush() {
            if !paragraph.isEmpty { blocks.append(.paragraph(paragraph.joined(separator: "\n"))) }
            paragraph = []
        }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if let fence = fenceMarker(trimmed) {
                flush()
                let language = String(trimmed.dropFirst(fence.count)).trimmingCharacters(in: .whitespaces)
                var body: [String] = []
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                    body.append(lines[i])
                    i += 1
                }
                blocks.append(.code(language: language, text: body.joined(separator: "\n")))
                i += 1
                continue
            }
            if trimmed.isEmpty {
                flush()
                i += 1
                continue
            }
            if let (level, text) = heading(trimmed) {
                flush()
                blocks.append(.heading(level: level, text: text))
                i += 1
                continue
            }
            if isRule(trimmed) {
                flush()
                blocks.append(.rule)
                i += 1
                continue
            }
            if trimmed.contains("|"), i + 1 < lines.count, isTableSeparator(lines[i + 1]) {
                flush()
                let header = cells(trimmed)
                var rows: [[String]] = []
                i += 2
                while i < lines.count, lines[i].contains("|"), !lines[i].trimmingCharacters(in: .whitespaces).isEmpty {
                    rows.append(cells(lines[i].trimmingCharacters(in: .whitespaces)))
                    i += 1
                }
                blocks.append(.table(header: header, rows: rows))
                continue
            }
            if listItem(line) != nil {
                flush()
                var items: [ListItem] = []
                let ordered = listItem(line)?.ordered ?? false
                while i < lines.count {
                    if let item = listItem(lines[i]) {
                        items.append(ListItem(marker: item.marker, depth: item.depth, text: item.text))
                    } else if !lines[i].trimmingCharacters(in: .whitespaces).isEmpty, lines[i].hasPrefix("  "), !items.isEmpty {
                        items[items.count - 1].text += "\n" + lines[i].trimmingCharacters(in: .whitespaces)
                    } else {
                        break
                    }
                    i += 1
                }
                blocks.append(.list(ordered: ordered, items: items))
                continue
            }
            if trimmed.hasPrefix(">") {
                flush()
                var quote: [String] = []
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(">") {
                    quote.append(String(lines[i].trimmingCharacters(in: .whitespaces).dropFirst()).trimmingCharacters(in: .whitespaces))
                    i += 1
                }
                blocks.append(.quote(quote.joined(separator: "\n")))
                continue
            }
            paragraph.append(line)
            i += 1
        }
        flush()
        return blocks
    }

    private static func fenceMarker(_ s: String) -> String? {
        if s.hasPrefix("```") { return "```" }
        if s.hasPrefix("~~~") { return "~~~" }
        return nil
    }

    private static func heading(_ s: String) -> (Int, String)? {
        let hashes = s.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes), s.count > hashes, s[s.index(s.startIndex, offsetBy: hashes)] == " " else { return nil }
        return (hashes, String(s.dropFirst(hashes + 1)).trimmingCharacters(in: .whitespaces))
    }

    private static func isRule(_ s: String) -> Bool {
        let compact = s.replacingOccurrences(of: " ", with: "")
        guard compact.count >= 3, let c = compact.first, "-*_".contains(c) else { return false }
        return compact.allSatisfy { $0 == c }
    }

    private static func isTableSeparator(_ line: String) -> Bool {
        let s = line.trimmingCharacters(in: .whitespaces)
        guard s.contains("-"), s.contains("|") || s.hasPrefix("-") else { return false }
        return s.allSatisfy { "|-: ".contains($0) }
    }

    private static func cells(_ row: String) -> [String] {
        var s = Substring(row)
        if s.hasPrefix("|") { s = s.dropFirst() }
        if s.hasSuffix("|") { s = s.dropLast() }
        return s.split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
    }

    private static func listItem(_ line: String) -> (ordered: Bool, marker: String, depth: Int, text: String)? {
        let indent = line.prefix { $0 == " " }.count
        let rest = line.dropFirst(indent)
        if let first = rest.first, "-*+".contains(first), rest.dropFirst().first == " " {
            return (false, "•", indent / 2, String(rest.dropFirst(2)))
        }
        let digits = rest.prefix { $0.isNumber }
        guard !digits.isEmpty, digits.count <= 9 else { return nil }
        let after = rest.dropFirst(digits.count)
        guard let p = after.first, p == "." || p == ")", after.dropFirst().first == " " else { return nil }
        return (true, "\(digits).", indent / 2, String(after.dropFirst(2)))
    }
}

enum Inline {
    /// Bold, italics, links and inline code. Links that aren't http or https become plain text.
    static func render(_ text: String, codeFont: Font = .system(.callout, design: .monospaced)) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace,
                                                              failurePolicy: .returnPartiallyParsedIfPossible)
        var out = (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
        for run in out.runs {
            if let intent = run.inlinePresentationIntent, intent.contains(.code) {
                out[run.range].font = codeFont
                out[run.range].backgroundColor = Palette.bgSunken
            }
            if let url = run.link {
                if ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                    out[run.range].foregroundColor = Palette.accent
                    out[run.range].underlineStyle = .single
                } else {
                    out[run.range].link = nil
                }
            }
        }
        return out
    }
}

/// Marks inline code, for `ChipRenderer` to draw its chip behind.
struct CodeChip: TextAttribute {}

/// Draws a rounded chip behind each piece of inline code, one per line it runs over. An attributed string's own
/// background colour has square corners and no margin.
struct ChipRenderer: TextRenderer {
    static let margin: CGFloat = 5

    var displayPadding: EdgeInsets { EdgeInsets(top: 0, leading: Self.margin, bottom: 0, trailing: Self.margin) }

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        for line in layout {
            var chip: CGRect?
            func close() {
                guard let rect = chip else { return }
                // The margin after it is already in the text (`Inline.text`).
                let drawn = CGRect(x: rect.minX - Self.margin, y: rect.minY - 1, width: rect.width + Self.margin, height: rect.height + 2)
                context.fill(Path(roundedRect: drawn, cornerRadius: 5), with: .color(Palette.bgSunken))
                chip = nil
            }
            for run in line {
                if run[CodeChip.self] != nil {
                    let rect = run.typographicBounds.rect
                    chip = chip?.union(rect) ?? rect
                } else {
                    close()
                }
            }
            close()
        }
        for line in layout { context.draw(line) }
    }
}

extension Inline {
    /// The string as text, its inline code in chips.
    @ViewBuilder
    static func text(_ string: AttributedString) -> some View {
        if string.runs.contains(where: { isCode($0.inlinePresentationIntent) }) {
            chipped(string).textRenderer(ChipRenderer())
        } else {
            Text(string).withoutHyphens()
        }
    }

    private static func isCode(_ intent: InlinePresentationIntent?) -> Bool { intent?.contains(.code) ?? false }

    private static func chipped(_ string: AttributedString) -> Text {
        var pieces: [Text] = []
        let runs = Array(string.runs[\.inlinePresentationIntent])
        for (i, (intent, range)) in runs.enumerated() {
            var piece = AttributedString(string[range])
            // Room for the chip's margins: after the character before it, and after its own last one.
            if isCode(intent) || (i + 1 < runs.count && isCode(runs[i + 1].0)) {
                let last = piece.index(beforeCharacter: piece.endIndex)
                piece[last...].kern = ChipRenderer.margin
            }
            piece.backgroundColor = nil // the chip is it
            let text = Text(piece).withoutHyphens()
            pieces.append(isCode(intent) ? text.customAttribute(CodeChip()) : text)
        }
        // Joined in halves, so that many pieces don't nest deeply.
        func join(_ part: ArraySlice<Text>) -> Text {
            guard part.count > 1 else { return part.first ?? Text(verbatim: "") }
            let middle = part.startIndex + part.count / 2
            return Text("\(join(part[..<middle]))\(join(part[middle...]))")
        }
        return join(pieces[...])
    }
}

/// A model's markdown as native text. Equatable, so only the streaming message redraws while text arrives.
struct MarkdownView: View, Equatable {
    var markdown: String
    /// The streaming cursor at the end.
    var cursor = false
    /// A long press on anything but code copies all of it, as it was written.
    var copies = false
    /// A long one is drawn only where the reader is. For a page of its own: in the conversation the message is the row.
    var lazy = false
    @State private var whole = BlockView.Whole()

    static func == (a: Self, b: Self) -> Bool { a.markdown == b.markdown && a.cursor == b.cursor && a.copies == b.copies && a.lazy == b.lazy }

    var body: some View {
        let blocks = MarkdownBlock.parse(markdown)
        if lazy, blocks.count > 40 {
            LazyVStack(alignment: .leading, spacing: 10) { content(blocks) }
        } else {
            VStack(alignment: .leading, spacing: 10) { content(blocks) }
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private func content(_ blocks: [MarkdownBlock]) -> some View {
        let _ = whole.text = markdown
        ForEach(Array(blocks.enumerated()), id: \.offset) { i, block in
            BlockView(block: block, cursor: cursor && i == blocks.count - 1, whole: copies ? whole : nil).equatable()
        }
        if blocks.isEmpty && cursor {
            Text(BlockView.cursorText).accessibilityHidden(true)
        }
    }
}

/// One block of a message. Equatable, so that a word more at the end of a very long answer draws only the last one again.
private struct BlockView: View, Equatable {
    /// The message as it was written, for copying.
    final class Whole { var text = "" }

    let block: MarkdownBlock
    /// The streaming cursor is behind it.
    let cursor: Bool
    /// Copied by a long press, if at all.
    let whole: Whole?

    static func == (a: Self, b: Self) -> Bool { a.cursor == b.cursor && a.whole === b.whole && a.block == b.block }

    var body: some View {
        if let whole, !block.isCode {
            drawn.modifier(Copyable(text: whole.text, spoken: false))
        } else {
            drawn
        }
    }

    static var cursorText: AttributedString {
        var c = AttributedString("▍")
        c.foregroundColor = Palette.accent
        return c
    }

    /// The text, with the cursor behind it if this is where text arrives. The cursor is only for the eye.
    @ViewBuilder
    private func written(_ text: AttributedString, _ last: Bool = true) -> some View {
        if cursor && last {
            Inline.text(text + AttributedString(" ") + Self.cursorText).accessibilityLabel(Text(text))
        } else {
            Inline.text(text)
        }
    }

    @ViewBuilder
    private var drawn: some View {
        switch block {
        case let .heading(level, text):
            written(Inline.render(text))
                .font(level == 1 ? .title2.bold() : level == 2 ? .title3.bold() : .headline)
                .foregroundStyle(Palette.text)
                .accessibilityAddTraits(.isHeader)
                .padding(.top, 4)
        case .paragraph(let text):
            written(Inline.render(text))
                .font(.body)
                .foregroundStyle(Palette.text)
                .prose()
        case let .list(_, items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { j, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(item.marker)
                            .foregroundStyle(Palette.muted)
                            .monospacedDigit()
                        written(Inline.render(item.text), j == items.count - 1)
                            .foregroundStyle(Palette.text)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.leading, CGFloat(item.depth) * 18)
                    .accessibilityElement(children: .combine)
                }
            }
            .font(.body)
            .prose()
        case let .code(language, text):
            CodeBlock(language: language, text: text)
        case .quote(let text):
            written(Inline.render(text))
                .font(.body)
                .prose()
                .foregroundStyle(Palette.muted)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(Palette.border).frame(width: 3) }
        case let .table(header, rows):
            TableBlock(header: header, rows: rows)
        case .rule:
            Rectangle().fill(Palette.border).frame(height: 1)
                .accessibilityHidden(true)
        }
    }
}

/// Code scrolls sideways rather than wrapping, like the desktop.
struct CodeBlock: View {
    var language: String
    var text: String

    var body: some View {
        ScrollView(.horizontal) {
            Text(text.isEmpty ? " " : text)
                .font(.code)
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: true, vertical: false)
                .padding(EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: Metrics.target + 4))
                .textSelection(.enabled)
        }
        .scrollIndicators(.visible)
        .background(Palette.bgSunken, in: RoundedRectangle(cornerRadius: Metrics.radius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.border))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(language.isEmpty ? String(localized: "Code") : String(localized: "\(language) code"))
        .accessibilityValue(text)
        .overlay(alignment: .topTrailing) {
            CopyButton(text: text) { copied in
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .font(.system(size: 14))
                    .foregroundStyle(copied ? Palette.connected : Palette.muted)
                    .frame(width: 32, height: 32)
                    .background(Palette.bgSunken, in: RoundedRectangle(cornerRadius: Metrics.radius)) // long lines pass under it
                    .frame(width: Metrics.target, height: Metrics.target)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Copy code")
            .accessibilityIdentifier("copyCode")
        }
        .frame(minHeight: Metrics.target)
    }
}

/// Tables stay a grid and scroll sideways when wide.
struct TableBlock: View {
    var header: [String]
    var rows: [[String]]

    var body: some View {
        ScrollView(.horizontal) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                        Inline.text(Inline.render(cell)).font(.subheadline.weight(.semibold)).cellPadding()
                    }
                }
                .background(Palette.bgSunken)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    Divider().gridCellUnsizedAxes(.horizontal)
                    GridRow {
                        ForEach(0..<header.count, id: \.self) { c in
                            Inline.text(Inline.render(c < row.count ? row[c] : "")).font(.subheadline).cellPadding()
                        }
                    }
                }
            }
            .foregroundStyle(Palette.text)
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.border))
            .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
        }
    }
}

private extension View {
    func cellPadding() -> some View {
        padding(.horizontal, 10).padding(.vertical, 6).frame(minWidth: 60, maxWidth: 280, alignment: .leading)
    }
}
