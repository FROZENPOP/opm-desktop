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
}
