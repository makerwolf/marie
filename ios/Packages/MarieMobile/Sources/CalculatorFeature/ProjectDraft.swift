import Foundation
import MobileCore
import Observation

/// The project as it was told so far. It is kept on the device with every change: what was said once is not said again.
@MainActor
@Observable
public final class ProjectDraft {
    /// The server takes no more (`calculation.create`); it counts like JavaScript.
    static let most = 8000, mostTitle = 200

    public var text: String { didSet { if text != oldValue { keep() } } }
    var title: String { didSet { if title != oldValue { keep() } } }

    public var isEmpty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    /// By how much the text is too long.
    var excess: Int { max(0, text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count - Self.most) }

    private struct Kept: Codable { var text = "", title = "" }
    @ObservationIgnored private let file: URL
    /// The project lies there, but the iPhone was locked when the app started. Nothing is written over it.
    @ObservationIgnored private var isUnread = false

    public init(file: URL = .applicationSupportDirectory.appending(path: "Project/draft.json")) {
        self.file = file
        PrivateFolder.protect(file.deletingLastPathComponent())
        let kept = Self.read(file)
        text = kept?.text ?? ""
        title = kept?.title ?? ""
        isUnread = kept == nil
    }

    /// Nil if it is there and cannot be read.
    private static func read(_ file: URL) -> Kept? {
        guard let data = try? Data(contentsOf: file) else { return FileManager.default.fileExists(atPath: file.path) ? nil : Kept() }
        return (try? JSONDecoder().decode(Kept.self, from: data)) ?? Kept()
    }

    /// Once the device is unlocked. What was entered meanwhile goes behind it.
    public func readAgain() {
        guard isUnread, let kept = Self.read(file) else { return }
        isUnread = false
        let entered = text
        text = kept.text
        append(entered)
        if title.isEmpty { title = kept.title }
    }

    /// What was said goes behind what is there.
    func append(_ words: String) {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        text += text.isEmpty || text.last?.isWhitespace == true ? words : " " + words
    }

    func clear() {
        text = ""
        title = ""
    }

    private func keep() {
        guard !isUnread else { return }
        if text.isEmpty, title.isEmpty {
            try? FileManager.default.removeItem(at: file)
            return
        }
        let folder = file.deletingLastPathComponent()
        if !FileManager.default.fileExists(atPath: folder.path) { try? PrivateFolder.prepare(folder) }
        try? JSONEncoder().encode(Kept(text: text, title: title)).write(to: file, options: PrivateFolder.writing)
    }
}
