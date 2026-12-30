import Foundation
import MobileCore
import Observation
import UIKit

/// The receipt being scanned: its pages, in order. They lie on the disk from the first one on, because iOS may end the app at
/// any time and nothing else holds a scan.
@MainActor
@Observable
public final class ScanDraft {
    public struct Page: Identifiable, Hashable, Sendable {
        public let id: UUID
        let file: URL
    }

    public struct Failure: Error, Equatable {}

    public private(set) var pages: [Page] = []

    /// Servers take 20 MB unless set otherwise; above this the pages are made smaller.
    public static let comfortable = 15 * 1024 * 1024

    @ObservationIgnored private let folder: URL
    private var list: URL { folder.appending(path: "pages.json") }

    public init(folder: URL = .applicationSupportDirectory.appending(path: "Scan", directoryHint: .isDirectory)) {
        self.folder = folder
        PrivateFolder.protect(folder)
        read()
    }

    /// The pages lie there, but the iPhone was locked when the app started. Nothing is written over them.
    @ObservationIgnored private var isUnread = false

    private func read() {
        let data = try? Data(contentsOf: list)
        isUnread = data == nil && FileManager.default.fileExists(atPath: list.path)
        let ids = data.flatMap { try? JSONDecoder().decode([UUID].self, from: $0) } ?? []
        pages = ids.map(page).filter { FileManager.default.fileExists(atPath: $0.file.path) }
    }

    func readAgain() { if isUnread { read() } }

    private func page(_ id: UUID) -> Page { Page(id: id, file: folder.appending(path: "\(id.uuidString).jpg")) }

    /// All or nothing: a receipt must not lack a page in silence.
    public func add(_ images: [UIImage]) async throws {
        guard !images.isEmpty else { return }
        readAgain()
        guard !isUnread else { throw Failure() }
        let new = images.map { _ in page(UUID()) }
        let folder = folder
        let stored = await Task.detached(priority: .userInitiated) {
            do {
                try PrivateFolder.prepare(folder)
                for (image, page) in zip(images, new) {
                    try autoreleasepool {
                        guard let data = PageImage.jpeg(image, .normal) else { throw Failure() }
                        try data.write(to: page.file, options: PrivateFolder.writing)
                    }
                }
                return true
            } catch {
                return false
            }
        }.value
        guard stored, write(pages + new) else {
            new.forEach { try? FileManager.default.removeItem(at: $0.file) }
            throw Failure()
        }
    }

    public func remove(_ id: UUID) {
        guard let gone = pages.first(where: { $0.id == id }), write(pages.filter { $0.id != id }) else { return }
        try? FileManager.default.removeItem(at: gone.file)
    }

    /// One place towards the beginning (-1) or the end (1).
    public func move(_ id: UUID, by step: Int) {
        guard let index = pages.firstIndex(where: { $0.id == id }), pages.indices.contains(index + step) else { return }
        var changed = pages
        changed.swapAt(index, index + step)
        write(changed)
    }

    public func clear() {
        pages = []
        try? FileManager.default.removeItem(at: folder)
    }

    /// The list is written before the pages change, so what is shown is what is kept.
    @discardableResult
    private func write(_ new: [Page]) -> Bool {
        guard let data = try? JSONEncoder().encode(new.map(\.id)), (try? data.write(to: list, options: PrivateFolder.writing)) != nil else { return false }
        pages = new
        return true
    }

    /// The whole receipt as one PDF.
    public func document(comfortable: Int = ScanDraft.comfortable) async throws -> Data {
        let files = pages.map(\.file)
        let made = await Task.detached(priority: .userInitiated) { () -> Data? in
            let normal = files.compactMap { try? Data(contentsOf: $0) }
            guard normal.count == files.count else { return nil }
            if normal.reduce(0, { $0 + $1.count }) <= comfortable {
                return PageImage.pdf(normal, dotsPerInch: PageImage.Quality.normal.dotsPerInch)
            }
            let small = normal.compactMap { data in autoreleasepool { UIImage(data: data).flatMap { PageImage.jpeg($0, .small) } } }
            guard small.count == files.count else { return nil }
            return PageImage.pdf(small, dotsPerInch: PageImage.Quality.small.dotsPerInch)
        }.value
        guard let made else { throw Failure() }
        return made
    }

    /// As the scans that come through the Mac are called.
    static func name(_ date: Date, in zone: TimeZone = .current) -> String {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = zone
        format.dateFormat = "yyyy-MM-dd HH.mm.ss"
        return "Scan \(format.string(from: date)).pdf"
    }
}
