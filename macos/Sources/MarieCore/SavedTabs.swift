import Foundation

/// The windows and tabs of last time: addresses and places, never what was typed.
public struct SavedTabs: Codable, Equatable, Sendable {
    public struct Window: Codable, Equatable, Sendable {
        public var installation: UUID
        /// As `NSStringFromRect` writes it.
        public var frame: String
        public var tabs: [URL]
        public var selected: Int

        public init(installation: UUID, frame: String, tabs: [URL], selected: Int) {
            self.installation = installation
            self.frame = frame
            self.tabs = tabs
            self.selected = selected
        }
    }

    public var windows: [Window]

    public init(windows: [Window] = []) { self.windows = windows }

    public static let limit = 20
    static let key = "openTabs"

    public static func load(from defaults: UserDefaults) -> SavedTabs {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(SavedTabs.self, from: $0) } ?? SavedTabs()
    }

    public func save(to defaults: UserDefaults) {
        defaults.set(try? JSONEncoder().encode(self), forKey: Self.key)
    }

    /// What may be opened again: pages of installations that still exist at that address, without the passing ones, at most
    /// `limit` tabs in all. The selection stays on its tab, else moves to the one before.
    public func restorable(in settings: AppSettings) -> SavedTabs {
        var room = Self.limit
        var result = SavedTabs()
        for window in windows {
            guard let home = settings[window.installation]?.home else { continue }
            var kept = window
            kept.tabs = []
            kept.selected = 0
            for (index, url) in window.tabs.enumerated() where room > 0 {
                guard let url = PageAddress.restorable(url, home: home) else { continue }
                if index <= window.selected { kept.selected = kept.tabs.count }
                kept.tabs.append(url)
                room -= 1
            }
            if !kept.tabs.isEmpty { result.windows.append(kept) }
        }
        return result
    }
}
