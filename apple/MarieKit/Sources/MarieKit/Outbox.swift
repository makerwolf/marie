import Foundation

/// Files on their way to a MARIE server. Each lies in a folder of its own, so it keeps its name, until the server has it.
/// The share extension is compiled with this file too: it adds, the app sends and removes.
public struct Outbox: Sendable {
    public struct Item: Equatable, Identifiable, Sendable {
        public let id: String
        /// Nil for something that was shared but could not be read.
        public let file: URL?
        public let name: String
        /// Too large for any server, so only its name was kept.
        public let isTooLarge: Bool

        /// The installation it was meant for; nil: whatever is the standard when it is sent.
        public var target: UUID? {
            let parts = id.split(separator: "_")
            return parts.count == 2 ? UUID(uuidString: String(parts[1])) : nil
        }
    }

    /// Key of the Info.plist of both the app and the extension: the app group, named after the team that signed them.
    public static let groupKey = "MarieGroup"

    /// No server takes more. In here, because the share extension is compiled without the upload.
    static let most = 200 * 1024 * 1024
    /// Stands in for a file that is too large and holds its name. No file is called so: `DownloadName.safe` takes the dot away.
    private static let tooLarge = ".too-large"

    public let folder: URL

    public init(folder: URL) { self.folder = folder }

    /// The folder both share; nil in a build without a team, which has no extension either.
    public static func shared(in bundle: Bundle = .main) -> Outbox? {
        guard let group = bundle.object(forInfoDictionaryKey: groupKey) as? String, !group.isEmpty,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { return nil }
        return Outbox(folder: container.appending(path: "Outbox", directoryHint: .isDirectory))
    }

    /// For a build without a team: a folder of the app alone.
    public static func own(in bundle: Bundle = .main) -> Outbox {
        Outbox(folder: URL.applicationSupportDirectory
            .appending(components: bundle.bundleIdentifier ?? "MARIE", "Outbox", directoryHint: .isDirectory))
    }

    /// Takes over what waits in another one, as after a build without a team was replaced by one with it.
    public func adopt(_ other: Outbox) {
        guard other.folder != folder, (try? prepare()) != nil else { return }
        for item in other.items() {
            try? FileManager.default.moveItem(
                at: other.folder.appending(path: item.id), to: folder.appending(path: item.id, directoryHint: .isDirectory))
        }
    }

    public func prepare() throws {
        #if os(iOS)
        // Not `.complete`: a receipt saved right before the iPhone is locked is still being sent then (`Sender`).
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700, .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var folder = folder, values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        #else
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        #endif
    }

    /// Oldest first.
    public func items() -> [Item] {
        let files = FileManager.default
        let keys: Set<URLResourceKey> = [.creationDateKey, .isDirectoryKey]
        let folders = (try? files.contentsOfDirectory(
            at: folder, includingPropertiesForKeys: Array(keys), options: .skipsHiddenFiles)) ?? []
        return folders
            .compactMap { url -> (Date, Item)? in
                guard let values = try? url.resourceValues(forKeys: keys), values.isDirectory == true else { return nil }
                // Also a name that starts with a dot.
                let inside = (try? files.contentsOfDirectory(at: url, includingPropertiesForKeys: nil)) ?? []
                let created = values.creationDate ?? .distantPast, id = url.lastPathComponent
                if let note = inside.first(where: { $0.lastPathComponent == Self.tooLarge }) {
                    let name = (try? String(contentsOf: note, encoding: .utf8)) ?? ""
                    return (created, Item(id: id, file: nil, name: name, isTooLarge: true))
                }
                let file = inside.first { $0.lastPathComponent != ".DS_Store" }
                return (created, Item(id: id, file: file, name: file?.lastPathComponent ?? "", isTooLarge: false))
            }
            .sorted { ($0.0, $0.1.id) < ($1.0, $1.1.id) }
            .map(\.1)
    }

    /// Copies a file in. It is written under a hidden name and appears whole. Of one that is too large only the name is noted, so
    /// that the app can say so. Not for the main thread: a copy from another volume takes its time.
    public func add(copyOf source: URL) throws {
        // A folder or a bundle is no file; a link is followed.
        let real = source.resolvingSymlinksInPath()
        let values = try real.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values.isRegularFile == true, let size = values.fileSize else { throw CocoaError(.fileReadUnsupportedScheme) }
        let name = DownloadName.safe(source.lastPathComponent)
        guard size <= Self.most else {
            return try place { try Data(name.utf8).write(to: $0.appending(path: Self.tooLarge)) }
        }
        try place { try FileManager.default.copyItem(at: real, to: $0.appending(path: name, directoryHint: .notDirectory)) }
    }

    /// Content that was never a file.
    public func add(_ data: Data, name: String, for target: UUID? = nil) throws {
        try place(for: target) { try data.write(to: $0.appending(path: DownloadName.safe(name), directoryHint: .notDirectory)) }
    }

    /// Something was shared that could not be read: the app says so.
    public func addUnreadable() throws { try place { _ in } }

    private func place(for target: UUID? = nil, _ fill: (URL) throws -> Void) throws {
        try prepare()
        let name = UUID().uuidString + (target.map { "_\($0.uuidString)" } ?? "")
        let hidden = folder.appending(path: ".\(name)", directoryHint: .isDirectory)
        do {
            try FileManager.default.createDirectory(at: hidden, withIntermediateDirectories: false)
            try fill(hidden)
            try FileManager.default.moveItem(at: hidden, to: folder.appending(path: name, directoryHint: .isDirectory))
        } catch {
            try? FileManager.default.removeItem(at: hidden)
            throw error
        }
    }

    /// Gives a waiting file another installation, because the person said so.
    public func retarget(_ id: String, to target: UUID) {
        guard Self.isID(id), let first = id.split(separator: "_").first else { return }
        try? FileManager.default.moveItem(
            at: folder.appending(path: id, directoryHint: .isDirectory),
            to: folder.appending(path: "\(first)_\(target.uuidString)", directoryHint: .isDirectory))
    }

    private static func isID(_ id: String) -> Bool {
        id.split(separator: "_", omittingEmptySubsequences: false).allSatisfy { UUID(uuidString: String($0)) != nil }
    }

    public func remove(_ id: String) {
        guard Self.isID(id) else { return }
        try? FileManager.default.removeItem(at: folder.appending(path: id, directoryHint: .isDirectory))
    }
}
