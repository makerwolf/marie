import AppKit

/// `MarieHelper --iconset <folder.iconset>` draws the app icon in the sizes `iconutil` wants and ends; `build-app.sh` calls it.
/// The icon is MARIE's mark on the 1024 grid of macOS: a square of 824 with its margin. Its colours do not follow the theme.
/// Finder shows it, and so do menu bar managers in place of a menu bar symbol they have no picture of.
enum AppIcon {
    static func writeIconset(to folder: String) throws {
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        for points in [16, 32, 128, 256, 512] {
            for scale in [1, 2] {
                let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
                try png(pixels: points * scale).write(to: URL(fileURLWithPath: folder).appendingPathComponent(name))
            }
        }
    }

    private static func png(pixels: Int) throws -> Data {
        guard
            let space = CGColorSpace(name: CGColorSpace.sRGB),
            let context = CGContext(
                data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { throw CocoaError(.fileWriteUnknown) }
        let grid = CGFloat(pixels) / 1024
        // The mark's own axes run downwards.
        context.translateBy(x: 0, y: CGFloat(pixels))
        context.scaleBy(x: grid, y: -grid)
        context.addPath(CGPath(
            roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 185, cornerHeight: 185, transform: nil))
        context.setFillColor(CGColor(srgbRed: 0x25 / 255, green: 0x63 / 255, blue: 0xEB / 255, alpha: 1))
        context.fillPath()

        let unit: CGFloat = 824 / 64
        context.translateBy(x: 100, y: 100)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        context.addPath(MarkShape.letter(unit: unit).cgPath)
        context.setLineWidth(6 * unit)
        context.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        context.strokePath()
        context.addPath(MarkShape.line(unit: unit).cgPath)
        context.setLineWidth(3 * unit)
        context.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.7))
        context.strokePath()

        guard
            let image = context.makeImage(),
            let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
        else { throw CocoaError(.fileWriteUnknown) }
        return data
    }
}
