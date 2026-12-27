import PhotosUI
import SwiftUI

/// The photos in a message box: each opens large and can be taken out again. Below them, what is wrong with them.
struct PhotoStrip: View {
    @Environment(AppModel.self) private var model
    let box: String
    /// Who gets them.
    let to: RemoteModel?
    @State private var viewing: PhotoViewing?

    static let side: CGFloat = 84

    var body: some View {
        let photos = model.boxPhotos[box] ?? []
        VStack(alignment: .leading, spacing: 6) {
            if !photos.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 0) {
                        ForEach(Array(photos.enumerated()), id: \.element.id) { i, photo in
                            tile(photo, i, of: photos.count)
                        }
                    }
                }
                .scrollIndicators(.hidden)
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("boxPhotos")
            }
            if let said = model.photosBlocked(box, model: to) ?? model.photoProblem[box] {
                Text(said)
                    .font(.footnote)
                    .foregroundStyle(Palette.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("photoProblem")
            }
        }
        .fullScreenCover(item: $viewing) { PhotoViewer(viewing: $0) }
    }

    private func tile(_ photo: BoxPhoto, _ i: Int, of count: Int) -> some View {
        Button {
            let ready = model.photos(in: box)
            if let at = ready.firstIndex(where: { $0.id == photo.id }) { viewing = PhotoViewing(ready.map { .box($0) }, at: at) }
        } label: {
            PhotoTile(image: photo.photo?.small, side: Self.side)
        }
        .buttonStyle(.plain)
        .disabled(photo.photo == nil)
        .accessibilityLabel(photo.photo == nil ? String(localized: "Photo \(i + 1) of \(count), being added") : String(localized: "Photo \(i + 1) of \(count)"))
        .accessibilityIdentifier("boxPhoto-\(i)")
        // The button to remove it sits on its corner, with a whole target around it.
        .padding(.top, 14)
        .padding(.trailing, 14)
        .overlay(alignment: .topTrailing) {
            Button { withAnimation(.easeOut(duration: 0.15)) { model.removePhoto(photo.id, from: box) } } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Palette.bg)
                    .frame(width: 24, height: 24)
                    .background(Palette.text, in: Circle())
                    .frame(width: Metrics.target, height: Metrics.target)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Remove photo \(i + 1)"))
            .accessibilityIdentifier("removePhoto-\(i)")
        }
    }
}

struct PhotoTile: View {
    var image: UIImage?
    var side: CGFloat

    var body: some View {
        ZStack {
            Palette.bgSunken
            if let image {
                Image(uiImage: image).resizable().scaledToFill().accessibilityIgnoresInvertColors()
            } else {
                ProgressView()
            }
        }
        .frame(width: side, height: side)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.border))
        .contentShape(RoundedRectangle(cornerRadius: 12))
    }
}

/// Photos of a message that wasn't sent, to look at and copy.
struct UnsentPhotos: View {
    let photos: [Photo]
    @State private var viewing: PhotoViewing?

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(Array(photos.enumerated()), id: \.element.id) { i, photo in
                    Button { viewing = PhotoViewing(photos.map { .box($0) }, at: i) } label: { PhotoTile(image: photo.small, side: PhotoStrip.side) }
                        .buttonStyle(.plain)
                        .contextMenu {
                            Button { UIPasteboard.general.image = UIImage(data: photo.jpeg) } label: { Label("Copy", systemImage: "doc.on.doc") }
                        }
                        .accessibilityLabel(String(localized: "Photo \(i + 1) of \(photos.count)"))
                        .accessibilityIdentifier("unsentPhoto-\(i)")
                }
            }
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .fullScreenCover(item: $viewing) { PhotoViewer(viewing: $0) }
    }
}

/// Which of the pages that add photos is open. The page with the box shows them, not the box itself: an approval that
/// comes in meanwhile takes the box away, and with it the photo that is being taken or chosen. The same for a sent photo
/// at full size: the conversation drops a row that is out of sight, and what it had opened closed by itself.
@MainActor @Observable
final class PhotoPages {
    /// A sent photo, at full size.
    var viewing: PhotoViewing?
    /// Adding photos, from the first tap until the page has slid away.
    private(set) var isOpen = false
    @ObservationIgnored private var closed: ContinuousClock.Instant?
    var hasJustClosed: Bool { closed.map { .now - $0 < .seconds(1) } ?? false }
    fileprivate var picking = false { didSet { changed() } }
    fileprivate var camera = false { didSet { changed() } }
    fileprivate var refused = false { didSet { changed() } }
    @ObservationIgnored private var closing: Task<Void, Never>?

    fileprivate func openCamera() {
        isOpen = true // iOS may ask first
        Task { if await Camera.mayUse() { camera = true } else { refused = true } }
    }

    fileprivate func openLibrary() { picking = true }

    private func changed() {
        closing?.cancel()
        if picking || camera || refused {
            isOpen = true
        } else {
            // What waits behind it comes up once it can be seen: nobody taps on it by accident.
            closing = Task {
                try? await Task.sleep(for: .milliseconds(600))
                guard !Task.isCancelled else { return }
                closed = .now
                isOpen = false
            }
        }
    }
}

/// Adds photos to a box, from the library or the camera. Off, and saying why when tapped, for a model without eyes. The
/// page around it has the pages it opens: `photoPages`.
struct PhotoButton: View {
    @Environment(AppModel.self) private var model
    @Environment(PhotoPages.self) private var pages
    let box: String
    let to: RemoteModel?

    var body: some View {
        AddPhotoButton(why: AppModel.noPhotos(to) ?? (model.room(in: box) == 0 ? String(localized: "Only \(Remote.Limits.images) photos fit in a message.") : nil),
                       hasCamera: Camera.isThere) { choice in
            switch choice {
            case .library: pages.openLibrary()
            case .camera: pages.openCamera()
            case .off(let why):
                model.photoProblem[box] = why
                AccessibilityNotification.Announcement(why).post()
            }
        }
        .equatable()
        // What it said no longer holds for another model.
        .onChange(of: to?.id) { model.photoProblem[box] = nil }
    }
}

extension View {
    /// For a page with a message box: it shows the pages that add photos to that box.
    func photoPages(_ pages: PhotoPages, for box: String) -> some View { modifier(PhotoPagesShown(pages: pages, box: box)) }
}

private struct PhotoPagesShown: ViewModifier {
    @Environment(AppModel.self) private var model
    @Bindable var pages: PhotoPages
    let box: String
    @State private var picked: [PhotosPickerItem] = []

    func body(content: Content) -> some View {
        content
            .environment(pages)
            // iOS's own picker: the app sees what is chosen and nothing else of the library, so it needs no permission.
            .photosPicker(isPresented: $pages.picking, selection: $picked, maxSelectionCount: max(1, model.room(in: box)),
                          selectionBehavior: .ordered, matching: .images, preferredItemEncoding: .current)
            .onChange(of: picked) { _, items in
                guard !items.isEmpty else { return }
                picked = []
                model.addPhotos(items.map { item in
                    { @Sendable in
                        guard let data = try await item.loadTransferable(type: Data.self) else { throw PhotoMaker.Unreadable() }
                        return data
                    }
                }, to: box)
            }
            .fullScreenCover(item: $pages.viewing) { PhotoViewer(viewing: $0) }
            .fullScreenCover(isPresented: $pages.camera) {
                Camera.view { photo in
                    pages.camera = false
                    if let photo { model.addPhotos([photo], to: box) }
                }
                .ignoresSafeArea()
            }
            .modifier(PermissionAlert(shown: $pages.refused, title: String(localized: "OPM Remote can’t use the camera"),
                                      message: String(localized: "Turn on Camera for OPM Remote in the Settings app, then try again. You can still add photos from your library.")))
    }
}

/// How to change a refusal: only the Settings app can.
struct PermissionAlert: ViewModifier {
    @Binding var shown: Bool
    let title: String
    let message: String
    @Environment(\.openURL) private var openURL

    func body(content: Content) -> some View {
        content.alert(title, isPresented: $shown) {
            Button("Cancel", role: .cancel) {}
            Button("Open Settings") {
                // Not through the app's own link rule, which lets out web links only.
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            }
        } message: { Text(message) }
    }
}

/// Equatable: a menu that is drawn again under a finger loses its tap, and the box is, many times a second in a run.
private struct AddPhotoButton: View, Equatable {
    enum Choice { case library, camera, off(String) }

    let why: String?
    let hasCamera: Bool
    let choose: (Choice) -> Void

    nonisolated static func == (a: Self, b: Self) -> Bool { a.why == b.why && a.hasCamera == b.hasCamera }

    var body: some View {
        Group {
            if let why {
                Button { choose(.off(why)) } label: { icon.opacity(0.45) }
                    .accessibilityHint(why)
            } else if hasCamera {
                Menu {
                    Button { choose(.library) } label: { Label("Photo library", systemImage: "photo.on.rectangle") }
                    Button { choose(.camera) } label: { Label("Take a photo", systemImage: "camera") }
                } label: { icon }
            } else {
                Button { choose(.library) } label: { icon }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Add a photo")
        .accessibilityIdentifier("addPhoto")
    }

    private var icon: some View { BoxIcon(name: "photo") }
}

/// The quiet icons at the left of a message box.
struct BoxIcon: View {
    let name: String

    var body: some View {
        Image(systemName: name)
            .font(.system(size: 19))
            .foregroundStyle(Palette.muted)
            .frame(width: Metrics.target, height: Metrics.target)
            .contentShape(Rectangle())
    }
}
