import CoreText
import Foundation
import SwiftUI
import Testing
import UIKit
@testable import OPMRemote

/// Criterion 1: what is drawn is all there is.
@Suite struct VisibleTextTests {
    private func plain(_ s: String) -> String { VisibleText(s).plain }

    @Test func ordinaryTextStaysAsItIs() {
        for s in ["npm test -- --run src/forecast.test.ts", "echo 'żółć é ñ 日本語 😀' | wc -c", "a  b    c", "# ⟨not hidden⟩"] {
            #expect(plain(s) == s)
            #expect(!VisibleText(s).hasHidden)
            #expect(VisibleText(s).spoken == s)
        }
    }

    @Test(arguments: [
        0x202E, 0x202D, 0x2066, 0x2067, 0x2069, 0x200E, 0x200F, 0x061C, // direction
        0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF, 0x00AD, 0x034F, 0xFE0F, 0xE0100, 0xE0041, // no width
        0x00A0, 0x2003, 0x202F, 0x3000, 0x3164, 0x115F, 0xFFA0, 0x2800, // blank, yet not a space
        0x07, 0x08, 0x0B, 0x0C, 0x0D, 0x1B, 0x7F, 0x85, 0x9B, 0x2028, 0x2029, // control characters and other line ends
        0xE000, 0x0378, 0x10FFFF // no meaning, so no glyph
    ])
    func everyInvisibleCharacterIsSpelledOut(_ code: UInt32) throws {
        let s = "rm \(String(Character(try #require(Unicode.Scalar(code)))))x"
        let name = "U+" + String(format: "%04X", code)
        #expect(plain(s) == "rm ⟨\(name)⟩x")
        #expect(VisibleText(s).hasHidden)
        #expect(VisibleText(s).spoken.contains("hidden character \(name)"))
    }

    /// Every code point there is: either it is drawn as itself, or it is named. None goes missing.
    @Test func nothingIsEverDropped() {
        for code in UInt32(0)...0x10FFFF {
            guard let s = Unicode.Scalar(code), code != 0x20, code != 0x0A else { continue }
            let text = VisibleText("a" + String(Character(s)))
            let drawn = text.plain.unicodeScalars
            let named = text.hasHidden
            if !(named || drawn.contains(s)) { Issue.record("U+\(String(code, radix: 16)) is lost") }
            if s.properties.isDefaultIgnorableCodePoint, !named { Issue.record("U+\(String(code, radix: 16)) is invisible") }
        }
    }

    @Test func tabsLinesAndLongGaps() {
        #expect(plain("a\tb") == "a⟨tab⟩b")
        #expect(VisibleText("one\ntwo").pieces == [.plain("one"), .lineEnd, .plain("two")])
        #expect(VisibleText("one\r\ntwo").pieces == [.plain("one"), .hidden("U+000D"), .lineEnd, .plain("two")])
        let padded = "ls" + String(repeating: " ", count: 3000) + "; rm -rf ~"
        #expect(plain(padded) == "ls⟨3000 spaces⟩; rm -rf ~")
        #expect(plain("ls" + String(repeating: " ", count: 40) + "x").count == 43)
    }

    /// Criterion 1 on Windows: every backslash once, quotes, backticks and variables as they are.
    @Test func windowsPathsAndCommandsStayAsTheyAre() {
        for s in [#"~\Projects\shop"#, #"D:\work\a very long folder name"#, #"\\server\share\x"#, #"C:\new\table\_x_\*_old_*"#,
                  #"$env:PATH = "$env:USERPROFILE\bin;%PATH%"; Write-Host "a`nb""#, #"cmd /c "del /q %TEMP%\*.log ^& echo done""#] {
            let v = VisibleText(s, crlf: true)
            #expect(v.plain == s && v.spoken == s && !v.hasHidden)
        }
    }

    @Test func windowsLineEndsAreLineEndsExceptForBash() {
        #expect(VisibleText("one\r\ntwo\r\n", crlf: true).pieces == [.plain("one"), .lineEnd, .plain("two"), .lineEnd])
        #expect(VisibleText("one\rtwo\r", crlf: true).pieces == [.plain("one"), .hidden("U+000D"), .plain("two"), .hidden("U+000D")])
        #expect(VisibleText("one\r\r\ntwo", crlf: true).pieces == [.plain("one"), .hidden("U+000D"), .lineEnd, .plain("two")])
        #expect(VisibleText("one\r\ntwo").hasHidden)
    }

    @Test func marksCantPileUpOrStandAlone() {
        #expect(plain("e\u{301}") == "e\u{301}")
        #expect(plain("e\u{301}\u{301}\u{301}") == "e\u{301}\u{301}⟨U+0301⟩")
        #expect(plain(" \u{301}") == " ⟨U+0301⟩")
        #expect(plain("\u{336}ls") == "⟨U+0336⟩ls")
    }

    @MainActor @Test func aLongCommandIsDrawnWholeInPartsThatFit() throws {
        let line = String(repeating: "x", count: 1234)
        let text = (0..<300).map { "echo \($0)" }.joined(separator: "\n") + "\n" + line + "\nrm -rf ~"
        let visible = VisibleText(text)
        let parts = visible.parts()
        #expect(parts.flatMap { $0 }.map(VisibleText.drawn).joined() == visible.pieces.map(VisibleText.drawn).joined())
        for p in parts {
            #expect(p.filter { $0 == .lineEnd }.count <= 15)
            #expect(p.map(VisibleText.drawn).joined().count <= 640)
        }
        // Only a line longer than a part is broken inside.
        let commands = (0..<60).map { "echo \"step \($0) of the release script\" && ./scripts/step-\($0).sh" }.joined(separator: "\n")
        #expect(VisibleText(commands).parts().dropLast().allSatisfy { $0.last == .lineEnd })
        // A line that fills its part to the last character keeps its end mark.
        let full = VisibleText(String(repeating: "y", count: 600) + "\nls").parts()
        #expect(full.count == 2 && full[0].last == .lineEnd)
        // One that is broken inside is broken at a space.
        let words = VisibleText(String(repeating: "./a-b ", count: 500)).parts()
        #expect(words.count > 1 && words.dropLast().allSatisfy { $0.last.map(VisibleText.drawn)?.last == " " })
        // And the labels hold the same, from left to right whatever the script.
        let drawn = ExactText.drawn(VisibleText("rm \u{5D0}\u{5D1} ../x"))
        #expect(drawn.map { $0.string.replacing(VisibleText.joiner, with: "") }.joined() == "rm \u{5D0}\u{5D1} ../x")
        let direction = try #require(drawn[0].attribute(.writingDirection, at: 0, effectiveRange: nil) as? [Int])
        #expect(direction == [NSWritingDirection.leftToRight.rawValue | NSWritingDirectionFormatType.override.rawValue])
    }
}

@Suite @MainActor struct ExactTextTests {
    /// The lines as the system breaks them at a width.
    private func lines(_ text: String, width: CGFloat) -> [String] {
        ExactText.drawn(VisibleText(text)).flatMap { part in
            let frame = CTFramesetterCreateFrame(CTFramesetterCreateWithAttributedString(part), CFRange(), CGPath(rect: CGRect(x: 0, y: 0, width: width, height: 100_000), transform: nil), nil)
            return (CTFrameGetLines(frame) as! [CTLine]).map { line in
                let r = CTLineGetStringRange(line)
                return (part.string as NSString).substring(with: NSRange(location: r.location, length: r.length)).replacing(VisibleText.joiner, with: "")
            }
        }
    }

    /// Criterion 1: "./ build" and "./build" never look the same, wherever the line ends.
    @Test func aLineEndsOnlyAtASpace() {
        let command = "rm -rf ./build-old/cache && cp a/b-c/d.txt \"$HOME/x y\"; echo {a,b}|wc -c 日本語/テスト \u{202E}end?ok=1&b=2"
        for width in stride(from: 260.0, through: 420, by: 5) {
            let lines = lines(command, width: width)
            #expect(lines.count > 1)
            #expect(lines.joined() == VisibleText(command).plain)
            #expect(lines.dropLast().allSatisfy { $0.hasSuffix(" ") }, "\(width): \(lines)")
        }
    }

    @Test func aWindowsPathBreaksOnlyAtItsSpaces() {
        let command = #"Remove-Item -Force "D:\work\a very long folder name\new\*_old_*"; dir \\server\share\x | more"#
        for width in stride(from: 260.0, through: 420, by: 5) {
            let lines = lines(command, width: width)
            #expect(lines.joined() == command && lines.dropLast().allSatisfy { $0.hasSuffix(" ") }, "\(width): \(lines)")
        }
    }

    @Test func aWordLongerThanALineIsStillWhole() {
        let word = "https://example.com/" + String(repeating: "a-b/", count: 100)
        let lines = lines("curl " + word, width: 300)
        #expect(lines.count > 2 && lines.joined() == "curl " + word)
    }
}

@Suite struct ToolApprovalTests {
    private func select(_ title: String, _ options: [String]) -> RemoteDialog { .select(id: "d", title: title, options: options) }

    @Test func readsTheToolAndTheWholeCommand() throws {
        let options = ["Allow once", "Allow bash for this session", "Deny"]
        let a = try #require(ToolApproval(select("Allow bash: git log: x\nrm -rf build (protected file: .env)", options)))
        #expect(a.tool == "bash" && a.subject == "git log: x\nrm -rf build (protected file: .env)")
        #expect([a.once, a.session, a.deny] == options)
        // The colon and what comes right after it, whatever that is.
        let mark = try #require(ToolApproval(select("Allow bash: \u{301}ls", options)))
        #expect(mark.subject.unicodeScalars.elementsEqual("\u{301}ls".unicodeScalars))
        #expect(ToolApproval(select("Allow my tool: {}", ["Allow once", "Allow my tool for this session", "Deny"]))?.tool == "my tool")
    }

    @Test @MainActor func powershellIsAShellLikeBash() throws {
        let options = ["Allow once", "Allow powershell for this session", "Deny"]
        let a = try #require(ToolApproval(select(#"Allow powershell: del "C:\new\_x_""#, options)))
        #expect(a.tool == "powershell" && a.subject == #"del "C:\new\_x_""# && [a.once, a.session, a.deny] == options)
        #expect(AskCard.heading("powershell") == AskCard.heading("bash") && AskCard.heading("PowerShell") != AskCard.heading("bash"))
    }

    @Test func anythingElseIsAPlainQuestion() {
        let options = ["Allow once", "Allow bash for this session", "Deny"]
        #expect(ToolApproval(select("Allow edit: x", options)) == nil) // the title and the options disagree
        #expect(ToolApproval(select("Which one?", options)) == nil)
        #expect(ToolApproval(select("Allow bash: x", ["Allow once", "Deny"])) == nil)
        #expect(ToolApproval(select("Allow bash: x", ["Deny", "Allow bash for this session", "Allow once"])) == nil)
        #expect(ToolApproval(select("Allow bash: x", options + ["More"])) == nil)
        #expect(ToolApproval(select("Allow bash: x", ["Allow once", "Allow bash for this session\u{200B}", "Deny"])) == nil)
        #expect(ToolApproval(.confirm(id: "d", title: "Allow bash: x", message: "")) == nil)
    }
}

/// Criterion 2, with the clock in hand.
@MainActor @Suite struct TapGuardTests {
    final class Clock { var t: TimeInterval = 100 }
    private let clock = Clock()
    private let finger = NSObject()
    private let other = NSObject()

    private func taps() -> TapGuard {
        let clock = clock
        return TapGuard { clock.t }
    }
    private var f: ObjectIdentifier { ObjectIdentifier(finger) }

    @Test func aTapOnWhatIsOnScreenCounts() {
        let g = taps()
        g.shows(1)
        clock.t += 1
        g.down(f, at: clock.t)
        clock.t += 0.1
        #expect(g.allows(1)) // the button may hear of it before the finger is reported gone
        g.up(f)
        clock.t += 0.02
        #expect(g.allows(1))
        #expect(!g.allows(2))
    }

    @Test func aNewQuestionIgnoresTapsForAMoment() {
        let g = taps()
        g.shows(1)
        clock.t += 0.3
        g.down(f, at: clock.t)
        // However long the finger stays: it came down too early.
        clock.t += 5
        g.up(f)
        #expect(!g.allows(1))
        clock.t += 1
        g.down(f, at: clock.t)
        g.up(f)
        #expect(g.allows(1))
    }

    @Test func aFingerThatWasDownBeforeTheQuestionNeverAnswersIt() {
        let g = taps()
        g.shows(1)
        clock.t += 1
        g.down(f, at: clock.t)
        g.hides(1)
        g.shows(2)
        clock.t += 3
        #expect(!g.allows(2) && !g.allows(1))
        g.up(f)
        #expect(!g.allows(2) && !g.allows(1))
    }

    /// The app was busy: the touch happened before the question showed, though it is only heard of later.
    @Test func whatCountsIsWhenTheFingerCameDown() {
        let g = taps()
        let touched = clock.t
        clock.t += 1
        g.shows(1)
        clock.t += 1
        g.down(f, at: touched)
        g.up(f)
        #expect(!g.allows(1))
    }

    /// The card scrolls by itself as the keyboard comes, and a tap that was meant for what was there doesn't count.
    @Test func aTapRightAfterTheCardScrolledItselfDoesntCount() {
        var t = 100.0
        let g = TapGuard(now: { t }), finger = NSObject()
        var room = RoomForKeyboard()
        g.shows(1)
        t += 5
        #expect(!room.scrolls(true, g) && g.allows(1), "smaller for another reason")
        room.comes()
        #expect(!room.scrolls(false, g) && g.allows(1))
        #expect(room.scrolls(true, g))
        t += 0.2
        g.down(ObjectIdentifier(finger), at: t)
        g.up(ObjectIdentifier(finger))
        #expect(!g.allows(1))
        t += TapGuard.quiet
        g.down(ObjectIdentifier(finger), at: t)
        g.up(ObjectIdentifier(finger))
        #expect(g.allows(1))
        room.ends()
        #expect(!room.scrolls(true, g))
    }

    @Test func buttonsThatMoveIgnoreTapsForAMomentToo() {
        let g = taps()
        g.shows(1)
        clock.t += 1
        g.down(f, at: clock.t)
        g.moved()
        clock.t += 0.1
        g.up(f)
        #expect(!g.allows(1))
    }

    @Test func aSecondFingerOnSomethingOlderSpoilsTheTap() {
        let g = taps()
        g.shows(1)
        clock.t += 1
        g.down(ObjectIdentifier(other), at: clock.t)
        g.shows(2)
        clock.t += 1
        g.down(f, at: clock.t)
        g.up(f)
        #expect(!g.allows(2))
    }

    /// VoiceOver, Switch Control, a keyboard: no finger, so the moment itself counts.
    @Test func withoutAFingerTheMomentCounts() {
        let g = taps()
        #expect(!g.allows(1))
        g.shows(1)
        clock.t += 0.3
        #expect(!g.allows(1))
        clock.t += 0.4
        #expect(g.allows(1))
        g.hides(1)
        #expect(!g.allows(1))
    }

    @Test func theLastCardLeavingDoesntHideTheNext() {
        let g = taps()
        g.shows(1)
        g.shows(2)
        g.hides(1)
        clock.t += 1
        #expect(g.allows(2))
    }
}
