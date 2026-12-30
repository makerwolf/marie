import Foundation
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

    public init(file: URL = .applicationSupportDirectory.appending(path: "Project/draft.json")) {
        self.file = file
        let kept = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Kept.self, from: $0) } ?? Kept()
        text = kept.text
        title = kept.title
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
        if text.isEmpty, title.isEmpty {
            try? FileManager.default.removeItem(at: file)
            return
        }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(Kept(text: text, title: title)).write(to: file, options: .atomic)
    }
}
