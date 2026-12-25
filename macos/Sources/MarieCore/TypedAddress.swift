import Foundation

public enum AddressProblem: Error, Equatable, Sendable {
    case empty
    case invalid
    case unsupportedScheme
    /// A name or password before the host: also a way to pass one server off as another.
    case userInfo
    /// Plain http to a host outside this Mac and private networks.
    case insecure
}

public enum TypedAddress {
    /// The origin of what a person typed. Path, query and fragment are dropped. Without a scheme it is https, for this Mac
    /// http: a certificate for it is the exception.
    public static func origin(_ typed: String) throws(AddressProblem) -> Origin {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { throw .empty }
        let forbidden = CharacterSet.whitespacesAndNewlines.union(.controlCharacters)
        if text.unicodeScalars.contains(where: { forbidden.contains($0) || $0 == "\\" }) { throw .invalid }

        var scheme: String?
        var rest = Substring(text)
        if let separator = text.range(of: "://") {
            let written = text[..<separator.lowerBound].lowercased()
            guard written == "http" || written == "https" else { throw .unsupportedScheme }
            scheme = written
            rest = text[separator.upperBound...]
        }
        let authority = rest.prefix { !"/?#".contains($0) }
        if scheme == nil, !authority.hasPrefix("["), let colon = authority.firstIndex(of: ":") {
            // "javascript:…" or "file:…" rather than "host:port".
            let word = authority[..<colon].lowercased()
            let after = authority[authority.index(after: colon)...]
            let known = ["javascript", "file", "data", "mailto", "tel", "blob", "about", "ftp", "http", "https"]
            if known.contains(word) { throw .unsupportedScheme }
            if !authority.contains("@") && (after.isEmpty || !after.allSatisfy(\.isNumber)) { throw .invalid }
        }
        if authority.contains("@") { throw .userInfo }

        let (name, portText) = try split(authority)
        var port: Int?
        if let portText {
            guard !portText.isEmpty, portText.allSatisfy({ $0.isASCII && $0.isNumber }), let number = Int(portText),
                  (1...65535).contains(number)
            else { throw .invalid }
            port = number
        }
        let host = try host(name, bracketed: authority.hasPrefix("["))
        let chosen = scheme ?? (Host.isThisMac(host) ? "http" : "https")
        if chosen == "http" && !Host.isPrivate(host) { throw .insecure }
        return Origin(scheme: chosen, host: host, port: port ?? Origin.usualPort(chosen))
    }

    private static func split(_ authority: Substring) throws(AddressProblem) -> (Substring, Substring?) {
        if authority.hasPrefix("[") {
            guard let close = authority.firstIndex(of: "]") else { throw .invalid }
            let name = authority[authority.index(after: authority.startIndex)..<close]
            let after = authority[authority.index(after: close)...]
            if after.isEmpty { return (name, nil) }
            guard after.hasPrefix(":") else { throw .invalid }
            return (name, after.dropFirst())
        }
        let parts = authority.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count <= 2 else { throw .invalid }
        return (parts[0], parts.count == 2 ? parts[1] : nil)
    }

    private static func host(_ name: Substring, bracketed: Bool) throws(AddressProblem) -> String {
        if bracketed {
            guard Host.ipv6(String(name)) != nil else { throw .invalid }
            return Host.canonical(String(name))
        }
        // Foundation maps an international name (also full-width digits and dots) to ASCII; every rule is applied to that.
        guard !name.isEmpty, !name.contains("%"), let url = URL(string: "https://" + name),
              var host = URLComponents(url: url, resolvingAgainstBaseURL: false)?.encodedHost?.lowercased()
        else { throw .invalid }
        if host.hasSuffix(".") { host.removeLast() }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard let last = labels.last, !labels.contains(""),
              host.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "-._".contains($0)) })
        else { throw .invalid }
        // A browser reads a name that ends in a number as an IPv4 address, whatever it looks like: "0177.0.0.1", "2130706433".
        let numeric = last.allSatisfy(\.isNumber) || (last.hasPrefix("0x") && last.dropFirst(2).allSatisfy(\.isHexDigit))
        if numeric && Host.ipv4(host) == nil { throw .invalid }
        return host
    }
}
