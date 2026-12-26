import Foundation
import Testing
@testable import OPMRemote

@Suite struct ChangesTests {
    private static func line(_ kind: String, _ n: Int?, _ text: String = "x") -> RemoteDiffLine { .init(kind: kind, n: n, text: text) }

    private static func file(_ lines: [RemoteDiffLine], path: String = "a.ts") -> Changes.File {
        Changes.File(RemoteFileChange(path: path, added: 0, removed: 0, edits: [.init(item: "i", lines: lines)], cut: nil))
    }

    private static func drawn(_ f: Changes.File) -> [String] {
        f.pieces.flatMap(\.lines).map { "\($0.kind == .gap ? "gap" : $0.kind == .add ? "+" : $0.kind == .del ? "-" : " ")\($0.n.map(String.init) ?? "")" }
    }

    /// The computer's own numbers, and a gap wherever lines were left out between two places.
    @Test func numbersAreTheComputersAndGapsAreShown() {
        #expect(Self.drawn(Self.file([Self.line("same", 14), Self.line("del", 15), Self.line("add", 15), Self.line("add", 16), Self.line("same", 17),
                                      Self.line("same", 40), Self.line("del", 40), Self.line("add", 41), Self.line("same", 42)]))
                == [" 14", "-15", "+15", "+16", " 17", "gap", " 40", "-40", "+41", " 42"])
        // A place that begins with a line taken out.
        #expect(Self.drawn(Self.file([Self.line("del", 1), Self.line("same", 1), Self.line("del", 30), Self.line("same", 29)])) == ["-1", " 1", "gap", "-30", " 29"])
        // Without numbers nothing is made up.
        #expect(Self.drawn(Self.file([Self.line("del", nil), Self.line("add", nil)])) == ["-", "+"])
    }

    @Test func windowsLineEndsAreNoNews() {
        let f = Self.file([Self.line("same", 1, "a\r"), Self.line("del", 2, "b\r"), Self.line("add", 2, "c\r")])
        #expect(f.pieces.flatMap(\.lines).map(\.text) == ["a", "b", "c"])
        // Unless they are what changed.
        let g = Self.file([Self.line("same", 1, "a\r"), Self.line("del", 2, "b\r"), Self.line("add", 2, "b")])
        #expect(g.pieces.flatMap(\.lines).map(\.text) == ["a", "bCR", "b"])
        #expect(g.pieces[0].lines[1].parts == [.text("b"), .hidden("CR")])
    }

    @Test func whatCantBeSeenIsSpelledOut() {
        let texts = ["\tif x", "ab\tc", "a\u{202E}b", "a\u{200B}b", "a\rb", "naïve 漢字 👩‍👩‍👧", ""]
        #expect(Self.file(texts.map { Self.line("add", nil, $0) }).pieces[0].lines.map(\.text)
                == ["    if x", "ab  c", "aU+202Eb", "aU+200Bb", "aU+000Db", "naïve 漢字 👩‍👩‍👧", ""])
        #expect(Changes.File.width("abc") == 3 && Changes.File.width("漢字") == 4)
    }

    /// A file that holds what the app would say is text like any other; only the app's own parts are labels.
    @Test func aFileCantSpeakForTheApp() {
        let texts = ["a⟨U+202E⟩b", "aU+202Eb", "a\u{202E}b", "end… 500 more characters", "500 more characters"]
        let lines = Self.file(texts.map { Self.line("add", 1, $0) }).pieces[0].lines
        #expect(lines.map(\.parts) == [[], [], [.text("a"), .hidden("U+202E"), .text("b")], [], []])
        #expect(lines[1].text == lines[2].text && lines[2].spoken == "a, hidden character U+202E, b")
    }

    @Test func aVeryLongLineIsCutAndSaysSo() {
        let f = Self.file([Self.line("add", 1, String(repeating: "a", count: 100_000))])
        let text = f.pieces[0].lines[0].text
        #expect(text.hasPrefix(String(repeating: "a", count: 2_000) + "98") && text.hasSuffix("more characters"))
        #expect(f.pieces[0].lines[0].parts == [.text(String(repeating: "a", count: 2_000)), .more(98_000)])
        #expect(f.columns == text.count)
    }

    /// More edits leave the pieces that were there as they were, so the page keeps its place.
    @Test func piecesStayTheSameWhenEditsFollow() throws {
        let one = RemoteFileChange.Edit(item: "i-1", lines: (1...100).map { Self.line("add", $0) })
        let two = RemoteFileChange.Edit(item: "i-2", lines: [Self.line("del", 5)])
        let before = Changes([RemoteFileChange(path: "a", added: 100, removed: 0, edits: [one], cut: nil)])
        let after = Changes([RemoteFileChange(path: "a", added: 100, removed: 1, edits: [one, two], cut: true)])
        #expect(before.files[0].pieces.count == 9 && Array(after.files[0].pieces.prefix(9)) == before.files[0].pieces)
        #expect(after.files[0].pieces[9].startsEdit && after.files[0].cut && after.removed == 1)
        #expect(try #require(after.place(of: "i-2")).piece == after.files[0].pieces[9].id)
        #expect(after.place(of: "i-9") == nil)
        #expect(Set(after.files[0].pieces.map(\.id)).count == 10)
    }

    @Test func thousandsOfLinesAreReadyQuickly() {
        let lines = (1...5_000).map { Self.line($0 % 3 == 0 ? "del" : "add", $0, "  const value\($0) = compute(\($0)) // naïve") }
        let files = (0..<10).map { RemoteFileChange(path: "f\($0)", added: 1, removed: 1, edits: [.init(item: "i\($0)", lines: lines)], cut: true) }
        let took = ContinuousClock().measure { #expect(Changes(files).files.count == 10) }
        #expect(took < .seconds(3), "\(took)")
    }

    @Test func theDemosCountsAreItsLines() {
        #expect(DemoData.changes("demo-1").map { [$0.added, $0.removed] } == [[4, 1], [11, 0]])
        #expect(DemoData.changes("demo-5").map { [$0.added, $0.removed] } == [[3, 2]])
        #expect(DemoData.changes("demo-2").map(\.added) == [DemoData.forecast.count, DemoData.forecastTest.count])
    }
}

extension AppModelTests {
    @Test func theChangesOfASession() async throws {
        let m = try await Self.paired().model
        let changes = try await m.changes(in: "s-1")
        #expect(changes.files.map(\.id) == ["src/chill.ts"] && changes.added == 4 && changes.removed == 1)
        try await Self.control("/fail?t=changes")
        await #expect(throws: RemoteError.self) { _ = try await m.changes(in: "s-1") }
        m.suspend()
        await #expect(throws: RemoteError.self) { _ = try await m.changes(in: "s-1") }
    }
}
