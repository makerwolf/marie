import Foundation

public enum DownloadName {
    /// In bytes, below the 255 of the file system, with room for a number.
    private static let limit = 200

    /// The suggested name without path parts, leading dots and invisible characters, short enough for a file.
    public static func safe(_ suggested: String) -> String {
        let last = suggested.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        // Among the invisible ones are those that turn the reading direction and so disguise an extension.
        let invisible = CharacterSet.controlCharacters.union(.newlines)
        var name = String(String.UnicodeScalarView(last.unicodeScalars.filter { !invisible.contains($0) }))
        name = name.replacingOccurrences(of: ":", with: "-")
        name = String(name.drop { $0 == "." || $0.isWhitespace })
        while name.last?.isWhitespace == true { name.removeLast() }
        if name.isEmpty { return "download" }
        var (stem, ending) = split(name)
        if ending.utf8.count > 20 { (stem, ending) = (name, "") }
        while stem.utf8.count + ending.utf8.count > limit { stem.removeLast() }
        return stem + ending
    }

    /// A file that does not exist yet in the folder: "name.pdf", "name 2.pdf", …
    public static func free(
        _ suggested: String, in folder: URL,
        // A link that leads nowhere counts as taken too.
        exists: (URL) -> Bool = { (try? FileManager.default.attributesOfItem(atPath: $0.path)) != nil }
    ) -> URL {
        let name = safe(suggested)
        let (stem, ending) = split(name)
        var url = folder.appending(path: name, directoryHint: .notDirectory)
        var number = 2
        while exists(url) {
            url = folder.appending(path: "\(stem) \(number)\(ending)", directoryHint: .notDirectory)
            number += 1
        }
        return url
    }

    private static func split(_ name: String) -> (String, String) {
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return (name, "") }
        return (String(name[..<dot]), String(name[dot...]))
    }
}
