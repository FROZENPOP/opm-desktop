import SwiftUI

/// What the session changed, file by file, with the lines around it and their real numbers.
struct ChangesView: View {
    @Environment(AppModel.self) private var model
    let session: String
    /// The edit it was opened from.
    var item: String?

    @State private var changes: Changes?
    @State private var problem: String?
    @State private var asked = 0
    @State private var loading = false
    /// Something changed since the last answer was asked for.
    @State private var wanted = false
    /// Files the reader opened or closed; the others go by their size.
    @State private var toggled: [String: Bool] = [:]
    @State private var position = ScrollPosition(edge: .top)
    @State private var place = Place()
    @State private var width: CGFloat = 0
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Files past this are closed at first, so that the others can be found.
    static let long = 400

    private var store: ConversationStore? { model.conversation?.session == session ? model.conversation : nil }

    /// Every edit in the conversation: another one asks again.
    private struct Key: Equatable {
        var edits: [String]
        var epoch: String?
        var live: Bool
        var asked: Int
    }

    private var key: Key {
        let edits = (store?.rows ?? []).compactMap { row -> String? in
            if case .tool(let tool) = row.item, tool.change != nil, tool.state != "running" { row.id } else { nil }
        }
        return Key(edits: edits, epoch: store?.epoch, live: model.isConnected && (store?.live ?? false), asked: asked)
    }

    var body: some View {
        // The notices are above the page, not over it: there VoiceOver would find the lines behind them under a finger.
        VStack(spacing: 0) {
            Rectangle().fill(Palette.border).frame(height: 1)
            WaitingBanner()
            ConnectionBanner()
            if changes != nil, model.isConnected, let problem { stale(problem) }
            page
        }
        .background(Palette.bg)
        .pageBar {
            PageTitle(title: String(localized: "Changes"), subtitle: subtitle)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("changesTitle")
        }
        .onChange(of: key, initial: true) { ask() }
    }

    private var page: some View {
        ScrollView {
            // At the largest sizes a file's name takes the room of its lines, so there it goes away with them.
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: typeSize.isAccessibilitySize ? [] : .sectionHeaders) {
                if let changes {
                    if changes.files.isEmpty { empty }
                    ForEach(changes.files) { file in section(file, changes) }
                    if !changes.files.isEmpty { foot }
                } else if let problem {
                    ProblemView(message: problem) { self.problem = nil; asked += 1 }.padding(20)
                } else {
                    ProgressView("Loading…").foregroundStyle(Palette.muted).frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .scrollTargetLayout()
        }
        .scrollPosition($position, anchor: .top)
        .coordinateSpace(.named(Self.space))
        .onGeometryChange(for: CGSize.self) { $0.size } action: { width = $0.width; place.height = $0.height }
        .accessibilityIdentifier("changesPage")
        .refreshable { await load() }
    }

    nonisolated fileprivate static let space = "changes"

    private var subtitle: String {
        guard let changes, !changes.files.isEmpty else { return store?.state?.title ?? "" }
        let n = changes.files.count
        let files = n == 1 ? String(localized: "1 file") : String(localized: "\(n) files")
        return "\(files) · \(ChangeCounts.plain(changes.added, changes.removed))"
    }

    private func isOpen(_ file: Changes.File) -> Bool { toggled[file.id] ?? (file.lines <= Self.long) }

    /// Closed from among its lines, a file's name stays at the top. Left alone, the page ends up somewhere below it.
    private func toggle(_ file: Changes.File) {
        let open = isOpen(file)
        let among = open && file.pieces.first.map { place.frames[$0.id]?.minY ?? -1 < 0 } == true
        toggled[file.id] = !open
        guard among else { return }
        Task {
            await Task.yield()
            position.scrollTo(id: Name(file: file.id), anchor: .top)
        }
    }

    private struct Name: Hashable { let file: String }

    @ViewBuilder
    private func section(_ file: Changes.File, _ changes: Changes) -> some View {
        let open = isOpen(file)
        Section {
            if open {
                FileLines(file: file, width: width, scale: scale, place: place)
                if file.cut {
                    Text("Only the first \(Remote.Limits.diffLines) lines are shown here. The rest is on your computer.")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .accessibilityIdentifier("changesCut")
                }
            }
        } header: {
            Button { toggle(file) } label: { FileHeader(file: file, open: open) }
                .id(Name(file: file.id))
                .buttonStyle(.plain)
                .accessibilityAddTraits(.isHeader)
                .accessibilityValue(open ? String(localized: "Shown") : String(localized: "Hidden"))
                .accessibilityHint("Shows or hides its lines")
                .accessibilityIdentifier("file-\(changes.files.firstIndex { $0.id == file.id } ?? 0)")
        }
    }

    private var foot: some View {
        Text("Swipe a file sideways to see long lines. What commands changed isn’t listed here.")
            .font(.footnote)
            .foregroundStyle(Palette.muted)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
    }

    /// What is shown stays, and doesn't pass for the latest.
    private func stale(_ problem: String) -> some View {
        let all = String(localized: "Couldn’t refresh, so the latest changes may be missing. \(problem)")
        return Group {
            if typeSize.isAccessibilitySize {
                // In few words: the whole sentence would leave no room for the changes.
                HStack(spacing: 10) {
                    Text("May be out of date")
                        .foregroundStyle(Palette.danger)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityLabel(all)
                        .accessibilityIdentifier("changesStale")
                    tryAgain.fixedSize().opacity(loading ? 0 : 1).overlay { if loading { ProgressView() } }
                }
                .padding(.vertical, 4)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    Text(all)
                        .foregroundStyle(Palette.danger)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("changesStale")
                    HStack(spacing: 10) {
                        tryAgain
                        if loading { ProgressView().controlSize(.small) }
                    }
                }
                .padding(.top, 10)
            }
        }
        .font(.subheadline)
        .dynamicTypeSize(...DynamicTypeSize.accessibility2) // leaves room for the changes
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .background(Palette.bg)
        .overlay(alignment: .bottom) { Rectangle().fill(Palette.border).frame(height: 1) }
    }

    private var tryAgain: some View {
        Button { asked += 1 } label: { Text("Try again").textTarget() }
            .disabled(loading)
            .accessibilityIdentifier("changesTryAgain")
    }

    private var empty: some View {
        VStack(spacing: 6) {
            Text("No code changes yet").font(.headline).foregroundStyle(Palette.text)
            Text("Files that this session edits or writes show here. What commands change isn’t listed.")
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 24)
        .padding(.top, 80)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("noChanges")
    }

    /// One question at a time, and another when there was news meanwhile: a busy run neither piles them up nor keeps
    /// cutting them off.
    private func ask() {
        wanted = true
        guard !loading else { return }
        loading = true
        Task {
            while wanted {
                wanted = false
                await load()
                // Edits can follow each other quickly.
                try? await Task.sleep(for: .milliseconds(300))
            }
            loading = false
        }
    }

    private func load() async {
        guard model.isConnected else { return }
        do {
            let fresh = try await model.changes(in: session)
            problem = nil
            guard fresh != changes else { return }
            let first = changes == nil
            // Lines of an earlier file push down what is being read: it is put back where it was.
            let kept = first ? nil : place.top
            if first, let item, let at = fresh.place(of: item) {
                toggled[at.file] = true
                changes = fresh
                await Task.yield()
                position.scrollTo(id: at.piece, anchor: UnitPoint(x: 0, y: 0.12))
            } else {
                changes = fresh
                if let kept, fresh.files.contains(where: { $0.pieces.contains { $0.id == kept.id } }) {
                    position.scrollTo(id: kept.id, anchor: UnitPoint(x: 0, y: kept.anchor))
                }
            }
        } catch {
            // Without a connection the page says that, and asks again when it is back.
            guard model.isConnected, !Task.isCancelled else { return }
            let first = problem == nil
            problem = AppModel.sentence(error)
            if first, changes != nil { AccessibilityNotification.Announcement(String(localized: "Couldn’t refresh, so the latest changes may be missing.")).post() }
        }
    }

    /// Where the pieces in sight are. Not observed: scrolling draws nothing anew.
    final class Place {
        var height: CGFloat = 0
        var frames: [Changes.Piece.ID: CGRect] = [:]

        /// The uppermost piece that is in sight, and the anchor that puts it exactly there again.
        var top: (id: Changes.Piece.ID, anchor: CGFloat)? {
            guard let (id, frame) = frames.filter({ $0.value.maxY > 60 && $0.value.minY < height }).min(by: { $0.value.minY < $1.value.minY }),
                  abs(height - frame.height) > 1 else { return nil }
            return (id, frame.minY / (height - frame.height))
        }
    }
}

enum ChangeCounts {
    static func plain(_ added: Int, _ removed: Int) -> String { removed > 0 ? "+\(added) −\(removed)" : "+\(added)" }
    static func spoken(_ added: Int, _ removed: Int) -> String { String(localized: "\(added) lines added, \(removed) removed") }
}

private struct FileHeader: View {
    let file: Changes.File
    let open: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 10))
        HStack(spacing: 10) {
            Image(systemName: "chevron.down")
                .font(.footnote.weight(.semibold))
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .foregroundStyle(Palette.muted)
                .rotationEffect(.degrees(open ? 0 : -90))
                .frame(width: 16)
            layout {
                Text(Paths.drawn(file.id)).withoutHyphens()
                    .font(.system(.subheadline, design: .monospaced).weight(.semibold))
                    .foregroundStyle(Palette.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 6) {
                    Text("+\(file.added)").foregroundStyle(Palette.connected)
                    if file.removed > 0 { Text("−\(file.removed)").foregroundStyle(Palette.attention) }
                }
                .font(.footnote)
                .monospacedDigit()
                .fixedSize()
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 10)
        .frame(minHeight: Metrics.target)
        .background(Palette.bg)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(Paths.name(file.id)), \(ChangeCounts.spoken(file.added, file.removed))")
    }
}

/// How far a file is moved to the side; all its pieces move together.
@MainActor @Observable
private final class Sideways {
    var x: CGFloat = 0
    /// The piece under the finger.
    @ObservationIgnored var mover: Changes.Piece.ID?
}

private struct FileLines: View {
    let file: Changes.File
    let width: CGFloat
    let scale: CGFloat
    let place: ChangesView.Place
    @State private var sideways = Sideways()

    var body: some View {
        let size = LineSize(file, width: width, scale: scale)
        Rectangle().fill(Palette.border).frame(height: 1)
        ForEach(file.pieces) { piece in
            if piece.startsEdit, piece.id != file.pieces.first?.id { GapRow(size: size).frame(width: width) }
            PieceView(piece: piece, size: size, sideways: sideways, place: place)
        }
        Rectangle().fill(Palette.border).frame(height: 1)
    }
}

private struct LineSize: Equatable {
    var font: CGFloat
    var line: CGFloat
    var number: CGFloat
    var sign: CGFloat
    var all: CGFloat

    init(_ file: Changes.File, width: CGFloat, scale: CGFloat) {
        font = 12.5 * scale
        line = (23 * scale).rounded()
        let character = ("0" as NSString).size(withAttributes: [.font: UIFont.monospacedSystemFont(ofSize: 12.5 * scale, weight: .regular)]).width
        number = max(34 * min(scale, 1.4), CGFloat(file.digits) * character + 14)
        sign = 14 * scale
        // As wide as its longest line, with a little room after it; never narrower than the screen.
        all = max(width, (number + sign + CGFloat(file.columns) * character + 24).rounded(.up))
    }
}

/// Between two places in a file.
private struct GapRow: View {
    let size: LineSize

    var body: some View {
        Text("⋯")
            .font(.system(size: size.font))
            .foregroundStyle(Palette.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, max(0, size.number - 20))
            .frame(height: size.line)
            .background(Palette.bgSunken)
            .accessibilityHidden(true)
    }
}

private struct PieceView: View {
    let piece: Changes.Piece
    let size: LineSize
    let sideways: Sideways
    let place: ChangesView.Place
    @State private var position: ScrollPosition

    init(piece: Changes.Piece, size: LineSize, sideways: Sideways, place: ChangesView.Place) {
        self.piece = piece
        self.size = size
        self.sideways = sideways
        self.place = place
        _position = State(initialValue: ScrollPosition(x: sideways.x))
    }

    var body: some View {
        ScrollView(.horizontal) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(piece.lines.indices, id: \.self) { i in
                    LineView(line: piece.lines[i], size: size).equatable()
                }
            }
            .frame(width: size.all, alignment: .leading)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .scrollPosition($position)
        .onScrollPhaseChange { _, phase in
            if phase == .interacting { sideways.mover = piece.id }
        }
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.x } action: { _, x in
            if sideways.mover == piece.id { sideways.x = x }
        }
        .onChange(of: sideways.x) { _, x in
            if sideways.mover != piece.id { position.scrollTo(x: x) }
        }
        .frame(height: size.line * CGFloat(piece.lines.count))
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(ChangesView.space)) } action: { place.frames[piece.id] = $0 }
        .onDisappear { place.frames[piece.id] = nil }
        .environment(\.layoutDirection, .leftToRight) // code reads from the left, whatever the phone's language
    }
}

private struct LineView: View, Equatable {
    let line: Changes.Line
    let size: LineSize

    var body: some View {
        if line.kind == .gap { GapRow(size: size) } else { row }
    }

    private var row: some View {
        HStack(spacing: 0) {
            Text(line.n.map { String($0) } ?? "")
                .foregroundStyle(line.kind == .same ? Palette.muted : ink)
                .padding(.trailing, 8)
                .frame(width: size.number, alignment: .trailing)
            Text(line.kind == .add ? "+" : line.kind == .del ? "−" : "").frame(width: size.sign, alignment: .leading)
            words.fixedSize()
        }
        .lineLimit(1)
        .font(.system(size: size.font, design: .monospaced))
        .foregroundStyle(ink)
        .frame(maxWidth: .infinity, alignment: .leading)
        .frame(height: size.line)
        .background(fill)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isStaticText) // to read, nothing to tap
        .accessibilityLabel(spoken)
    }

    /// The app's own words are light on dark or dark on light, the other way round from the page: no file can do that.
    private var words: Text {
        guard !line.parts.isEmpty else { return Text(verbatim: line.text) }
        var out = AttributedString()
        for part in line.parts {
            var s = AttributedString(part.drawn)
            if case .text = part {} else {
                s.foregroundColor = Palette.bg
                s.backgroundColor = Palette.text
            }
            out += s
        }
        return Text(out)
    }

    private var ink: Color {
        switch line.kind {
        case .add: Palette.Diff.addText
        case .del: Palette.Diff.delText
        default: Palette.text
        }
    }

    private var fill: Color {
        switch line.kind {
        case .add: Palette.Diff.add
        case .del: Palette.Diff.del
        default: .clear
        }
    }

    private var spoken: String {
        let what = switch line.kind {
        case .add: String(localized: "added")
        case .del: String(localized: "removed")
        default: ""
        }
        let text = line.text.allSatisfy(\.isWhitespace) ? String(localized: "empty line") : line.spoken
        return [line.n.map { String(localized: "Line \($0)") } ?? "", what, text].filter { !$0.isEmpty }.joined(separator: ", ")
    }
}
