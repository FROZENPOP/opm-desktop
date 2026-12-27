import SwiftUI

/// Photos opened at full size, and the one to begin with.
struct PhotoViewing: Identifiable {
    enum Source: Hashable {
        case box(Photo)
        case sent(RemoteImageRef, session: String)

        func hash(into hasher: inout Hasher) {
            switch self {
            case .box(let photo): hasher.combine(photo.id)
            case let .sent(ref, session): hasher.combine(ref.id); hasher.combine(session)
            }
        }
    }

    let id = UUID()
    let sources: [Source]
    let at: Int

    init(_ sources: [Source], at: Int) {
        self.sources = sources
        self.at = at
    }
}

struct PhotoViewer: View {
    let viewing: PhotoViewing
    @Environment(\.dismiss) private var dismiss
    @State private var at: Int

    init(viewing: PhotoViewing) {
        self.viewing = viewing
        _at = State(initialValue: viewing.at)
    }

    var body: some View {
        NavigationStack {
            TabView(selection: $at) {
                ForEach(Array(viewing.sources.enumerated()), id: \.offset) { i, source in
                    PhotoPage(source: source, label: String(localized: "Photo \(i + 1) of \(viewing.sources.count)")).tag(i)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .ignoresSafeArea(edges: .bottom)
            .background(Palette.bg)
            .navigationTitle(viewing.sources.count == 1 ? String(localized: "Photo") : String(localized: "Photo \(at + 1) of \(viewing.sources.count)"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark").foregroundStyle(Palette.text) }
                        .accessibilityLabel("Close")
                        .accessibilityIdentifier("closePhoto")
                }
            }
        }
        .accessibilityAction(.escape) { dismiss() }
    }
}

private struct PhotoPage: View {
    @Environment(AppModel.self) private var model
    let source: PhotoViewing.Source
    let label: String
    @State private var image: UIImage?
    @State private var problem: String?
    @State private var asked = 0

    var body: some View {
        ZStack {
            if let image {
                Zoomable(image: image, label: label)
            } else if let problem {
                ProblemView(message: problem) { self.problem = nil; asked += 1 }.padding(24)
            } else {
                ProgressView().controlSize(.large).accessibilityLabel(String(localized: "\(label), loading"))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: asked) { await load() }
    }

    private func load() async {
        guard image == nil else { return }
        do {
            switch source {
            case .box(let photo): image = try await ImageStore.draw(photo.jpeg, ImageStore.fullSide)
            case let .sent(ref, session): image = try await model.images.full(ref.id, in: session, over: model.connection)
            }
        } catch {
            if !Task.isCancelled { problem = ConversationPhoto.problem(error) }
        }
    }
}

/// Pinched, or tapped twice, it grows, and a finger moves it about.
private struct Zoomable: UIViewRepresentable {
    let image: UIImage
    let label: String

    func makeUIView(context: Context) -> ZoomView { ZoomView(image, label) }
    func updateUIView(_ view: ZoomView, context: Context) {}

    final class ZoomView: UIScrollView, UIScrollViewDelegate {
        private let picture: UIImageView
        private var fitted = CGSize.zero

        init(_ image: UIImage, _ label: String) {
            picture = UIImageView(image: image)
            super.init(frame: .zero)
            delegate = self
            maximumZoomScale = 5
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            contentInsetAdjustmentBehavior = .never
            picture.contentMode = .scaleAspectFit
            picture.accessibilityIgnoresInvertColors = true
            picture.isAccessibilityElement = true
            picture.accessibilityTraits = .image
            picture.accessibilityLabel = label
            picture.accessibilityIdentifier = "fullPhoto"
            addSubview(picture)
            let twice = UITapGestureRecognizer(target: self, action: #selector(tappedTwice))
            twice.numberOfTapsRequired = 2
            addGestureRecognizer(twice)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not from a nib") }

        override func layoutSubviews() {
            super.layoutSubviews()
            if bounds.size != fitted, bounds.width > 0 {
                fitted = bounds.size
                zoomScale = 1
                let size = picture.image?.size ?? .zero
                let scale = min(bounds.width / max(size.width, 1), bounds.height / max(size.height, 1))
                picture.frame = CGRect(x: 0, y: 0, width: size.width * scale, height: size.height * scale)
                contentSize = picture.frame.size
            }
            // In the middle while it is smaller than the page.
            contentInset = UIEdgeInsets(top: max(0, (bounds.height - contentSize.height) / 2), left: max(0, (bounds.width - contentSize.width) / 2), bottom: 0, right: 0)
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

        @objc private func tappedTwice(_ tap: UITapGestureRecognizer) {
            if zoomScale > 1 { return setZoomScale(1, animated: true) }
            let place = tap.location(in: picture)
            let size = CGSize(width: bounds.width / 2.5, height: bounds.height / 2.5)
            zoom(to: CGRect(x: place.x - size.width / 2, y: place.y - size.height / 2, width: size.width, height: size.height), animated: true)
        }
    }
}

/// The photos of a message in the conversation. Each has its size before it is there, so nothing moves when it comes.
struct MessagePhotos: View {
    let images: [RemoteImageRef]
    let session: String
    @State private var viewing: PhotoViewing?

    var body: some View {
        let rows = stride(from: 0, to: images.count, by: 3).map { Array($0..<min($0 + 3, images.count)) }
        VStack(alignment: .trailing, spacing: 6) {
            ForEach(rows, id: \.first) { row in
                HStack(spacing: 6) {
                    ForEach(row, id: \.self) { i in
                        ConversationPhoto(image: images[i], session: session, side: images.count == 1 ? 200 : 84,
                                          label: images.count == 1 ? String(localized: "Your photo") : String(localized: "Your photo \(i + 1) of \(images.count)")) {
                            viewing = PhotoViewing(images.map { .sent($0, session: session) }, at: i)
                        }
                    }
                }
            }
        }
        .fullScreenCover(item: $viewing) { PhotoViewer(viewing: $0) }
    }
}

struct ConversationPhoto: View {
    @Environment(AppModel.self) private var model
    let image: RemoteImageRef
    let session: String
    let side: CGFloat
    let label: String
    let open: () -> Void
    @State private var tile: UIImage?
    @State private var problem: String?
    @State private var asked = 0

    private struct Key: Equatable {
        var image: String
        var connected: Bool
        var asked: Int
    }

    var body: some View {
        Button {
            if problem == nil { open() } else { asked += 1 }
        } label: {
            if let problem {
                VStack(spacing: 6) {
                    Image(systemName: "arrow.clockwise").foregroundStyle(Palette.accent)
                    Text(side > 100 ? problem : String(localized: "Not loaded"))
                        .font(.caption)
                        .dynamicTypeSize(...DynamicTypeSize.xxLarge) // inside a tile of fixed size; VoiceOver says all of it
                        .minimumScaleFactor(0.7)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(Palette.muted)
                }
                .padding(8)
                .frame(width: side, height: side)
                .background(Palette.bgSunken, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.border))
                .contentShape(Rectangle())
            } else {
                PhotoTile(image: tile, side: side)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(problem.map { "\(label). \($0)" } ?? (tile == nil ? String(localized: "\(label), loading") : label))
        .accessibilityHint(problem == nil ? String(localized: "Opens it large") : String(localized: "Tries again"))
        .accessibilityIdentifier(problem != nil ? "photoFailed" : tile == nil ? "photoLoading" : "photo")
        // The list is lazy: this begins when it comes into sight, and again with a new connection.
        .task(id: Key(image: image.id, connected: model.isConnected, asked: asked)) { await load() }
    }

    private func load() async {
        guard tile == nil, problem == nil || model.isConnected else { return }
        problem = nil
        do {
            tile = try await model.images.tile(image.id, in: session, over: model.connection)
        } catch {
            if !Task.isCancelled { problem = Self.problem(error) }
        }
    }

    static func problem(_ error: Error) -> String {
        switch error {
        case RemoteError.server(.notFound, _): String(localized: "This photo isn’t on your computer any more.")
        case RemoteError.server(_, let sentence): sentence
        case RemoteError.disconnected, RemoteError.timeout: String(localized: "This photo couldn’t be loaded.")
        default: String(localized: "This photo can’t be shown.")
        }
    }
}
