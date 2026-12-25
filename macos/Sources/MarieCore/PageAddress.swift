import Foundation

/// What of a page's address may be written down.
public enum PageAddress {
    /// For the log: scheme, host, port and path; never query, fragment or user info. A part of the path that could be a
    /// token, an id or a person's address is left out.
    public static func logged(_ url: URL?) -> String {
        guard let url else { return "-" }
        guard let origin = Origin(url) else { return "\(url.scheme?.lowercased() ?? "?"):…" }
        var secretNext = false
        let segments = url.path(percentEncoded: false).split(separator: "/").map { segment -> String in
            let hidden = secretNext || segment.count >= 16 || segment.contains("@") || segment.contains(" ")
            secretNext = segment.lowercased() == "invitation"
            return hidden ? "…" : String(segment)
        }
        return "\(origin)/" + segments.joined(separator: "/")
    }

    /// Pages that are not opened again at the next start: they hold or ask for something that counts once.
    private static let passing = [
        "sign-in", "setup", "invitation", "bank/connection/return", "oauth",
        // Not pages at all.
        "api", "mcp",
    ]

    /// The address to store for a tab, or nil if it is not to be opened again.
    public static func restorable(_ url: URL, home: Origin) -> URL? {
        guard Origin(url) == home, url.user() == nil, url.password() == nil,
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }
        let path = url.path(percentEncoded: false).lowercased().split(separator: "/").joined(separator: "/")
        if passing.contains(where: { path == $0 || path.hasPrefix($0 + "/") }) { return nil }
        parts.fragment = nil
        return parts.url
    }
}
