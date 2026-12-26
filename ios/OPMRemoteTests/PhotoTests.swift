import CoreGraphics
import Foundation
import ImageIO
import Synchronization
import Testing
import UIKit
import UniformTypeIdentifiers
@testable import OPMRemote

/// Pictures to choose, as a phone makes them.
enum Pictures {
    /// Left half red, right half blue as it is stored, with where, when and by what it was taken.
    static func taken(_ width: Int, _ height: Int, orientation: Int = 1, type: UTType = .jpeg, noise: Bool = false) -> Data {
        let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width / 2, height: height))
        context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 1, alpha: 1))
        context.fill(CGRect(x: width / 2, y: 0, width: width - width / 2, height: height))
        if noise {
            var x: UInt32 = 1
            let bytes = context.data!.assumingMemoryBound(to: UInt32.self)
            for i in 0..<(width * height) {
                x ^= x << 13; x ^= x >> 17; x ^= x << 5
                bytes[i] = x
            }
        }
        let data = NSMutableData()
        let out = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(out, context.makeImage()!, [
            kCGImagePropertyOrientation: orientation,
            kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 52.37, kCGImagePropertyGPSLatitudeRef: "N",
                                            kCGImagePropertyGPSLongitude: 4.89, kCGImagePropertyGPSLongitudeRef: "E"],
            kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFMake: "SecretMaker", kCGImagePropertyTIFFModel: "SecretPhone",
                                             kCGImagePropertyTIFFDateTime: "2026:12:24 18:00:00"],
            kCGImagePropertyExifDictionary: [kCGImagePropertyExifDateTimeOriginal: "2026:12:24 18:00:00", kCGImagePropertyExifUserComment: "SecretNote"],
            kCGImagePropertyIPTCDictionary: [kCGImagePropertyIPTCCity: "SecretCity"]
        ] as CFDictionary)
        CGImageDestinationFinalize(out)
        return data as Data
    }

    static func photo() throws -> Photo { try PhotoMaker.make(taken(400, 300)) }

    static func properties(_ data: Data) -> [CFString: Any] {
        CGImageSourceCopyPropertiesAtIndex(CGImageSourceCreateWithData(data as CFData, nil)!, 0, nil) as? [CFString: Any] ?? [:]
    }

    /// Red, green and blue at a part of the picture, as it is shown.
    static func colour(_ data: Data, _ x: Double, _ y: Double) -> [Int] {
        let image = UIImage(data: data)!.cgImage!
        let part = image.cropping(to: CGRect(x: x * Double(image.width), y: y * Double(image.height), width: 1, height: 1))!
        var pixel = [UInt8](repeating: 0, count: 4)
        CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!.draw(part, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return pixel.prefix(3).map(Int.init)
    }
}

@Suite struct PhotoTests {
    @Test(arguments: [UTType.jpeg, .heic, .png])
    func aPhotoGoesOutSmallAndWithNothingButThePicture(_ type: UTType) throws {
        let original = Pictures.taken(4032, 3024, type: type)
        if type != .png { #expect(Pictures.properties(original)[kCGImagePropertyGPSDictionary] != nil, "the test's own photo has a place") }
        let photo = try PhotoMaker.make(original)
        #expect(Array(photo.jpeg.prefix(3)) == [0xff, 0xd8, 0xff])
        #expect(photo.jpeg.count <= PhotoMaker.bytes)
        let p = Pictures.properties(photo.jpeg)
        #expect(p[kCGImagePropertyPixelWidth] as? Int == 1568 && p[kCGImagePropertyPixelHeight] as? Int == 1176)
        #expect(p[kCGImagePropertyGPSDictionary] == nil && p[kCGImagePropertyIPTCDictionary] == nil && p[kCGImagePropertyMakerAppleDictionary] == nil)
        #expect((p[kCGImagePropertyOrientation] as? Int ?? 1) == 1)
        let exif = p[kCGImagePropertyExifDictionary] as? [CFString: Any] ?? [:]
        #expect(Set(exif.keys.map { $0 as String }).isSubset(of: ["ColorSpace", "PixelXDimension", "PixelYDimension"]), "\(exif)")
        // And in the bytes themselves.
        for word in ["Secret", "2026:12:24", "GPS", "ns.adobe.com", "Photoshop"] { #expect(photo.jpeg.range(of: Data(word.utf8)) == nil, "\(word)") }
    }

    /// However the phone was held, the picture comes out the way it was seen.
    @Test(arguments: 1...8) func aPhotoIsTheRightWayUp(_ orientation: Int) throws {
        let photo = try PhotoMaker.make(Pictures.taken(2000, 1000, orientation: orientation))
        let turned = orientation > 4
        let p = Pictures.properties(photo.jpeg)
        #expect(p[kCGImagePropertyPixelWidth] as? Int == (turned ? 784 : 1568))
        // Where the stored picture's left half (red) is seen.
        let (x, y): (Double, Double) = switch orientation {
        case 1, 4: (0.1, 0.5)
        case 2, 3: (0.9, 0.5)
        case 5, 6: (0.5, 0.1)
        default: (0.5, 0.9)
        }
        let red = Pictures.colour(photo.jpeg, x, y), blue = Pictures.colour(photo.jpeg, 0.999 - x, 0.999 - y)
        #expect(red[0] > 200 && red[2] < 60, "\(red)")
        #expect(blue[2] > 200 && blue[0] < 60, "\(blue)")
    }

    @Test func aSmallPhotoStaysAsSmallAsItIs() throws {
        let p = Pictures.properties(try PhotoMaker.make(Pictures.taken(320, 200)).jpeg)
        #expect(p[kCGImagePropertyPixelWidth] as? Int == 320 && p[kCGImagePropertyPixelHeight] as? Int == 200)
    }

    /// Noise is the most a picture can hold: six of them and the longest text still fit in one message.
    @Test func theWorstPhotosStillFit() throws {
        let photo = try PhotoMaker.make(Pictures.taken(3000, 3000, noise: true))
        #expect(photo.jpeg.count <= PhotoMaker.bytes && PhotoMaker.bytes <= Remote.Limits.imageBytes)
        let full = (PhotoMaker.bytes + 2) / 3 * 4 * Remote.Limits.images + Remote.Limits.text * 6
        #expect(full < Remote.Limits.messageBytes)
    }

    @Test func seeThroughBecomesWhite() throws {
        let png = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).pngData { c in
            UIColor.black.setFill()
            c.fill(CGRect(x: 0, y: 0, width: 20, height: 40))
        }
        #expect(Pictures.colour(try PhotoMaker.make(png).jpeg, 0.9, 0.5).allSatisfy { $0 > 245 })
    }

    @Test func whatIsNoPictureIsRefused() {
        for data in [Data(), Data("not a picture".utf8), Pictures.taken(400, 300).prefix(40)] {
            #expect(throws: PhotoMaker.Unreadable.self) { try PhotoMaker.make(data) }
        }
    }

    @Test func theNewestAreKeptWithinTheLimit() {
        var kept = Recent<String, Int>(limit: 100)
        kept.keep(1, "a", cost: 40)
        kept.keep(2, "b", cost: 40)
        #expect(kept.value("a") == 1)
        kept.keep(3, "c", cost: 40)
        #expect(kept.value("b") == nil && kept.value("a") == 1 && kept.value("c") == 3 && kept.cost == 80)
        kept.keep(4, "a", cost: 10)
        #expect(kept.cost == 50 && kept.count == 2)
        kept.keep(5, "huge", cost: 1000)
        #expect(kept.cost <= 100)
    }

    /// While photos go out over a slow line, a ping would wait behind them: it doesn't end the connection.
    @MainActor @Test func aSlowUploadIsNoLostConnection() async throws {
        let transport = SlowTransport()
        let connection = RemoteConnection(transport: transport)
        var ended = false
        connection.onEnd = { _ in ended = true }
        try await connection.open()
        let photo = Requests.Send.Image(mimeType: "image/jpeg", data: "/9j/")
        let sending = Task {
            _ = try await connection.request(Requests.Send(session: "s", text: "", images: [photo], mode: .prompt), timeout: .milliseconds(1500))
        }
        try await Task.sleep(for: .milliseconds(50))
        connection.startHeartbeat(every: .milliseconds(20), timeout: .milliseconds(20))
        try await Task.sleep(for: .milliseconds(400))
        #expect(!ended && transport.pings == 0)
        await #expect(throws: RemoteError.self) { try await sending.value }
        try await AppModelTests.eventually(2, "pinged again, and lost") { ended }
    }
}

/// Never answers.
final class SlowTransport: RemoteTransport {
    private let count = Mutex(0)
    var pings: Int { count.withLock { $0 } }
    func open() async throws {}
    func send(_ text: String) async throws {}
    func receive() async throws -> String {
        try await Task.sleep(for: .seconds(60))
        throw TransportError.closed(code: nil)
    }
    func ping(timeout: Duration) async throws {
        count.withLock { $0 += 1 }
        throw TransportError.closed(code: nil)
    }
    func close(code: Int) {}
}

/// With test/fake-remote.
extension AppModelTests {
    /// s-3 open, idle, with a model that takes photos.
    private static func ready(_ session: String = "s-3") async throws -> AppModel {
        let m = try await paired().model
        m.open(session)
        try await eventually(8, "open") { m.conversation?.isLoaded == true && m.conversation?.live == true }
        #expect(await m.setModel(try #require(try await m.models().models.last)) == nil)
        try await eventually(3, "the model") { m.conversation?.state?.model?.images == true }
        return m
    }

    private static func add(_ n: Int, _ m: AppModel, _ box: String = "s-3") async throws {
        m.addPhotos((0..<n).map { i in { Pictures.taken(300 + i, 200) } }, to: box)
        try await eventually(5, "added") { !m.isPreparing(box) }
    }

    private static func sentImages(_ m: AppModel) -> [[RemoteImageRef]] {
        (m.conversation?.items ?? []).compactMap { if case let .user(_, _, images) = $0, !images.isEmpty { images } else { nil } }
    }

    /// The computer went on in another conversation and the phone doesn't show it yet: nothing goes there unseen.
    @Test func aMessageForTheConversationBeforeIsRefusedAndStays() async throws {
        let m = try await Self.ready()
        try await Self.add(2, m)
        m.drafts["s-3"] = "For the old one "
        let photos = m.photos(in: "s-3").map(\.id), old = m.conversation?.epoch
        try await Self.control("/goon?session=s-3&ms=1500")
        await m.send()
        #expect(m.conversation?.epoch == old, "the page still shows the conversation it was written for")
        #expect(m.composerError == "The session went on in another conversation before this message reached Pi, so it wasn’t sent.")
        #expect(m.drafts["s-3"] == "For the old one " && m.photos(in: "s-3").map(\.id) == photos)
        #expect(try await Self.sent("send").last?["epoch"] as? String == old)
        try await Self.eventually(5, "the other conversation") { m.conversation?.epoch != old }
        #expect(m.composerError != nil && m.drafts["s-3"] == "For the old one " && Self.sentImages(m).isEmpty, "said beside what is shown now")
        // Sent again by the person, it goes to the one on screen, once.
        #expect(await m.setModel(try #require(try await m.models().models.last)) == nil)
        try await Self.eventually(3, "the model") { m.conversation?.state?.model?.images == true }
        await m.send()
        #expect(m.composerError == nil && m.drafts["s-3"] == "" && m.photos(in: "s-3").isEmpty)
        try await Self.eventually(5, "sent") { Self.sentImages(m).map(\.count) == [2] }
    }

    /// A new numbering of the same conversation holds nothing back.
    @Test func aNewEpochOfTheSameConversationIsNoReason() async throws {
        let m = try await Self.ready()
        let old = m.conversation?.epoch
        try await Self.control("/renumber?session=s-3")
        try await Self.eventually(8, "again") { m.isConnected && m.conversation?.live == true && m.conversation?.epoch != old }
        m.drafts["s-3"] = "Go on"
        await m.send()
        #expect(m.composerError == nil && m.drafts["s-3"] == "")
    }

    @Test func photosGoWithTheMessageAndComeBackWithTheConversation() async throws {
        let m = try await Self.ready()
        try await Self.add(2, m)
        #expect(m.photos(in: "s-3").count == 2)
        m.drafts["s-3"] = "What is wrong here?"
        let gone = m.photos(in: "s-3").map(\.jpeg)
        await m.send()
        #expect(m.drafts["s-3"] == "" && m.photos(in: "s-3").isEmpty && m.composerError == nil)
        try await Self.eventually(5, "in the conversation") { Self.sentImages(m).first?.count == 2 }
        let ref = try #require(Self.sentImages(m).first?.first)
        // Asked for once, for two places that show it at the same time, and then kept.
        async let a = m.images.tile(ref.id, in: "s-3", over: m.connection)
        async let b = m.images.full(ref.id, in: "s-3", over: m.connection)
        _ = try await (a, b)
        _ = try await m.images.tile(ref.id, in: "s-3", over: nil)
        #expect(try await Self.sent("image").count == 1)
        let sent = try #require(try await Self.sent("send").last?["images"] as? [[String: String]])
        #expect(sent.map { Data(base64Encoded: $0["data"]!) } == gone)
        // A photo alone is a message too.
        try await Self.eventually(20, "finished") { m.conversation?.state?.status == .idle }
        try await Self.add(1, m)
        await m.send()
        try await Self.eventually(5, "the photo alone") { Self.sentImages(m).count == 2 }
        await #expect(throws: RemoteError.self) { _ = try await m.images.tile("img-99", in: "s-3", over: m.connection) }
        m.suspend()
    }

    /// Refused, never arrived, or arrived without a word: text and photos stay together, and are never sent twice.
    @Test(arguments: ["refused", "never arrived", "arrived"]) func aFailedSendKeepsThePhotosWithTheText(_ how: String) async throws {
        let m = try await Self.ready()
        try await Self.add(2, m)
        m.drafts["s-3"] = "What is wrong here?"
        let photos = m.photos(in: "s-3")
        try await Self.control(how == "refused" ? "/fail?t=send" : "/lose?t=send&done=\(how == "arrived" ? 1 : 0)")
        await m.send()
        if how == "arrived" {
            try await Self.eventually(8, "found") { m.drafts["s-3"] == "" }
            #expect(m.photos(in: "s-3").isEmpty && m.composerError == nil)
            #expect(Self.sentImages(m).count == 1)
        } else {
            if how == "never arrived" {
                try await Self.eventually(8, "looked for") { m.composerError == "Your message may not have been sent. Check before you send it again." }
            } else {
                #expect(m.composerError == "Pi stopped responding. Try again in a moment.")
            }
            #expect(m.drafts["s-3"] == "What is wrong here?" && m.photos(in: "s-3") == photos)
            #expect(try await Self.sent("send").count == 1, "nothing goes out by itself")
            // By the person's hand it goes, whole.
            await m.send()
            #expect(m.photos(in: "s-3").isEmpty && m.drafts["s-3"] == "")
            try await Self.eventually(5, "in the conversation") { Self.sentImages(m).first?.count == 2 }
        }
        m.suspend()
    }

    /// The computer hands back only the words of what waited; the phone still has the photos.
    @Test(arguments: ["answered", "lost"]) func aStopGivesBackThePhotosOfWhatWaited(_ how: String) async throws {
        let m = try await Self.ready("s-1")
        try await Self.control("/hold?session=s-1")
        for (text, mode) in [("Look at this", AppModel.BusyMode.steer), ("", .queue)] {
            try await Self.add(1, m, "s-1")
            m.drafts["s-1"] = text
            await m.send(mode)
            #expect(m.composerError == nil && m.photos(in: "s-1").isEmpty)
        }
        try await Self.eventually(5, "both wait") { m.conversation.map { Baseline.queue($0) } == ["Look at this", ""] }
        m.drafts["s-1"] = "typed"
        try await Self.add(1, m, "s-1")
        if how == "lost" { try await Self.control("/lose?t=stop&done=1") }
        await m.stop()
        try await Self.eventually(12, "given back") { m.drafts["s-1"] == "Look at this\n\ntyped" && m.photos(in: "s-1").count == 3 }
        m.suspend()
    }

    /// Two photos without a word, one queued and one that steers. The steering one is taken up while the stop is on its
    /// way, or while its answer is lost: the other comes back.
    @Test(arguments: ["answered", "lost"]) func aStopGivesBackTheOneThatStillWaited(_ how: String) async throws {
        let m = try await Self.ready("s-1")
        try await Self.control("/hold?session=s-1")
        try await Self.add(1, m, "s-1")
        let queued = m.photos(in: "s-1")
        await m.send(.queue)
        try await Self.add(1, m, "s-1")
        await m.send(.steer)
        try await Self.eventually(5, "both wait") { m.conversation?.state?.queue == .init(steering: [""], followUp: [""]) }
        try await Self.control("/slow?t=stop&ms=800")
        if how == "lost" { try await Self.control("/lose?t=stop&done=1") }
        async let stop: Void = m.stop()
        try await Self.eventually(3, "on its way") { m.stopping.contains("s-1") }
        try await Self.control("/take?session=s-1")
        _ = await stop
        try await Self.eventually(12, "given back") { !m.photos(in: "s-1").isEmpty }
        #expect(m.photos(in: "s-1") == queued)
        m.suspend()
    }

    /// Taken up from the queue, its photos aren't given back by a later stop.
    @Test func photosOfAMessageThatWasTakenUpAreForgotten() async throws {
        let m = try await Self.ready("s-1")
        try await Self.add(1, m, "s-1")
        m.drafts["s-1"] = "Look at this"
        await m.send(.queue)
        #expect(m.lines["s-1"]?.photos.count == 1)
        try await Self.eventually(20, "taken up") { Self.sentImages(m).count == 1 }
        #expect(m.lines["s-1"]?.photos.isEmpty == true)
        m.suspend()
    }

    /// The first try never arrived, its photo was swapped for another, and the same words went out again: a stop gives
    /// back the photo that went with them.
    @Test func aStopGivesBackThePhotoThatReallyWent() async throws {
        let m = try await Self.ready("s-1")
        try await Self.control("/hold?session=s-1")
        try await Self.add(1, m, "s-1")
        m.drafts["s-1"] = "Look"
        try await Self.control("/lose?t=send&done=0")
        await m.send(.steer)
        try await Self.eventually(8, "looked for") { m.composerError == "Your message may not have been sent. Check before you send it again." }
        #expect(m.lines["s-1"]?.photos.isEmpty == true, "its photo is in the box and nowhere else")
        m.removePhoto(m.photos(in: "s-1")[0].id, from: "s-1")
        try await Self.add(1, m, "s-1")
        let second = m.photos(in: "s-1")
        await m.send(.steer)
        #expect(m.composerError == nil && m.photos(in: "s-1").isEmpty)
        try await Self.eventually(5, "it waits") { m.conversation.map { Baseline.queue($0) } == ["Look"] }
        await m.stop()
        #expect(m.drafts["s-1"] == "Look" && m.photos(in: "s-1") == second)
        m.suspend()
    }

    /// Arrived, but only the next look finds it: a stop still gives its photo back.
    @Test func aStopGivesBackThePhotoOfOneThatWasLookedFor() async throws {
        let m = try await Self.ready("s-1")
        try await Self.control("/hold?session=s-1")
        try await Self.add(1, m, "s-1")
        m.drafts["s-1"] = "Look"
        let photos = m.photos(in: "s-1")
        try await Self.control("/lose?t=send&done=1")
        await m.send(.queue)
        try await Self.eventually(8, "found") { m.photos(in: "s-1").isEmpty }
        await m.stop()
        #expect(m.photos(in: "s-1") == photos && m.drafts["s-1"] == "Look")
        m.suspend()
    }

    /// Without a word it can't be told from a photo that another phone sent meanwhile: it stays in the box, once.
    @Test(arguments: [0, 1]) func aPhotoAloneWithoutAnAnswerStaysInTheBox(_ arrived: Int) async throws {
        let m = try await Self.ready("s-1")
        try await Self.control("/hold?session=s-1")
        try await Self.add(1, m, "s-1")
        let photos = m.photos(in: "s-1")
        try await Self.control("/lose?t=send&done=\(arrived)")
        await m.send(.queue)
        if arrived == 0 { try await Self.control("/queue?session=s-1&text=") }
        try await Self.eventually(8, "looked for") { m.composerError == "Your message may not have been sent. Check before you send it again." }
        #expect(m.conversation.map { Baseline.queue($0) } == [""])
        await m.stop()
        #expect(m.photos(in: "s-1") == photos)
        #expect(try await Self.sent("send").count == 1)
        m.suspend()
    }

    /// Sent, then back to the list while the photo is on its way up: the phone never sees it wait. Stopped from there,
    /// it comes back all the same.
    @Test(arguments: ["Look", ""], ["answered", "lost"]) func aStopFromTheListGivesBackWhatWasNeverSeenWaiting(_ text: String, _ how: String) async throws {
        let m = try await Self.ready("s-1")
        try await Self.control("/hold?session=s-1")
        let row = try #require(m.shownSessions?.first { $0.id == "s-1" })
        try await Self.add(1, m, "s-1")
        let photos = m.photos(in: "s-1")
        m.drafts["s-1"] = text
        try await Self.control("/slow?t=send&ms=600")
        async let sent: Void = m.send(.steer)
        try await Task.sleep(for: .milliseconds(200))
        m.close("s-1")
        _ = await sent
        #expect(m.photos(in: "s-1").isEmpty && m.lines["s-1"]?.photos == photos)
        if how == "lost" { try await Self.control("/lose?t=stop&done=1") }
        await m.stop(row)
        if how == "lost" {
            #expect(m.photos(in: "s-1").isEmpty)
            m.open("s-1")
        }
        try await Self.eventually(12, "given back") { m.photos(in: "s-1") == photos && (m.drafts["s-1"] ?? "") == text }
        m.open("s-1")
        try await Self.eventually(8, "seen idle") { m.conversation?.state?.status == .idle }
        #expect(m.photos(in: "s-1") == photos && (m.drafts["s-1"] ?? "") == text)
        m.suspend()
    }

    @Test func aModelWithoutEyesGetsNoPhotos() async throws {
        let m = try await Self.ready()
        try await Self.add(1, m)
        m.drafts["s-3"] = "Look"
        #expect(await m.setModel(try #require(try await m.models().models.first)) == nil)
        try await Self.eventually(3, "the model") { m.conversation?.state?.model?.images == false }
        #expect(m.photosBlocked("s-3", model: m.conversation?.state?.model) == "qwen3:8b can’t look at photos. Remove them, or choose another model.")
        await m.send()
        #expect(try await Self.sent("send").isEmpty)
        #expect(m.photos(in: "s-3").count == 1 && m.drafts["s-3"] == "Look")
        m.suspend()
    }

    @Test func noMoreThanSixFitAndAnUnreadableOneIsSaid() async throws {
        let m = try await Self.ready()
        m.addPhotos([{ Data("no picture".utf8) }, { throw PhotoMaker.Unreadable() }, { Pictures.taken(300, 200) }], to: "s-3")
        #expect(m.isPreparing("s-3"))
        try await Self.eventually(5, "made ready") { !m.isPreparing("s-3") }
        #expect(m.photos(in: "s-3").count == 1 && m.photoProblem["s-3"] == "A photo couldn’t be read, so it wasn’t added.")
        try await Self.add(8, m)
        #expect(m.photos(in: "s-3").count == 6 && m.room(in: "s-3") == 0 && m.photoProblem["s-3"] == "Only 6 photos fit in a message.")
        m.removePhoto(m.photos(in: "s-3")[0].id, from: "s-3")
        #expect(m.photos(in: "s-3").count == 5 && m.photoProblem["s-3"] == nil)
        // One taken out while it is still being fetched doesn't come back.
        m.addPhotos([{ try await Task.sleep(for: .milliseconds(200)); return Pictures.taken(300, 200) }], to: "s-3")
        m.removePhoto(try #require(m.boxPhotos["s-3"]?.last?.id), from: "s-3")
        try await Task.sleep(for: .milliseconds(500))
        #expect(m.boxPhotos["s-3"]?.count == 5)
        m.suspend()
    }

    @Test func aNewSessionTakesPhotosAlong() async throws {
        let m = try await Self.paired().model
        let folder = try #require(try await m.folders().first), model = try #require(try await m.models().models.last)
        let photo = try Pictures.photo()
        await m.start(folder: folder, model: model, message: "", photos: [photo])
        let session = try #require(m.route?.session)
        m.open(session)
        try await Self.eventually(8, "sent by itself, once") { Self.sentImages(m).count == 1 }
        #expect(m.photos(in: session).isEmpty)
        // One that doesn't start, after its page was left, keeps them on the list.
        var gone = folder
        gone.id = "f-gone"
        try await Self.control("/slow?t=start&ms=300")
        async let start: Void = m.start(folder: gone, model: model, message: "Go", photos: [photo])
        try await Self.eventually(2, "starting") { m.isStarting }
        m.leaveStart()
        _ = await start
        #expect(m.closed.first?.photos == [photo] && m.closed.first?.unsent == "Go")
        m.suspend()
    }

    @Test func aSessionThatIsGoneLeavesItsPhotosOnTheList() async throws {
        let m = try await Self.ready()
        try await Self.add(2, m)
        try await Self.control("/remove?session=s-3")
        try await Self.control("/drop")
        try await Self.eventually(8, "said on the list") { m.closed.first?.photos.count == 2 }
        #expect(m.closed.first?.unsent == nil && m.boxPhotos["s-3"] == nil)
        m.suspend()
    }

    /// Not only what was ready: a photo still on its way is missed too, and said.
    @Test func aPhotoThatWasntReadyWhenItsSessionWentIsCounted() async throws {
        let m = try await Self.ready()
        try await Self.add(1, m)
        m.addPhotos([{ try await Task.sleep(for: .seconds(10)); return Pictures.taken(300, 200) }, { Pictures.taken(300, 200) }], to: "s-3")
        try await Self.control("/remove?session=s-3")
        try await Self.control("/drop")
        try await Self.eventually(8, "said on the list") { m.closed.first?.photos.count == 1 }
        #expect(m.closed.first?.unready == 2 && m.closed.first?.hasMessage == true)
        // The same from the list, with nothing else in the box.
        m.addPhotos([{ try await Task.sleep(for: .seconds(10)); return Pictures.taken(300, 200) }], to: "s-2")
        try await Self.control("/remove?session=s-2")
        try await Self.control("/drop")
        try await Self.eventually(8, "said for the other") { m.closed.first?.session == "s-2" }
        #expect(m.closed.first?.unready == 1 && m.closed.first?.photos.isEmpty == true)
        m.suspend()
    }

    @Test func theDemoTakesAndShowsPhotos() async throws {
        let m = AppModel(factory: UnreachableFactory(), tokens: MemoryTokens(), defaults: UserDefaults(suiteName: "opm-test-\(UUID().uuidString)")!)
        m.startDemo()
        try await Self.eventually(5, "the demo") { m.isConnected && m.sessions != nil }
        m.open("demo-5")
        try await Self.eventually(5, "open") { m.conversation?.isLoaded == true }
        let own = try #require(Self.sentImages(m).first?.first)
        #expect(try await m.images.tile(own.id, in: "demo-5", over: m.connection).size.width > 100)
        try await Self.add(1, m, "demo-5")
        await m.send()
        try await Self.eventually(5, "sent") { Self.sentImages(m).count == 2 }
        let sent = Self.sentImages(m)[1][0].id
        #expect(try await m.images.full(sent, in: "demo-5", over: m.connection).size.width == 300)
        m.exitDemo()
        #expect(m.images.kept == 0 && m.boxPhotos.isEmpty)
    }
}

/// Who waits, and whose photos a stop hands back, when the texts are all the same.
@MainActor @Suite struct QueueLineTests {
    /// One session as the phone sees it.
    @MainActor private final class Session {
        let store = ConversationStore(session: "s")
        var line = QueueLine()
        var stopping = false
        private var said: [RemoteItem] = []
        private var ids = 0

        init() { shows() }

        func shows(steering: [String] = [], followUp: [String] = [], epoch: String = "e", idle: Bool = false) {
            store.apply(Snapshot(session: "s", epoch: epoch, seq: 0,
                                 state: .init(title: "t", folder: "f", status: idle ? .idle : .running, queue: .init(steering: steering, followUp: followUp)),
                                 items: said, more: false, dialogs: []))
            line.follow(store, stopping: stopping)
        }

        /// It will be in the conversation the next time that is shown.
        func isTaken(_ text: String = "") {
            ids += 1
            said.append(.user(id: "u-\(ids)", text: text, images: []))
        }

        /// A new epoch: other ids for everything.
        func renumber() {
            said = said.map { if case let .user(id, text, images) = $0 { .user(id: "n-\(id)", text: text, images: images) } else { $0 } }
        }

        /// This phone sends a photo; `meanwhile`, before the answer, the computer puts it in line.
        func sends(_ mode: Requests.Send.Mode, _ text: String = "", meanwhile: () -> Void) throws -> Photo {
            let photo = try Pictures.photo()
            line.follow(store)
            let sent = Unconfirmed(draft: text, text: text, photos: [photo], mode: mode, place: line.next, store: store)
            meanwhile()
            line.isMine(sent, answered: true)
            return photo
        }

        func stops() {
            stopping = true
            line.stopGoesOut()
        }
    }

    /// A queued, B steered: B goes first, and does while the stop is on its way.
    @Test(arguments: ["answered", "lost", "lost, new ids"]) func whatIsTakenUpDuringAStopStaysGone(_ way: String) throws {
        let s = Session()
        let a = try s.sends(.followUp) { s.shows(followUp: [""]) }
        let b = try s.sends(.steer) { s.shows(steering: [""], followUp: [""]) }
        #expect(s.line.photos == [b, a])
        s.stops()
        if way == "answered" {
            s.shows(followUp: [""])
            s.isTaken()
            s.shows(followUp: [""])
            s.shows()
            #expect(s.line.takeBack([""], all: true).photos == [a])
        } else {
            // The link was gone: one look, and all of it has happened.
            s.isTaken()
            if way != "lost" { s.renumber() }
            s.shows(epoch: way == "lost" ? "e" : "f", idle: true)
            #expect(s.line.takeLost([""]) == [a])
        }
        #expect(s.line.photos.isEmpty)
    }

    /// The answer can also come before the queue is seen empty.
    @Test func theEndOfTheLineComesBack() throws {
        let s = Session()
        let a = try s.sends(.followUp) { s.shows(followUp: [""]) }
        let b = try s.sends(.steer) { s.shows(steering: [""], followUp: [""]) }
        let c = try s.sends(.steer) { s.shows(steering: ["", ""], followUp: [""]) }
        #expect(s.line.photos == [b, c, a])
        s.stops()
        #expect(s.line.takeBack(["", ""], all: true).photos == [c, a], "the steered one that was sent first had gone")
        s.shows(idle: true)
        #expect(s.line.photos.isEmpty)
    }

    @Test func theSameWordsTwice() throws {
        let s = Session()
        let a = try s.sends(.steer, "Look") { s.shows(steering: ["Look"]) }
        let b = try s.sends(.steer, "Look") { s.shows(steering: ["Look", "Look"]) }
        s.shows(steering: ["Look"])
        s.isTaken("Look")
        s.shows(steering: ["Look"])
        #expect(s.line.photos == [b] && a != b)
        s.stops()
        s.shows()
        #expect(s.line.takeBack(["Look"], all: true).photos == [b])
    }

    /// A photo from the computer's window or another phone waits too, before this phone's or after it.
    @Test(arguments: ["before", "after"]) func anothersPhotoIsNotMistakenForThisPhones(_ place: String) throws {
        let s = Session()
        if place == "before" { s.shows(followUp: [""]) }
        let mine = try s.sends(.followUp) { s.shows(followUp: place == "before" ? ["", ""] : [""]) }
        s.shows(followUp: ["", ""])
        #expect(s.line.photos == [mine])
        s.stops()
        // The first is taken up; one comes back.
        s.shows(followUp: [""])
        s.isTaken()
        s.shows()
        #expect(s.line.takeBack([""], all: true).photos == (place == "before" ? [mine] : []))
    }

    /// Another's joined the line in the very place that this phone's left, all in one look.
    @Test func aPlaceTakenByAnother() throws {
        let s = Session()
        _ = try s.sends(.steer) { s.shows(steering: [""]) }
        s.isTaken()
        s.shows(steering: [""])
        #expect(s.line.photos.isEmpty)
        s.stops()
        s.shows()
        #expect(s.line.takeBack([""], all: true).photos.isEmpty)
    }

    /// Never seen waiting: among the others it still has the place of its kind.
    @Test(arguments: [false, true]) func whatWasNeverSeenWaitingHasItsPlace(_ seenEmpty: Bool) throws {
        let s = Session()
        let a = try s.sends(.followUp) { s.shows(followUp: [""]) }
        let b = try s.sends(.followUp) {}
        let c = try s.sends(.steer) {}
        #expect(s.line.unseen.map(\.steers) == [false, true])
        s.stops()
        if seenEmpty { s.shows(idle: true) }
        #expect(s.line.takeBack(["", ""], all: true).photos == [a, b], "the one that steers had gone")
        #expect(s.line.photos.isEmpty && c != a)
    }

    /// After a lost answer the order of the words says nothing.
    @Test func lostOnesAreFoundInAnyOrder() throws {
        let s = Session()
        let a = try s.sends(.followUp, "later") { s.shows(followUp: ["later"]) }
        let b = try s.sends(.steer, "now") { s.shows(steering: ["now"], followUp: ["later"]) }
        s.stops()
        s.shows(idle: true)
        #expect(s.line.takeLost(["later", "now"]) == [b, a])
    }

    /// Not known to have arrived: its photos are in the box still, and stay out of this. Found later, they count.
    @Test func oneWithoutAnAnswerKeepsItsOwnWay() throws {
        let s = Session()
        let photo = try Pictures.photo()
        let sent = Unconfirmed(draft: "", text: "", photos: [photo], mode: .steer, place: s.line.next, store: s.store)
        s.shows(steering: [""])
        #expect(s.line.photos.isEmpty)
        var found = s.line
        s.stops()
        s.shows()
        #expect(s.line.takeBack([""], all: true).photos.isEmpty)
        found.isMine(sent, answered: false)
        #expect(found.photos == [photo])
    }

    /// After the run nothing waits, also when the computer's own Stop took it out.
    @Test func nothingIsKeptAfterTheRun() throws {
        let s = Session()
        _ = try s.sends(.steer) { s.shows(steering: [""]) }
        s.shows(idle: true)
        #expect(s.line.photos.isEmpty)
        // Taken up before the answer came: gone at once.
        _ = try s.sends(.steer) {
            s.line.follow(s.store, sending: true)
            s.isTaken()
        }
        s.shows()
        #expect(s.line.photos.isEmpty)
    }
}
