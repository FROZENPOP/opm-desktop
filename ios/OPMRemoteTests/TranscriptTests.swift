import SwiftUI
import Testing
import UIKit
@testable import OPMRemote

/// The conversation's own scroll view, in a window: whatever happens, the reader's place holds and no part of the page
/// is empty.
@MainActor @Suite(.serialized) struct TranscriptTests {
    /// A page with a conversation of its own, and hands to scroll it.
    @MainActor
    final class Page {
        let store = ConversationStore(session: "s")
        let place = TranscriptPlace()
        let window: UIWindow
        let page: TranscriptController
        private let model = AppModel(), photos = PhotoPages()
        private(set) var older = 0
        private var seq = 0, epoch = 0
        var writing = false

        var scroll: TranscriptScroll { page.scroll }

        init(_ items: [RemoteItem], more: Bool = false, size: CGSize = CGSize(width: 393, height: 600)) throws {
            let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            window = UIWindow(windowScene: scene)
            page = TranscriptController(place)
            start(items, more: more)
            window.frame = CGRect(origin: .zero, size: size)
            window.rootViewController = page
            window.isHidden = false
            show()
        }

        func close() { window.isHidden = true; window.rootViewController = nil }

        /// Another conversation under the same id.
        func start(_ items: [RemoteItem], more: Bool = false) {
            epoch += 1
            seq = 0
            store.apply(Snapshot(session: "s", epoch: "e\(epoch)", seq: 0,
                                 state: RemoteState(title: "T", folder: "f", status: .idle, model: nil, contextUsed: nil, tokensPerSecond: nil, queue: .empty),
                                 items: items, more: more, dialogs: []))
        }

        func happens(_ ops: [RemoteOp]) {
            seq += 1
            #expect(store.apply(Update(session: "s", epoch: "e\(epoch)", seq: seq, ops: ops)) == .applied)
        }

        /// What SwiftUI does after a change, and the layout before the next frame.
        func show() {
            scroll.show(Transcript(place: place, model: model, photos: photos, store: store, rows: store.rows, writing: writing, waiting: nil,
                                   sides: EdgeInsets(), more: store.more, olderProblem: store.olderProblem, loadOlder: { [weak self] in self?.older += 1 }))
            settle()
        }

        /// SwiftUI takes up what changed in a row in the next turn of the run loop, before the next frame.
        func settle() {
            window.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.001))
            window.layoutIfNeeded()
        }

        var offset: CGFloat { scroll.contentOffset.y }
        var end: CGFloat { max(0, scroll.contentSize.height - scroll.bounds.height) }

        func scrolls(by y: CGFloat) {
            scroll.contentOffset.y = min(max(0, offset + y), end)
            settle()
        }

        /// The rows on the page, and where they begin.
        var seen: [TranscriptPart: CGFloat] {
            Dictionary(uniqueKeysWithValues: scroll.drawn.filter { $0.frame.maxY > offset && $0.frame.minY < offset + scroll.bounds.height }.map { ($0.part, $0.frame.minY - offset) })
        }

        /// Every row that belongs on the page is on it, in its order, as high as it is, with nothing but the room between
        /// rows between them.
        func check(_ what: String) {
            let drawn = scroll.drawn, top = offset, bottom = offset + scroll.bounds.height
            var parts: [TranscriptPart] = store.rows.map { .row($0.id) }
            if store.more { parts.insert(.older, at: 0) }
            let on = drawn.filter { $0.frame.maxY > top && $0.frame.minY < bottom }
            guard let first = on.first, let last = on.last else {
                #expect(parts.isEmpty, "\(what): an empty page, at \(top) of \(scroll.contentSize.height)")
                return
            }
            let from = parts.firstIndex(of: first.part) ?? -1
            #expect(Array(parts.dropFirst(from).prefix(on.count)) == on.map(\.part), "\(what): their order")
            #expect(from == 0 || first.frame.minY <= top + 15, "\(what): nothing at the top")
            #expect(last.part == parts.last || last.frame.maxY >= bottom - 15, "\(what): nothing at the bottom")
            for (a, b) in zip(on, on.dropFirst()) {
                let gap = b.frame.minY - a.frame.maxY
                #expect(abs(gap - 14) < 0.1 || abs(gap) < 0.1, "\(what): \(gap) between two rows")
            }
            for r in on { #expect(abs(r.host.height - r.frame.height) < 0.1, "\(what): \(r.part) is \(r.host.height) high in \(r.frame.height)") }
        }
    }

    static func text(_ id: String, _ words: Int) -> RemoteItem { .text(id: id, markdown: (0..<max(1, words)).map { "word\($0)" }.joined(separator: " ")) }

    /// Mostly short ones, some of several screens.
    static func item(_ id: String, _ g: inout some RandomNumberGenerator) -> RemoteItem {
        switch Int.random(in: 0..<20, using: &g) {
        case 0: text(id, Int.random(in: 300...900, using: &g))
        case 1: .text(id: id, markdown: "Look:\n\n```ts\n" + (0..<Int.random(in: 2...80, using: &g)).map { "const line\($0) = \($0)" }.joined(separator: "\n") + "\n```")
        case 2...5: .user(id: id, text: String(repeating: "question ", count: Int.random(in: 1...30, using: &g)), images: [])
        case 6: .thinking(id: id, text: String(repeating: "thought ", count: 200), seconds: 3)
        case 7...11: .tool(.init(id: id, name: "bash", title: "npm test", state: "done", output: "one\ntwo\nthree"))
        default: text(id, Int.random(in: 1...25, using: &g))
        }
    }

    @Test(arguments: [1, 2, 7, 40, 200, 4000]) func opensAtTheEnd(_ n: Int) throws {
        var g = SystemRandomNumberGenerator()
        let p = try Page((0..<n).map { Self.item("i\($0)", &g) })
        defer { p.close() }
        p.check("\(n) rows")
        #expect(abs(p.offset - p.end) < 0.5)
        #expect(p.scroll.drawn.last?.part == .row("i\(n - 1)"))
        #expect(p.scroll.drawn.count < 45, "only those near the page: \(p.scroll.drawn.count)")
    }

    /// A row has its new height, and the page its new place, in the same frame as the words.
    @Test func wordsAndTheirRoomComeTogether() throws {
        let p = try Page([Self.text("a", 900), Self.text("b", 3)])
        defer { p.close() }
        p.writing = true
        p.show()
        for i in 0..<120 {
            p.happens([.append(id: "b", text: " more words\(i)")])
            p.settle()
            p.check("word \(i)")
            #expect(abs(p.offset - p.end) < 0.5, "word \(i)")
        }
    }

    @Test func aReaderStays() throws {
        var g = SystemRandomNumberGenerator()
        let p = try Page((0..<300).map { Self.item("i\($0)", &g) }, more: true)
        defer { p.close() }
        p.scrolls(by: -3000)
        #expect(!p.scroll.isAtEnd)
        let before = p.seen
        func stays(_ what: String) {
            p.check(what)
            let now = p.seen
            for (part, y) in before { #expect(abs((now[part] ?? -9999) - y) < 0.5, "\(what): \(part)") }
        }
        for i in 0..<20 { p.happens([.append(id: "i299", text: " and more")]); p.settle(); stays("text, \(i)") }
        p.happens((0..<200).map { .put(Self.item("n\($0)", &g)) })
        p.show()
        stays("rows at the end")
        p.store.prepend((0..<100).map { Self.item("o\($0)", &g) }, more: true)
        p.show()
        stays("an older page")
        p.window.frame.size.height = 300
        p.settle()
        #expect(before.filter { $0.value < 280 }.allSatisfy { abs((p.seen[$0.key] ?? -9999) - $0.value) < 0.5 }, "the keyboard")
    }

    /// VoiceOver goes from one element to the next, and the page follows it: past every row, in order, down and back up.
    @Test func voiceOverReachesEveryRow() throws {
        var g = Seeded(7)
        let n = 400
        let p = try Page((0..<n).map { Self.item("i\($0)", &g) })
        defer { p.close() }
        func focus(_ view: UIView) {
            let element = UIAccessibilityElement(accessibilityContainer: view)
            element.accessibilityFrame = view.convert(view.bounds, to: nil)
            NotificationCenter.default.post(name: UIAccessibility.elementFocusedNotification, object: nil, userInfo: [UIAccessibility.focusedElementUserInfoKey: element])
            p.settle()
        }
        func part(_ view: UIView) -> TranscriptPart? { p.scroll.drawn.first { $0.host.view === view }?.part }
        for step in [-1, 1] {
            var at = step < 0 ? n - 1 : 0
            var view = try #require(p.scroll.drawn.first { $0.part == .row("i\(at)") }?.host.view)
            focus(view)
            while (0..<n).contains(at + step) {
                let all = (p.scroll.accessibilityElements ?? []).compactMap { $0 as? UIView }
                let i = try #require(all.firstIndex(of: view)), next = i + step
                guard all.indices.contains(next) else { Issue.record("nothing after row \(at)"); return }
                view = all[next]
                at += step
                try #require(part(view) == .row("i\(at)"))
                focus(view)
                try #require(p.seen[.row("i\(at)")] != nil, "row \(at) is on the page")
            }
        }
    }

    /// Three fingers under VoiceOver, or the arrows of a keyboard: the system moves the page by its height, gliding, past
    /// everything that was drawn, and nothing is skipped or missing.
    @Test func scrollsByPagesOnItsOwn() throws {
        var g = Seeded(5)
        let p = try Page((0..<60).map { Self.item("i\($0)", &g) })
        defer { p.close() }
        for (up, row) in [(true, "i0"), (false, "i59")] {
            for _ in 0..<200 where up ? p.offset > 0.5 : p.offset < p.end - 0.5 {
                let from = p.offset, to = min(max(0, from + (up ? -1 : 1) * p.scroll.bounds.height), p.end)
                let first = p.scroll.drawn.first { $0.frame.maxY > from }!, on = first.frame.minY - from
                p.scroll.setContentOffset(CGPoint(x: 0, y: to), animated: true)
                for _ in 0..<100 { RunLoop.main.run(until: Date().addingTimeInterval(0.01)); p.window.layoutIfNeeded(); if p.scroll.layer.animationKeys() == nil, abs(p.offset - to) < 1 { break } }
                p.settle()
                p.check("by pages")
                if let now = p.seen[first.part] { try #require(abs(abs(now - on) - abs(to - from)) < 40, "it went by \(now - on), not \(from - to)") }
                try #require(p.offset != from, "it moves, at \(from)")
            }
            #expect(p.seen[.row(row)] != nil)
        }
    }

    /// What VoiceOver reads is still there, and still the same element, when a row above it gets higher or lower.
    @Test func voiceOverStaysWhereItIs() throws {
        let p = try Page((0..<120).map { Self.text("i\($0)", 12) })
        defer { p.close() }
        p.scrolls(by: -900)
        let on = p.seen.sorted { $0.value < $1.value }.map(\.key)
        let read = on[3], above = on[1]
        let view = try #require(p.scroll.drawn.first { $0.part == read }?.host.view)
        guard case .row(let id) = above else { return }
        for words in [40, 3, 200, 12] {
            p.happens([.put(Self.text(id, words))])
            p.show()
            #expect(p.scroll.drawn.first { $0.part == read }?.host.view === view)
            #expect((p.scroll.accessibilityElements ?? []).contains { $0 as? UIView === view } || p.seen[read] == nil)
            p.check("\(words) words above")
        }
        #expect(p.seen[read] != nil)
    }

    /// A tap on the status bar shows the beginning, and only someone who wants movement sees the way there.
    @Test func toTheBeginningAndTheEnd() throws {
        var g = Seeded(9)
        let p = try Page((0..<300).map { Self.item("i\($0)", &g) })
        defer { p.close() }
        #expect(!p.scroll.scrollViewShouldScrollToTop(p.scroll))
        p.settle()
        #expect(p.offset == 0)
        #expect(p.seen[.row("i0")] != nil)
        #expect(!p.scroll.isFollowing)
        p.check("the beginning")
        p.scroll.layer.removeAllAnimations()
        p.place.toEnd()
        #expect(p.scroll.layer.animationKeys()?.contains("slide") != true)
        p.settle()
        #expect(abs(p.offset - p.end) < 0.5)
        p.check("the end")
        _ = p.scroll.scrollViewShouldScrollToTop(p.scroll)
        p.settle()
        p.place.toEnd(slide: true)
        #expect(p.scroll.layer.animationKeys()?.contains("slide") == true)
        p.settle()
        #expect(abs(p.offset - p.end) < 0.5, "the place is right at once, whatever the way shows")
    }

    /// 3,000 rows, up and down: what is far away isn't kept.
    @Test func farRowsAreLetGo() throws {
        func memory() -> Double {
            var info = task_vm_info_data_t(), count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
            _ = withUnsafeMutablePointer(to: &info) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) } }
            return Double(info.phys_footprint) / 1_048_576
        }
        var g = Seeded(11)
        let p = try Page((0..<3000).map { Self.item("i\($0)", &g) })
        defer { p.close() }
        let before = memory()
        var most = 0, highest = before
        for way in [-1.0, 1.0] {
            while way < 0 ? p.offset > 0.5 : p.offset < p.end - 0.5 {
                p.scrolls(by: way * 550)
                most = max(most, p.scroll.hostCount)
                highest = max(highest, memory())
            }
        }
        print("MEMORY 3,000 rows: \(Int(before)) MB opened, \(Int(highest)) MB at most, \(Int(memory())) MB after both ways; \(most) hosts at most")
        #expect(most < 100)
        #expect(highest - before < 150)
        p.check("after both ways")
    }

    /// Whatever happens, in any order.
    @Test(arguments: 1...(ProcessInfo.processInfo.environment["PLAYS"].flatMap(Int.init) ?? 12)) func anythingInAnyOrder(_ seed: Int) throws {
        var g = Seeded(UInt64(seed))
        var next = 0
        func id() -> String { next += 1; return "r\(next)" }
        let p = try Page((0..<Int.random(in: 1...120, using: &g)).map { _ in Self.item(id(), &g) }, more: Bool.random(using: &g))
        defer { p.close() }
        var story: [String] = []
        for _ in 0..<60 {
            let followed = p.scroll.isFollowing, before = p.seen
            // The first message on the page keeps its place, unless it is the thing that changes.
            var holds = true, hold = before.filter { $0.key != .older }.min { $0.value < $1.value }
            let what: String
            switch Int.random(in: 0..<14, using: &g) {
            case 0...2:
                what = "text"
                if let last = p.store.rows.last { p.happens([.append(id: last.id, text: String(repeating: " more", count: Int.random(in: 1...60, using: &g)))]) }
            case 3, 4:
                let n = [1, 1, 3, 30, 150].randomElement(using: &g)!
                what = "\(n) rows at the end"
                p.happens((0..<n).map { _ in .put(Self.item(id(), &g)) })
            case 5:
                what = "an older page"
                p.store.prepend((0..<Int.random(in: 1...100, using: &g)).map { _ in Self.item(id(), &g) }, more: Bool.random(using: &g))
            case 6:
                what = "the page's height"
                p.window.frame.size.height = CGFloat([120, 260, 480, 600].randomElement(using: &g)!)
            case 7:
                what = "the page's width"
                p.window.frame.size.width = CGFloat([320, 393, 852].randomElement(using: &g)!)
                holds = false
            case 8:
                what = "the text's size"
                p.window.traitOverrides.preferredContentSizeCategory = [.large, .extraSmall, .accessibilityExtraExtraExtraLarge].randomElement(using: &g)!
                holds = false
            case 9:
                what = "a row opens or closes"
                let on = p.store.rows.filter { p.seen[.row($0.id)] != nil }
                if let row = on.randomElement(using: &g) { row.open.toggle() }
            case 10:
                what = "a row goes"
                if p.store.rows.count > 1, let row = p.store.rows.randomElement(using: &g) { p.happens([.drop(id: row.id)]); if hold?.key == .row(row.id) { hold = nil } }
            case 11:
                what = "the latest"
                p.scroll.toEnd(slide: false)
                #expect(abs(p.offset - p.end) < 0.5, "to the end")
                holds = false
            default:
                what = "scrolling"
                p.scrolls(by: CGFloat.random(in: -4000...1500, using: &g))
                holds = false
            }
            story.append(what)
            p.show()
            p.check("\(seed): \(story.suffix(4))")
            if p.scroll.isFollowing { #expect(abs(p.offset - p.end) < 0.5, "\(seed): \(story.suffix(4)), at its end") }
            if holds {
                #expect(followed == p.scroll.isFollowing, "\(seed): \(story.suffix(4)), follows")
                // At the very end of what there is, the page can't hold on to a place that is no more.
                if !followed, p.offset > 0.5, p.offset < p.end - 0.5, let hold {
                    #expect(abs((p.seen[hold.key] ?? -9999) - hold.value) < 0.5, "\(seed): \(story.suffix(4)), \(hold.key) moved")
                }
            }
        }
    }

    struct Seeded: RandomNumberGenerator {
        var state: UInt64
        init(_ seed: UInt64) { state = seed &* 0x9E3779B97F4A7C15 | 1 }
        mutating func next() -> UInt64 { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return state }
    }
}
