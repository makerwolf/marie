import Foundation

/// Scheme, host and port of an http(s) address, in one spelling, so two can be compared.
public struct Origin: Hashable, Sendable, CustomStringConvertible {
    public let scheme: String
    /// ASCII (an international name as punycode); an IPv6 address without brackets.
    public let host: String
    public let port: Int

    init(scheme: String, host: String, port: Int) {
        self.scheme = scheme
        self.host = Host.canonical(host)
        self.port = port
    }

    public init?(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = URLComponents(url: url, resolvingAgainstBaseURL: false)?.encodedHost, !host.isEmpty
        else { return nil }
        self.init(scheme: scheme, host: host, port: url.port ?? Origin.usualPort(scheme))
    }

    /// The parts as WebKit names them: port 0 is the usual one, and no host means no origin.
    init?(protocol scheme: String, host: String, port: Int) {
        let scheme = scheme.lowercased()
        guard scheme == "http" || scheme == "https", !host.isEmpty else { return nil }
        self.init(scheme: scheme, host: host, port: port > 0 ? port : Origin.usualPort(scheme))
    }

    static func usualPort(_ scheme: String) -> Int { scheme == "https" ? 443 : 80 }

    public var description: String {
        let name = host.contains(":") ? "[\(host)]" : host
        return port == Origin.usualPort(scheme) ? "\(scheme)://\(name)" : "\(scheme)://\(name):\(port)"
    }

    public var url: URL? { URL(string: description) }
}

/// What a host name or number says about where it lies.
enum Host {
    static func canonical(_ host: String) -> String {
        var name = host.lowercased()
        if name.hasPrefix("[") && name.hasSuffix("]") { name = String(name.dropFirst().dropLast()) }
        guard let bytes = ipv6(name) else { return name }
        var address = in6_addr()
        withUnsafeMutableBytes(of: &address) { $0.copyBytes(from: bytes) }
        var buffer = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
        guard inet_ntop(AF_INET6, &address, &buffer, socklen_t(buffer.count)) != nil else { return name }
        return String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }

    static func ipv6(_ host: String) -> [UInt8]? {
        var address = in6_addr()
        guard !host.contains("%"), inet_pton(AF_INET6, host, &address) == 1 else { return nil }
        return withUnsafeBytes(of: &address) { Array($0) }
    }

    /// Four decimal parts without leading zeros; every other way of writing a number is not taken.
    static func ipv4(_ host: String) -> [UInt8]? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        let bytes = parts.compactMap { part -> UInt8? in
            guard part.allSatisfy(\.isASCIIDigit), part.count == 1 || part.first != "0" else { return nil }
            return UInt8(part)
        }
        return parts.count == 4 && bytes.count == 4 ? bytes : nil
    }

    static func isThisMac(_ host: String) -> Bool {
        if let bytes = ipv4(host) { return bytes[0] == 127 }
        if let bytes = ipv6(host) { return bytes == [UInt8](repeating: 0, count: 15) + [1] }
        return host == "localhost" || host.hasSuffix(".localhost")
    }

    /// This Mac and private networks: where plain http is accepted.
    static func isPrivate(_ host: String) -> Bool {
        if isThisMac(host) { return true }
        if let b = ipv4(host) {
            return b[0] == 10 || (b[0] == 172 && (16...31).contains(b[1])) || (b[0] == 192 && b[1] == 168)
                || (b[0] == 169 && b[1] == 254) || (b[0] == 100 && (64...127).contains(b[1]))
        }
        // An IPv4 address inside IPv6 ("::ffff:…") starts with zeros and so is never taken for private.
        if let b = ipv6(host) { return b[0] & 0xfe == 0xfc || (b[0] == 0xfe && b[1] & 0xc0 == 0x80) }
        return !host.contains(".") || host.hasSuffix(".local") || host.hasSuffix(".ts.net")
    }
}

extension Character {
    fileprivate var isASCIIDigit: Bool { isASCII && isNumber }
}
