import Foundation
import SwiftUI
import Testing
@testable import OPMRemote

@Suite struct BackoffTests {
    @Test func doublesUpToTheCap() {
        let b = Backoff(base: 0.5, max: 15, jitter: 0)
        #expect((1...8).map { b.delay(attempt: $0) } == [0.5, 1, 2, 4, 8, 15, 15, 15])
    }

    @Test func jitterStaysWithinBounds() {
        let b = Backoff(base: 1, max: 10, jitter: 0.2)
        #expect(b.delay(attempt: 1, random: 0) == 0.9)
        #expect(b.delay(attempt: 1, random: 1) == 1.1)
    }
}

@Suite struct MarkdownTests {
    @Test func blocks() {
        let md = """
        # Title
        Some **bold** text
        on two lines.

        - one
        - two
          more of two
        1. first
        2) second

        > quoted

        | a | b |
        |---|:-:|
        | 1 | 2 |
        | 3 |

        ---
        ```swift
        let x = 1
        ```
        """
        #expect(MarkdownBlock.parse(md) == [
            .heading(level: 1, text: "Title"),
            .paragraph("Some **bold** text\non two lines."),
            .list(ordered: false, items: [.init(marker: "•", depth: 0, text: "one"), .init(marker: "•", depth: 0, text: "two\nmore of two"),
                                          .init(marker: "1.", depth: 0, text: "first"), .init(marker: "2.", depth: 0, text: "second")]),
            .quote("quoted"),
            .table(header: ["a", "b"], rows: [["1", "2"], ["3"]]),
            .rule,
            .code(language: "swift", text: "let x = 1")
        ])
    }

    @Test func whileStreaming() {
        // An unclosed fence is code to the end; a heading being typed is still a paragraph.
        #expect(MarkdownBlock.parse("Look:\n```\nlet a") == [.paragraph("Look:"), .code(language: "", text: "let a")])
        #expect(MarkdownBlock.parse("#") == [.paragraph("#")])
        #expect(MarkdownBlock.parse("") == [])
        #expect(MarkdownBlock.parse("  - nested") == [.list(ordered: false, items: [.init(marker: "•", depth: 1, text: "nested")])])
        // Raw HTML stays text.
        #expect(MarkdownBlock.parse("<b>hi</b>") == [.paragraph("<b>hi</b>")])
    }

    @Test func windowsLineEndsMakeNoBlocksOfTheirOwn() {
        let text = "One\r\ntwo\r\n\r\n- `C:\\new`\r\n- b\r\n\r\n```bat\r\ndel x\r\n\r\necho y\r\n```\r\n"
        #expect(MarkdownBlock.parse(text) == MarkdownBlock.parse(text.replacing("\r\n", with: "\n")))
        #expect(MarkdownBlock.parse(text).contains(.code(language: "bat", text: "del x\n\necho y")))
    }

    /// A line may end after a separator or at a space, and nothing that shows is added.
    @Test func aPathIsDrawnAsItIs() {
        for path in [#"C:\Users\owner\a long name\x.y"#, #"\\server\share"#, "~/Projects/notes-site", "Ollama · text and photos"] {
            let drawn = Paths.drawn(path)
            #expect(drawn.replacing("\u{200B}", with: "").replacing(VisibleText.joiner, with: "") == path)
        }
        #expect(Paths.drawn(#"D:\a b"#) == "D\u{2060}:\u{2060}\\\u{200B}a\u{2060} b\u{2060}")
    }

    @Test @MainActor func inlineCodeKeepsEveryBackslash() {
        for path in [#"\\server\share\x"#, #"D:\work\*_old_*\_x_"#, #"C:\.config\new"#] {
            #expect(String(Inline.render("see `\(path)` now").characters) == "see \(path) now")
        }
    }

    @Test @MainActor func linksOpenOnlyForHttpAndHttps() {
        let text = Inline.render("[web](https://example.com) [mail](mailto:a@b.c) [local](file:///etc/passwd) [js](javascript:alert(1)) [plain](http://x.org)")
        let links = text.runs.compactMap(\.link).map(\.absoluteString)
        #expect(links == ["https://example.com", "http://x.org"])
        #expect(String(text.characters).contains("mail"))
    }

    @Test @MainActor func inlineCodeIsMonospaced() {
        let text = Inline.render("call `windChill()` now")
        let code = text.runs.first { $0.inlinePresentationIntent?.contains(.code) == true }
        #expect(code != nil)
        #expect(code?.backgroundColor != nil)
    }
}

@Suite struct RelativeTimeTests {
    @Test func shortForms() {
        let cal = Calendar(identifier: .gregorian)
        let now = cal.date(from: DateComponents(year: 2026, month: 12, day: 24, hour: 15))!
        #expect(RelativeTime.short(now.addingTimeInterval(-20), now: now, calendar: cal) == "now")
        #expect(RelativeTime.short(now.addingTimeInterval(-60), now: now, calendar: cal) == "1m")
        #expect(RelativeTime.short(now.addingTimeInterval(-7_200), now: now, calendar: cal) == "2h")
        #expect(RelativeTime.short(now.addingTimeInterval(-86_400), now: now, calendar: cal) == "Yesterday")
    }
}

@Suite struct SessionGroupingTests {
    private func s(_ id: String, _ folder: String, _ at: Double, title: String? = nil) -> RemoteSession {
        RemoteSession(id: id, title: title ?? id, folder: folder, updatedAt: at, open: false, status: .idle, waiting: 0)
    }

    @Test func foldersByNewestSessionThenSearch() {
        let list = [s("a", "photo", 5), s("b", "weather", 9), s("c", "weather", 1), s("d", "notes", 7, title: "Dark theme")]
        let groups = SessionsView.groups(list, matching: "")
        #expect(groups.map(\.folder) == ["weather", "notes", "photo"])
        #expect(groups[0].sessions.map(\.id) == ["b", "c"])
        #expect(SessionsView.groups(list, matching: "dark").map(\.folder) == ["notes"])
        #expect(SessionsView.groups(list, matching: "WEATHER").first?.sessions.count == 2)
    }

    @Test func whatWaitsForAnAnswerComesFirst() {
        var old = s("c", "weather", 1)
        old.waiting = 1
        let groups = SessionsView.groups([s("a", "photo", 5), s("b", "weather", 2), old], matching: "")
        #expect(groups.map(\.folder) == ["weather", "photo"] && groups[0].sessions.map(\.id) == ["c", "b"])
    }
}

/// WCAG contrast of every text colour on every background it's drawn on, in both appearances.
@Suite struct ContrastTests {
    @Test(arguments: [UIUserInterfaceStyle.light, .dark])
    func textIsReadable(_ style: UIUserInterfaceStyle) {
        let on: [(String, Color, Color)] = [
            ("text on page", Palette.text, Palette.bg), ("text on raised", Palette.text, Palette.raised),
            ("text on code", Palette.text, Palette.bgSunken), ("muted on page", Palette.muted, Palette.bg),
            ("muted on raised", Palette.muted, Palette.raised), ("muted on sunken", Palette.muted, Palette.bgSunken),
            ("accent on page", Palette.accent, Palette.bg), ("accent on raised", Palette.accent, Palette.raised),
            ("on accent", Palette.onAccent, Palette.accent), ("danger on page", Palette.danger, Palette.bg),
            ("attention on page", Palette.attention, Palette.bg), ("attention on raised", Palette.attention, Palette.raised),
            ("attention on code", Palette.attention, Palette.bgSunken)
        ]
        for (name, front, back) in on {
            #expect(contrast(front, back, style) >= 4.5, "\(name)")
        }
    }

    private func contrast(_ a: Color, _ b: Color, _ style: UIUserInterfaceStyle) -> Double {
        let l = [a, b].map { luminance(UIColor($0).resolvedColor(with: UITraitCollection(userInterfaceStyle: style))) }
        return (max(l[0], l[1]) + 0.05) / (min(l[0], l[1]) + 0.05)
    }

    private func luminance(_ c: UIColor) -> Double {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        c.getRed(&r, green: &g, blue: &b, alpha: &a)
        func f(_ v: CGFloat) -> Double { v <= 0.03928 ? Double(v) / 12.92 : pow((Double(v) + 0.055) / 1.055, 2.4) }
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
}

@Suite struct RowTests {
    @Test func outputEndsAtItsLastLine() {
        func shown(_ s: String?) -> String? { RemoteItem.Tool(id: "t", name: "bash", title: "x", state: "done", output: s).shownOutput }
        #expect(shown("one\ntwo\n") == "one\ntwo")
        #expect(shown("one\r\n\r\n") == "one")
        #expect(shown("\n  one\n\ntwo") == "\n  one\n\ntwo") // only the end
        #expect(shown("\r\nName\r\n----\r\nC:\\new\r\r\n\r\n") == "\nName\n----\nC:\\new") // a Windows computer's
        #expect(shown("\n") == nil && shown("") == nil && shown(nil) == nil)
    }

    @MainActor @Test func theThinkingRowGrowsWithTheText() {
        let widths = DynamicTypeSize.allCases.map {
            UIHostingController(rootView: ThinkingRow(text: "x", seconds: 6, streaming: false).dynamicTypeSize($0)).sizeThatFits(in: CGSize(width: 1000, height: 500)).width
        }
        #expect(zip(widths, widths.dropFirst()).allSatisfy { $0 < $1 }, "\(widths)")
    }

    /// The largest square inside the 44-point circle is 31 points wide.
    @MainActor @Test(arguments: DynamicTypeSize.allCases) func theSendArrowStaysInItsCircle(_ size: DynamicTypeSize) {
        let arrow = UIHostingController(rootView: SendArrow().dynamicTypeSize(size)).sizeThatFits(in: CGSize(width: 500, height: 500))
        #expect(arrow.width > 8 && arrow.width <= 31 && arrow.height <= 31, "\(arrow)")
    }

    @Test func offlineSaysWhyWhenItIsKnown() {
        #expect(OfflineView.detail(blocked: "Update OPM Remote.", note: "Locked", lastConnected: nil) == "Update OPM Remote.")
        #expect(OfflineView.detail(blocked: nil, note: "Locked", lastConnected: Date()) == "Locked")
        #expect(OfflineView.detail(blocked: nil, note: nil, lastConnected: Date()).contains("Last connected"))
    }
}
