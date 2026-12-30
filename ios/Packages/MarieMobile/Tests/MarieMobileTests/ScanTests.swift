import CoreGraphics
import Foundation
import Testing
import UIKit

@testable import MobileCore
@testable import ScanFeature

private func scratch() -> URL { .temporaryDirectory.appending(path: "marie-scan-\(UUID().uuidString)", directoryHint: .isDirectory) }

/// An invented page with something on it, so that it does not compress to nothing.
private func picture(_ width: Int, _ height: Int, orientation: UIImage.Orientation = .up) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { context in
        UIColor.white.setFill()
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        UIColor.black.setFill()
        for line in stride(from: 20, to: height - 20, by: 40) { context.fill(CGRect(x: 20, y: line, width: width - 40 - line % 97, height: 14)) }
    }
    return UIImage(cgImage: image.cgImage!, scale: 1, orientation: orientation)
}

private func pages(_ pdf: Data) throws -> [CGRect] {
    let document = try #require(CGDataProvider(data: pdf as CFData).flatMap { CGPDFDocument($0) })
    return (0..<document.numberOfPages).compactMap { document.page(at: $0 + 1)?.getBoxRect(.mediaBox) }
}

@MainActor @Suite struct Drafts {
    @Test func pagesKeepTheirOrderAndSurviveTheEndOfTheApp() async throws {
        let folder = scratch()
        defer { try? FileManager.default.removeItem(at: folder) }
        let draft = ScanDraft(folder: folder)
        try await draft.add([picture(200, 300), picture(300, 200)])
        try await draft.add([picture(100, 400)])
        let ids = draft.pages.map(\.id)
        #expect(ids.count == 3)
        draft.move(ids[2], by: -1)
        draft.move(ids[0], by: -1)
        #expect(ScanDraft(folder: folder).pages.map(\.id) == [ids[0], ids[2], ids[1]])
        draft.remove(ids[0])
        let again = ScanDraft(folder: folder)
        #expect(again.pages.map(\.id) == [ids[2], ids[1]])
        let boxes = try pages(await again.document())
        #expect(boxes.map { $0.width < $0.height } == [true, false])
        again.clear()
        #expect(ScanDraft(folder: folder).pages.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: folder.path))
    }

    @Test func aLargePageBecomesA4AtThreeHundredDotsAndATurnedOneUpright() throws {
        let data = try #require(PageImage.jpeg(picture(4960, 7016), .normal))
        let pdf = try #require(PageImage.pdf([data], dotsPerInch: 300))
        let box = try #require(try pages(pdf).first)
        #expect(abs(box.width - 595) < 2 && abs(box.height - 842) < 2)
        let turned = try #require(PageImage.jpeg(picture(400, 200, orientation: .right), .normal).flatMap(UIImage.init(data:)))
        #expect(turned.size == CGSize(width: 200, height: 400) && turned.imageOrientation == .up)
        // The width of a long till receipt stays readable.
        let slip = try #require(PageImage.jpeg(picture(1000, 7500), .normal).flatMap(UIImage.init(data:)))
        #expect(slip.size.width == 1000)
    }

    // Two pages that differ: the same picture twice would be stored once.
    @Test func theDocumentHoldsTheJPEGItselfAndManyPagesGetSmaller() async throws {
        let folder = scratch()
        defer { try? FileManager.default.removeItem(at: folder) }
        let draft = ScanDraft(folder: folder)
        try await draft.add([picture(2480, 3508), picture(2470, 3508)])
        let stored = try draft.pages.reduce(0) { try $0 + Data(contentsOf: $1.file).count }
        let normal = try await draft.document()
        #expect(normal.count >= stored && normal.count < stored + 20_000)
        let small = try await draft.document(comfortable: stored - 1)
        #expect(small.count < normal.count)
        #expect(try pages(small).map { Int($0.width.rounded()) } == [595, 594])
    }

    /// As when the app starts while the iPhone is locked: its files are there and cannot be read.
    @Test func pagesThatCannotBeReadYetAreNotWrittenOver() async throws {
        let folder = scratch(), list = folder.appending(path: "pages.json").path
        defer { try? FileManager.default.removeItem(at: folder) }
        try await ScanDraft(folder: folder).add([picture(20, 20)])
        #expect(try URL(filePath: folder.path).resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: list)
        let flow = ScanFlow(draft: ScanDraft(folder: folder), sender: Sender(outbox: Outbox(folder: scratch()), server: { nil }, cookies: { [] }))
        #expect(flow.step == nil)
        await flow.take([picture(20, 20)])
        #expect(flow.alert == .notStored && flow.draft.pages.isEmpty)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: list)
        flow.becameActive()
        #expect(flow.draft.pages.count == 1 && flow.step == .review)
    }

    @Test func aPageThatCannotBeStoredAddsNone() async throws {
        let folder = scratch()
        // A file where the folder should be.
        try Data().write(to: folder)
        defer { try? FileManager.default.removeItem(at: folder) }
        let draft = ScanDraft(folder: folder)
        await #expect(throws: ScanDraft.Failure.self) { try await draft.add([picture(20, 20)]) }
        #expect(draft.pages.isEmpty)
    }
}

@MainActor @Suite struct WayOfAReceipt {
    @Test func scanAddSaveAndItLiesInTheOutboxForThisServer() async throws {
        let base = scratch()
        defer { try? FileManager.default.removeItem(at: base) }
        let outbox = Outbox(folder: base.appending(path: "Outbox")), server = Server(try TypedAddress.origin("https://marie.example"))
        let sender = Sender(outbox: outbox, server: { server }, cookies: { [] })
        let flow = ScanFlow(draft: ScanDraft(folder: base.appending(path: "Scan")), sender: sender)
        #expect(flow.step == nil)
        await flow.take([picture(200, 300)])
        #expect(flow.step == .review)
        flow.step = .scanner
        flow.scanned(.cancelled)
        #expect(flow.step == .review)
        await flow.take([picture(200, 300)])
        // The app ends before the person saved.
        #expect(ScanFlow(draft: ScanDraft(folder: base.appending(path: "Scan")), sender: sender).step == .review)
        await flow.save(now: Date(timeIntervalSince1970: 0))
        #expect(flow.step == nil && flow.draft.pages.isEmpty && flow.alert == nil)
        let item = try #require(outbox.items().first)
        #expect(item.target == server.id && item.name.hasPrefix("Scan 19"))
        let file = try #require(item.file)
        #expect(try pages(Data(contentsOf: file)).count == 2)
    }

    @Test func removingTheLastPageOrCancellingTheFirstScanEndsIt() async throws {
        let base = scratch()
        defer { try? FileManager.default.removeItem(at: base) }
        let flow = ScanFlow(draft: ScanDraft(folder: base), sender: Sender(outbox: Outbox(folder: base), server: { nil }, cookies: { [] }))
        flow.step = .scanner
        flow.scanned(.cancelled)
        #expect(flow.step == nil)
        await flow.take([picture(20, 20)])
        flow.remove(flow.draft.pages[0].id)
        #expect(flow.step == nil)
    }

    @Test func aScanIsNamedAfterItsTime() {
        #expect(ScanDraft.name(Date(timeIntervalSince1970: 0), in: TimeZone(identifier: "UTC")!) == "Scan 1970-01-01 00.00.00.pdf")
    }
}
