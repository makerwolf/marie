import AppKit
import Foundation
import MarieCore
import Testing
import UniformTypeIdentifiers

@testable import Marie

@MainActor
@Suite(.serialized)
struct PhoneScanTests {
    private final class Shelf {
        var files: [(data: Data, name: String, target: UUID?)] = []
        var lost = 0
        var fails = false
    }

    private func scan(_ shelf: Shelf) -> PhoneScan {
        PhoneScan(
            texts: L10n(preferredLanguages: ["de"]), title: { _ in "Büro" },
            store: { data, name, target in
                if shelf.fails { throw CocoaError(.fileWriteOutOfSpace) }
                shelf.files.append((data, name, target))
            }, lost: { shelf.lost += 1 })
    }

    private func pasteboard(_ items: [[(UTType, Data)]]) -> NSPasteboard {
        let board = NSPasteboard.withUniqueName()
        board.clearContents()
        board.writeObjects(items.map { kinds in
            let item = NSPasteboardItem()
            for (type, data) in kinds { item.setData(data, forType: .init(type.identifier)) }
            return item
        })
        return board
    }

    @Test func aScanIsOneFileAsItCame() throws {
        let shelf = Shelf(), office = UUID()
        let scan = scan(shelf)
        let board = pasteboard([[(.tiff, Data("picture".utf8)), (.pdf, Data("%PDF-two pages".utf8))]])
        defer { board.releaseGlobally() }
        let receiver = try #require(scan.receiver(send: nil, returning: .pdf, for: office))
        #expect(receiver.readSelection(from: board))
        #expect(shelf.files.count == 1)
        #expect(shelf.files[0].data == Data("%PDF-two pages".utf8))
        #expect(shelf.files[0].name.hasPrefix("Scan 2"))
        #expect(shelf.files[0].name.hasSuffix(".pdf"))
        #expect(shelf.files[0].target == office)
        let noon = Date(timeIntervalSince1970: 1_798_372_800)
        #expect(PhoneScan.name(noon, in: .gmt) == "Scan 2026-12-27 12.00.00")
    }

    @Test func eachPhotoIsAFileOfItsOwn() {
        let shelf = Shelf()
        let board = pasteboard([[(.jpeg, Data("a".utf8))], [(.heic, Data("b".utf8))]])
        defer { board.releaseGlobally() }
        #expect(scan(shelf).take(board, for: nil))
        #expect(shelf.files.map { String($0.name.suffix(9)) } == [" (1).jpeg", " (2).heic"])
        #expect(shelf.files.map(\.target) == [nil, nil])
    }

    @Test func whatIsNotKeptIsSaid() async {
        let shelf = Shelf()
        let scan = scan(shelf)
        let empty = pasteboard([[(.plainText, Data("x".utf8))]]), full = pasteboard([[(.pdf, Data("%PDF".utf8))]])
        defer { empty.releaseGlobally(); full.releaseGlobally() }
        #expect(!scan.take(empty, for: nil))
        #expect(await wait(until: { shelf.lost == 1 }))
        shelf.fails = true
        #expect(!scan.take(full, for: nil))
        #expect(await wait(until: { shelf.lost == 2 }))
    }

    @Test func onlyAnImportFindsAReceiver() {
        let scan = scan(Shelf()), office = UUID()
        #expect(scan.receiver(send: .string, returning: .pdf, for: office) == nil)
        #expect(scan.receiver(send: nil, returning: .string, for: office) == nil)
        #expect(scan.receiver(send: nil, returning: nil, for: office) == nil)
        let one = scan.receiver(send: nil, returning: .tiff, for: office)
        #expect(one?.installation == office)
        #expect(one === scan.receiver(send: .init(""), returning: .pdf, for: office))
        #expect(scan.receiver(send: nil, returning: .pdf, for: nil)?.installation == nil)
    }

    /// The page would take a picture into a field; the window comes before it.
    @Test func thePageLeavesAScanToTheWindow() {
        final class Window: NSWindow {
            var asked = 0
            override func validRequestor(
                forSendType sendType: NSPasteboard.PasteboardType?, returnType: NSPasteboard.PasteboardType?
            ) -> Any? {
                asked += 1
                return self
            }
        }
        let window = Window(contentRect: .init(x: 0, y: 0, width: 10, height: 10), styleMask: [], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        let web = MarieWebView(frame: .zero, configuration: .init())
        window.contentView?.addSubview(web)
        #expect(web.validRequestor(forSendType: nil, returnType: .pdf) as? NSWindow === window)
        _ = web.validRequestor(forSendType: .string, returnType: .string)
        #expect(window.asked >= 1)
    }
}
