import CoreGraphics
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// A photo ready to go: upright, small enough, and with nothing in it but the picture.
struct Photo: Identifiable, Equatable, Sendable {
    let id = UUID()
    let jpeg: Data
    /// For the box; the whole picture is drawn from `jpeg`.
    let small: UIImage

    static func == (a: Photo, b: Photo) -> Bool { a.id == b.id }
}

enum PhotoMaker {
    struct Unreadable: Error {}

    /// The longest side that models look at; more would only be scaled down there.
    static let side = 1568
    /// All the photos of a message have to fit in one, as base64, beside its text.
    static let bytes = min(Remote.Limits.imageBytes, (Remote.Limits.messageBytes - 1_000_000) * 3 / 4 / Remote.Limits.images)

    /// Drawn anew: where and when it was taken, and by what, stays on the phone.
    static func make(_ original: Data) throws -> Photo {
        guard let source = CGImageSourceCreateWithData(original as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let picture = upright(source, side), let drawn = opaque(picture), let small = upright(source, 336).flatMap(opaque) else { throw Unreadable() }
        for quality in [0.8, 0.6, 0.4, 0.2] {
            guard let jpeg = encode(drawn, quality) else { throw Unreadable() }
            if jpeg.count <= bytes { return Photo(jpeg: jpeg, small: UIImage(cgImage: small)) }
        }
        throw Unreadable()
    }

    /// Turned the way the camera was held, and never larger than it was.
    static func upright(_ source: CGImageSource, _ side: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: side
        ] as CFDictionary)
    }

    /// On white where it was see-through, in the colours every model expects.
    private static func opaque(_ image: CGImage) -> CGImage? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        let all = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        context.fill(all)
        context.interpolationQuality = .high
        context.draw(image, in: all)
        return context.makeImage()
    }

    private static func encode(_ image: CGImage, _ quality: Double) -> Data? {
        let data = NSMutableData()
        guard let out = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(out) ? bare(data as Data) : nil
    }

    /// Without the notes iOS writes into every JPEG (EXIF, Photoshop, profile): the picture's own segments are left.
    static func bare(_ jpeg: Data) -> Data? {
        let bytes = [UInt8](jpeg)
        guard bytes.starts(with: [0xff, 0xd8]) else { return nil }
        var out = Data(bytes[..<2])
        var i = 2
        while i + 4 <= bytes.count, bytes[i] == 0xff {
            let kind = bytes[i + 1]
            // The picture itself starts here, and goes on to the end.
            if kind == 0xda { return out + bytes[i...] }
            let end = i + 2 + Int(bytes[i + 2]) << 8 + Int(bytes[i + 3])
            guard end <= bytes.count else { return nil }
            // APP1 to APP15 and comments, but not APP14, which says how the colours are stored.
            if !(0xe1...0xef).contains(kind) && kind != 0xfe || kind == 0xee { out += bytes[i..<end] }
            i = end
        }
        return nil
    }
}
