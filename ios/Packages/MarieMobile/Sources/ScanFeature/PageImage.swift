import CoreGraphics
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// How a page is stored and what a document is made of.
enum PageImage {
    /// Pixels of a page by area, not by its long side: a till receipt of 60 cm must stay readable.
    struct Quality: Equatable {
        let pixels: Double
        let compression: Double
        let dotsPerInch: Double

        /// A4 at 300 dots per inch.
        static let normal = Quality(pixels: 2480 * 3508, compression: 0.6, dotsPerInch: 300)
        /// For many pages: A4 at 200.
        static let small = Quality(pixels: 1654 * 2339, compression: 0.5, dotsPerInch: 200)
    }

    /// Upright, without the notes a camera adds (such as the place).
    static func jpeg(_ image: UIImage, _ quality: Quality) -> Data? {
        let width = image.size.width * image.scale, height = image.size.height * image.scale
        guard width >= 1, height >= 1 else { return nil }
        let factor = min(1, (quality.pixels / (width * height)).squareRoot())
        let size = CGSize(width: max(1, (width * factor).rounded()), height: max(1, (height * factor).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: quality.compression) { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }

    /// One document of all pages. The JPEG goes in as it is, not encoded a second time.
    static func pdf(_ pages: [Data], dotsPerInch: Double) -> Data? {
        let out = NSMutableData()
        guard !pages.isEmpty, let consumer = CGDataConsumer(data: out),
              let context = CGContext(consumer: consumer, mediaBox: nil, nil)
        else { return nil }
        for page in pages {
            guard let source = CGImageSourceCreateWithData(page as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
            else { return nil }
            var box = CGRect(
                x: 0, y: 0, width: Double(image.width) * 72 / dotsPerInch, height: Double(image.height) * 72 / dotsPerInch)
            context.beginPage(mediaBox: &box)
            context.draw(image, in: box)
            context.endPage()
        }
        context.closePDF()
        return out as Data
    }
}
