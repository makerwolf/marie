import Foundation

/// A folder for what only this iPhone holds and the person has not sent yet: not in a backup, and unreadable while the device is
/// locked. The outbox has rules of its own (`Outbox.prepare`), because it is sent from in the background.
public enum PrivateFolder {
    public static let writing: Data.WritingOptions = [.atomic, .completeFileProtection]

    /// Makes it if it is not there.
    public static func prepare(_ folder: URL) throws {
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        var folder = folder, values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
    }

    /// For what an older version of the app left there.
    public static func protect(_ folder: URL) {
        let files = FileManager.default
        guard files.fileExists(atPath: folder.path) else { return }
        try? prepare(folder)
        for place in [folder] + ((try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []) {
            try? files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: place.path)
        }
    }
}
