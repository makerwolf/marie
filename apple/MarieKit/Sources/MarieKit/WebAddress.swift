import Foundation

public enum WebAddress {
    /// An http(s) URL with a host.
    public static func url(_ string: String) -> URL? {
        guard let url = URL(string: string), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https", let host = url.host(), !host.isEmpty
        else { return nil }
        return url
    }

    public static func health(_ base: String) -> URL? { url(base)?.appending(path: "api/health") }
}
