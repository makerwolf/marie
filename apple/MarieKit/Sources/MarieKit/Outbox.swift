import Foundation

/// Files on their way to a MARIE server. Each lies in a folder of its own, so it keeps its name, until the server has it.
/// The share extension is compiled with this file too: it adds, the app sends and removes.
public struct Outbox: Sendable {
    public struct Item: Equatable, Identifiable, Sendable {
        public let id: String
        /// Nil for something that was shared but could not be read.
        public let file: URL?

        public var name: String { file?.lastPathComponent ?? "" }

        /// The installation it was meant for; nil: whatever is the standard when it is sent.
        public var target: UUID? {
            let parts = id.split(separator: "_")
            return parts.count == 2 ? UUID(uuidString: String(parts[1])) : nil
        }
    }

    /// Key of the Info.plist of both the app and the extension: the app group, named after the team that signed them.
    public static let groupKey = "MarieGroup"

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
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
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
                let file = inside.first { $0.lastPathComponent != ".DS_Store" }
                return (values.creationDate ?? .distantPast, Item(id: url.lastPathComponent, file: file))
            }
            .sorted { ($0.0, $0.1.id) < ($1.0, $1.1.id) }
            .map(\.1)
    }

    /// Copies a file in. It is written under a hidden name and appears whole.
    public func add(copyOf source: URL) throws {
        // A folder or a bundle is no file; a link is followed.
        let real = source.resolvingSymlinksInPath()
        guard try real.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            throw CocoaError(.fileReadUnsupportedScheme)
        }
        try place { try FileManager.default.copyItem(at: real, to: $0.appending(path: source.lastPathComponent)) }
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
