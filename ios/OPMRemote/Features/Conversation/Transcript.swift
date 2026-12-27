import SwiftUI
import UIKit

/// What stands in the conversation, from the top.
enum TranscriptPart: Hashable {
    /// Older messages are on their way, or could not be had.
    case older
    case row(String)
    /// The computer waits for an answer this phone can't show.
    case waiting
}

/// Where the reader is, and the way to somewhere else.
@MainActor @Observable
final class TranscriptPlace {
    /// Holding on to the end as text arrives; any scrolling by the reader lets go.
    fileprivate(set) var following = true
    fileprivate(set) var atEnd = true
    @ObservationIgnored fileprivate weak var scroll: TranscriptScroll?

    func toEnd(slide: Bool = false) { scroll?.toEnd(slide: slide) }
}

/// The rows of a conversation in a scroll view that draws only those near the screen and never guesses where the reader
/// is. SwiftUI's lazy stack takes the rows it hasn't drawn to be as high as the others; after one very long answer that
/// was screens too much or too little, and the conversation opened in the middle, or went blank.
struct Transcript: UIViewControllerRepresentable {
    let place: TranscriptPlace
    let model: AppModel
    let photos: PhotoPages
    let store: ConversationStore
    let rows: [Row]
    /// The last row is being written.
    let writing: Bool
    /// The computer's words for what it waits for.
    let waiting: String?
    /// What covers the sides of the page, when the phone lies on its side.
    let sides: EdgeInsets
    /// There are older messages, and what went wrong with getting them.
    let more: Bool
    let olderProblem: String?
    /// Called when their row comes into view, and again for the next page if it still is.
    let loadOlder: () -> Void

    func makeUIViewController(context: Context) -> TranscriptController { TranscriptController(place) }

    func updateUIViewController(_ page: TranscriptController, context: Context) {
        page.scroll.show(self, openURL: context.environment.openURL)
    }
}

final class TranscriptController: UIViewController {
    let scroll: TranscriptScroll

    init(_ place: TranscriptPlace) {
        scroll = TranscriptScroll(place)
        super.init(nibName: nil, bundle: nil)
        scroll.page = self
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not from a nib") }

    override func loadView() { view = scroll }
}

/// What one host draws.
struct TranscriptRow: View {
    enum Content {
        case nothing
        case row(Row, store: ConversationStore, edges: ToolEdges, writing: Bool)
        case older(problem: String?, again: @MainActor () -> Void)
        case waiting(String)
    }

    var part: TranscriptPart?
    var content = Content.nothing
    var width: CGFloat = 0
    var sides = EdgeInsets()

    var body: some View {
        inside
            .id(part)
            .frame(width: max(0, width - sides.leading - sides.trailing - 40), alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, 20 + sides.leading)
            .padding(.trailing, 20 + sides.trailing)
            // Until the host has the new height, the row's beginning stays where it is.
            .frame(minHeight: 0, maxHeight: .infinity, alignment: .top)
    }

    @ViewBuilder
    private var inside: some View {
        switch content {
        case .nothing: Color.clear.frame(height: 0)
        case let .row(row, store, edges, writing):
            RowView(row: row, store: store, toolEdges: edges, streaming: writing).frame(maxWidth: .infinity, alignment: .leading)
        case let .older(problem, again):
            if let problem {
                ProblemView(message: problem, retry: again)
            } else {
                // The same room at every text size: it comes and goes above what is being read.
                ProgressView().accessibilityLabel("Loading older messages").frame(maxWidth: .infinity).frame(height: Metrics.target)
            }
        case .waiting(let words):
            Label(words, systemImage: "checkmark.shield")
                .font(.subheadline)
                .foregroundStyle(Palette.attention)
                .frame(maxWidth: .infinity, minHeight: Metrics.target, alignment: .leading)
                .accessibilityIdentifier("waitingApproval")
        }
    }

    /// Whether the other one would draw the same, without a look at what the row itself observes.
    func isSame(_ b: TranscriptRow) -> Bool {
        guard part == b.part, width == b.width, sides == b.sides else { return false }
        switch (content, b.content) {
        case (.nothing, .nothing): return true
        case let (.row(r, s, e, w), .row(r2, s2, e2, w2)): return r === r2 && s === s2 && e == e2 && w == w2
        case let (.older(p, _), .older(p2, _)): return p == p2
        case let (.waiting(w), .waiting(w2)): return w == w2
        default: return false
        }
    }
}

extension EnvironmentValues {
    /// The row is drawn, and the page isn't there yet.
    @Entry var isOffPage = false
}

/// A row on screen, or near it.
final class RowHost: UIHostingController<RowHost.Root> {
    /// What the rows need of the page around them: a host has an environment of its own.
    struct Root: View {
        var row = TranscriptRow()
        let model: AppModel
        let photos: PhotoPages
        let openURL: OpenURLAction?
        var isOffPage = false

        var body: some View {
            let row = row.environment(\.isOffPage, isOffPage).environment(model).environment(photos).tint(Palette.accent)
            if let openURL { row.environment(\.openURL, openURL) } else { row }
        }
    }

    var row: TranscriptRow { rootView.row }
    var resized: () -> Void = {}

    init(_ root: Root) {
        super.init(rootView: root)
        sizingOptions = .preferredContentSize
        safeAreaRegions = []
        view.backgroundColor = .clear
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not from a nib") }

    func draw(_ new: TranscriptRow) {
        if !new.isSame(row) { rootView.row = new }
    }

    /// A subagent's ring turns only where it can be seen.
    func isOffPage(_ off: Bool) {
        guard case let .row(row, _, _, _) = row.content, case .tool(let tool) = row.item, tool.isGroup, rootView.isOffPage != off else { return }
        rootView.isOffPage = off
    }

    var height: CGFloat { sizeThatFits(in: CGSize(width: row.width, height: .greatestFiniteMagnitude)).height }

    override var preferredContentSize: CGSize {
        didSet { if preferredContentSize.height != oldValue.height { resized() } }
    }
}

final class TranscriptScroll: UIScrollView, UIScrollViewDelegate {
    weak var page: UIViewController?
    private let place: TranscriptPlace
    private var shown: Transcript?
    private var openURL: OpenURLAction?
    private var epoch: String?
    private var places = RowPlaces<TranscriptPart>()
    private var hosts: [TranscriptPart: RowHost] = [:]
    private var spare: [RowHost] = []
    private var stale: Set<TranscriptPart> = []
    private var width: CGFloat = 0
    private var textSize: UIContentSizeCategory = .unspecified

    /// What the reader holds on to when not at the end: a row, and where it began on the page.
    private var held: Held?
    private struct Held {
        var part: TranscriptPart
        var y: CGFloat
        /// How much of it was above the page, before the text got another size or width.
        var above: CGFloat?
    }
    /// As this view left it: any other place is the reader's doing.
    private var left = CGPoint.zero
    private var leftSize = CGSize.zero
    private var following = true
    private var placing = false
    /// The rows VoiceOver can go to: those on the page and the next one each way.
    private var spoken: [TranscriptPart] = []
    /// Where VoiceOver is.
    private var reading: TranscriptPart?
    /// VoiceOver goes there. For the tests, which have none.
    var goOn: (UIView) -> Void = { UIAccessibility.post(notification: .layoutChanged, argument: $0) }
    /// There are new rows above the first message.
    private var olderCame = false
    /// The first message when older ones were last asked for.
    private var askedBefore: String?

    /// How far beyond the screen rows are drawn, and how far they are kept: a fling back that draws them again drops frames.
    private static let ahead: CGFloat = 400, kept: CGFloat = 3000

    var isMoving: Bool { isTracking || isDragging || isDecelerating }

    init(_ place: TranscriptPlace) {
        self.place = place
        super.init(frame: .zero)
        place.scroll = self
        delegate = self
        places.margin = 18
        backgroundColor = .clear
        alwaysBounceVertical = true
        contentInsetAdjustmentBehavior = .never
        keyboardDismissMode = .interactive
        accessibilityIdentifier = "transcript"
        NotificationCenter.default.addObserver(self, selector: #selector(focused), name: UIAccessibility.elementFocusedNotification, object: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not from a nib") }

    // MARK: What there is

    func show(_ new: Transcript, openURL: OpenURLAction? = nil) {
        self.openURL = openURL
        let old = shown
        shown = new
        let another = old == nil || old?.store !== new.store || epoch != new.store.epoch
        if another {
            // Another conversation: a place in the last one means nothing, so start at the end.
            epoch = new.store.epoch
            for part in hosts.keys { retire(part) }
            places.set([])
            held = nil
            following = true
            askedBefore = nil
        }
        if new.olderProblem == nil, old?.olderProblem != nil { askedBefore = nil }
        // Mostly the rows are the same ones, and thousands needn't be looked at. What happens inside a row it tells by itself.
        if another || !hasSameParts(old, new) { arrange(old, new) }
        for (part, host) in hosts where places.index(of: part) != nil {
            let row = content(part)
            if !row.isSame(host.row) { host.draw(row); stale.insert(part) }
        }
        setNeedsLayout()
    }

    private func hasSameParts(_ a: Transcript?, _ b: Transcript) -> Bool {
        guard let a, a.more == b.more, (a.waiting == nil) == (b.waiting == nil), a.rows.count == b.rows.count else { return false }
        return zip(a.rows, b.rows).allSatisfy { $0 === $1 }
    }

    private func arrange(_ old: Transcript?, _ new: Transcript) {
        let items = parts(new)
        if let first = old?.rows.first?.id, first != new.rows.first?.id { olderCame = true }
        if !following, let h = held, !items.contains(where: { $0.key == h.part }), let i = places.index(of: h.part) {
            // What was held on to is gone: the next one that isn't.
            let there = Set(items.map(\.key))
            held = nil
            for j in i..<places.count where there.contains(places.items[j].key) {
                held = Held(part: places.items[j].key, y: places.top(j) - left.y)
                break
            }
        }
        places.set(items)
    }

    private func parts(_ t: Transcript) -> [RowPlaces<TranscriptPart>.Item] {
        var out: [RowPlaces<TranscriptPart>.Item] = []
        out.reserveCapacity(t.rows.count + 2)
        if t.more { out.append(.init(key: .older, gap: 14, guess: Metrics.target)) }
        var tool = false
        let line = line
        for row in t.rows {
            // The rows of one run of tools sit together.
            out.append(.init(key: .row(row.id), gap: tool && row.isTool ? 0 : 14, guess: guess(row, line)))
            tool = row.isTool
        }
        if t.waiting != nil { out.append(.init(key: .waiting, gap: 14, guess: Metrics.target)) }
        return out
    }

    /// As high as a line of text with the room around it.
    private var line: CGFloat { UIFontMetrics(forTextStyle: .body).scaledValue(for: 26, compatibleWith: traitCollection) }

    private func guess(_ row: Row, _ line: CGFloat) -> CGFloat {
        func lines(_ n: Int, _ width: CGFloat) -> CGFloat { (CGFloat(n) / max(4, width / (line * 0.32))).rounded(.up) * line }
        switch row.item {
        case let .user(_, text, images): return 20 + lines(text.utf8.count, bounds.width - 118) + (images.isEmpty ? 0 : 208)
        case let .text(_, markdown): return lines(markdown.utf8.count, bounds.width - 40)
        case .thinking, .note: return line
        case .tool(let tool): return Metrics.target + CGFloat(tool.subagents?.list.count ?? 0) * 56
        }
    }

    private func content(_ part: TranscriptPart) -> TranscriptRow {
        var out = TranscriptRow(part: part, width: bounds.width)
        guard let shown else { return out }
        out.sides = shown.sides
        switch part {
        case .older: out.content = .older(problem: shown.olderProblem, again: { [weak self] in self?.shown?.loadOlder() })
        case .waiting: out.content = .waiting(shown.waiting ?? "")
        case .row:
            guard let i = places.index(of: part) else { return out }
            let n = i - (shown.more ? 1 : 0)
            guard shown.rows.indices.contains(n) else { return out }
            out.content = .row(shown.rows[n], store: shown.store, edges: ToolEdges(shown.rows, n), writing: shown.writing && n == shown.rows.count - 1)
        }
        return out
    }

    var isFollowing: Bool { following }
    var isAtEnd: Bool { left.y >= end - 40 }
    var isOlderShown: Bool { places.items.first?.key == .older && places.top(0) + places.height(0) > left.y }

    /// What is drawn, by its place: for the tests.
    var drawn: [(part: TranscriptPart, frame: CGRect, host: RowHost)] {
        hosts.map { ($0.key, $0.value.view.frame, $0.value) }.sorted { $0.1.minY < $1.1.minY }
    }

    /// Every host there is, those that wait for a row too: for the tests.
    var hostCount: Int { hosts.count + spare.count }

    // MARK: Hosts

    private func host(_ part: TranscriptPart) -> RowHost {
        if let host = hosts[part] { return host }
        guard let shown else { fatalError("no conversation") }
        let host = spare.popLast() ?? RowHost(.init(model: shown.model, photos: shown.photos, openURL: openURL))
        host.draw(content(part))
        host.resized = { [weak self, weak host] in
            guard let self, let host, let part = host.row.part else { return }
            self.stale.insert(part)
            if !self.placing { self.setNeedsLayout() }
        }
        if host.parent == nil, let page {
            page.addChild(host)
            addSubview(host.view)
            host.didMove(toParent: page)
        }
        host.view.isHidden = false
        hosts[part] = host
        stale.insert(part)
        return host
    }

    private func retire(_ part: TranscriptPart) {
        guard let host = hosts.removeValue(forKey: part) else { return }
        stale.remove(part)
        host.view.isHidden = true
        // As wide as before: SwiftUI lays the old text out once more, and at no width that is thousands of lines.
        host.draw(TranscriptRow(width: host.row.width, sides: host.row.sides))
        spare.append(host)
    }

    // MARK: Places

    private var end: CGFloat { max(0, places.total() - bounds.height) }

    override func layoutSubviews() {
        super.layoutSubviews()
        put()
    }

    private func put() {
        guard !placing, shown != nil, bounds.width > 0, bounds.height > 0 else { return }
        placing = true
        defer { placing = false }
        let began = CACurrentMediaTime()
        var later = false

        if width != bounds.width || textSize != traitCollection.preferredContentSizeCategory {
            width = bounds.width
            textSize = traitCollection.preferredContentSizeCategory
            if let h = held, h.y < 0, let i = places.index(of: h.part) { held?.above = -h.y / max(1, places.height(i)) }
            let rows = Dictionary((shown?.rows ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let line = line
            places.forget { if case .row(let id) = $0, let row = rows[id] { self.guess(row, line) } else { Metrics.target } }
            for (part, host) in hosts { host.draw(content(part)); stale.insert(part) }
        }

        // A phone that is turned moves the page by itself: not the reader's doing, unless a finger is on it.
        let turned = leftSize.width != bounds.width && !isMoving
        let scrolled = turned ? 0 : contentOffset.y - left.y
        // Back from beyond the beginning, where there may be older messages by now.
        let bouncing = isDecelerating && !isTracking && contentOffset.y < 0
        if following, !isMoving, leftSize == bounds.size, abs(scrolled) > 1 { following = false } // VoiceOver, or the keyboard's arrows
        if isTracking && isDragging { following = false }

        func wanted() -> CGFloat {
            if following { return end }
            guard let held, let i = places.index(of: held.part) else { return contentOffset.y }
            let y = places.top(i) + (held.above.map { $0 * places.height(i) } ?? -held.y) + scrolled
            return isMoving ? y : min(max(0, y), end)
        }

        var y = wanted()
        // The rows on screen, and one more each way, however high they are, for VoiceOver to go on to. Each one that is
        // drawn for the first time may move the others.
        var on = 0...0
        for _ in 0..<200 {
            var changed = false
            if let first = places.first(below: y) {
                var from = first, to = first
                changed = fit(first)
                while from > 0 { from -= 1; changed = fit(from) || changed; if isSpoken(from) { break } }
                while to < places.count - 1 {
                    to += 1
                    changed = fit(to) || changed
                    if places.top(to) >= y + bounds.height, isSpoken(to) { break }
                }
                on = from...to
            }
            let now = wanted()
            if !changed && abs(now - y) < 0.01 { break }
            y = now
        }
        // Then those a little further, the nearest first, as far as this frame has the time.
        if places.count > 0 {
            let from = y - Self.ahead, to = y + bounds.height + Self.ahead
            var up = on.lowerBound - 1, down = on.upperBound + 1
            while true {
                let above = up >= 0 && places.top(up) + places.height(up) > from, below = down < places.count && places.top(down) < to
                guard above || below else { break }
                if CACurrentMediaTime() - began > 0.004 { later = true; break }
                if below { _ = fit(down); down += 1 }
                if above { _ = fit(up); up -= 1 }
            }
            y = wanted()
        }

        for (part, host) in hosts {
            guard let i = places.index(of: part) else { retire(part); continue }
            let frame = CGRect(x: 0, y: places.top(i), width: bounds.width, height: places.height(i))
            if frame.maxY < y - Self.kept || frame.minY > y + bounds.height + Self.kept, !on.contains(i) { retire(part); continue }
            if host.view.frame != frame { host.view.frame = frame }
            host.isOffPage(frame.maxY < y || frame.minY > y + bounds.height)
        }

        let size = CGSize(width: bounds.width, height: places.total())
        if contentSize != size { contentSize = size }
        if bouncing, y > 0 {
            // Nothing to come back from any more. Left alone, the bounce would go on as a scroll past what is being read.
            y = min(y, end)
            setContentOffset(CGPoint(x: 0, y: y), animated: false)
            if y >= end - 40 { following = true }
        } else if abs(contentOffset.y - y) > 0.01 {
            contentOffset = CGPoint(x: 0, y: y)
        }
        left = contentOffset
        leftSize = bounds.size
        let was = held?.part
        hold(y)
        spoken = places.count == 0 ? [] : on.filter(isSpoken).map { places.items[$0].key }
        tell()
        if reading == .older, olderCame, let was, let host = hosts[was] {
            // They came while VoiceOver read that they were coming: on with what the reader was at.
            reading = was
            DispatchQueue.main.async { [goOn] in goOn(host.view) }
        }
        olderCame = false
        // What there was no time for, or a row that got another height while it was being placed.
        let near = bounds.insetBy(dx: 0, dy: -Self.ahead)
        if later || stale.contains(where: { hosts[$0]?.view.frame.intersects(near) ?? false }) {
            DispatchQueue.main.async { [weak self] in self?.setNeedsLayout() }
        }
    }

    /// Draws that row, if it isn't, and takes its height. Whether that moved the others.
    private func fit(_ i: Int) -> Bool {
        let part = places.items[i].key
        let host = host(part)
        guard stale.remove(part) != nil else { return false }
        host.view.updateTraitsIfNeeded() // the text's size, just changed or just come to
        return places.measure(part, host.height)
    }

    /// The first message that is on screen, if possible one that begins there.
    private func hold(_ y: CGFloat) {
        held = nil
        guard var i = places.first(below: y) else { return }
        if places.items[i].key == .older, i + 1 < places.count { i += 1 }
        held = Held(part: places.items[i].key, y: places.top(i) - y)
    }

    /// Not at once: this runs while SwiftUI draws.
    private func tell() {
        if place.atEnd != isAtEnd || place.following != following {
            DispatchQueue.main.async { [self] in
                if place.atEnd != isAtEnd { place.atEnd = isAtEnd }
                if place.following != following { place.following = following }
            }
        }
        if !isOlderShown {
            askedBefore = nil
        } else if let shown, shown.olderProblem == nil, case let first = shown.rows.first?.id ?? "", first != askedBefore {
            askedBefore = first
            DispatchQueue.main.async { shown.loadOlder() }
        }
    }

    // MARK: Moving

    func toEnd(slide: Bool) {
        let from = contentOffset.y
        following = true
        setNeedsLayout()
        layoutIfNeeded()
        if slide { self.slide(contentOffset.y - from) }
    }

    /// Shows the way there, or the last part of it.
    private func slide(_ distance: CGFloat) {
        let d = min(max(distance, -Self.ahead), Self.ahead)
        guard abs(d) > 1 else { return }
        let way = CABasicAnimation(keyPath: "bounds.origin.y")
        way.fromValue = -d
        way.toValue = 0
        way.isAdditive = true
        way.duration = 0.15
        way.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer.add(way, forKey: "slide")
    }

    /// Scrolled back to the end: hold on to it again.
    private func rest() {
        guard contentOffset.y >= end - 40 else { return }
        following = true
        setNeedsLayout()
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { following = false; tell() }
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate: Bool) { if !willDecelerate { rest() } }
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { rest() }
    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) { rest() }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        let from = contentOffset.y
        following = false
        contentOffset = .zero
        held = nil
        left = .zero
        setNeedsLayout()
        layoutIfNeeded()
        if !UIAccessibility.isReduceMotionEnabled { slide(contentOffset.y - from) }
        return false
    }

    // MARK: VoiceOver

    /// The computer also sends text of nothing but line breaks: VoiceOver would find nothing there, and leave the page.
    private func isSpoken(_ i: Int) -> Bool {
        guard places.height(i) > 0, let shown, case .row = places.items[i].key else { return places.height(i) > 0 }
        let n = i - (shown.more ? 1 : 0)
        return shown.rows.indices.contains(n) && !shown.rows[n].isSilent
    }

    /// The rows on the page in their order, and one beyond it each way to go on to: going there draws the next.
    override var accessibilityElements: [Any]? {
        get { spoken.compactMap { hosts[$0]?.view } }
        set {}
    }

    /// What VoiceOver reads is on the page.
    @objc private func focused(_ note: Notification) {
        guard let element = note.userInfo?[UIAccessibility.focusedElementUserInfoKey] as? NSObject else { return }
        let container = #selector(getter: UIAccessibilityElement.accessibilityContainer)
        var up: Any? = element
        while let e = up as? NSObject, !(e is UIView) { up = e.responds(to: container) ? e.perform(container)?.takeUnretainedValue() : nil }
        guard let view = up as? UIView, view.isDescendant(of: self) else { reading = nil; return }
        reading = hosts.first { view.isDescendant(of: $0.value.view) }?.key
        let place = convert(element.accessibilityFrame, from: nil)
        guard !place.intersects(bounds.insetBy(dx: 0, dy: 1)) else { return }
        // Its beginning, if it is higher than the page.
        let y = place.minY < bounds.minY ? place.minY : min(place.minY, place.maxY - bounds.height)
        contentOffset.y = min(max(0, y), end)
    }
}
