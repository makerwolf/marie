import Foundation

public enum Validation {
    /// `host` or `user@host`. A leading `-` would be read as an option by ssh.
    public static func isValidHost(_ host: String) -> Bool {
        guard host.wholeMatch(of: /([A-Za-z0-9._\-]+@)?[A-Za-z0-9._\-]+/) != nil else { return false }
        return !host.split(separator: "@").contains { $0.hasPrefix("-") }
    }

    /// An absolute path that is safe inside the command line of the remote shell.
    public static func isValidRemoteDir(_ dir: String) -> Bool {
        dir.wholeMatch(of: /\/[A-Za-z0-9._\/\-]+/) != nil && !dir.contains("..")
    }

    /// An http(s) URL with a host.
    public static func webURL(_ string: String) -> URL? {
        guard let url = URL(string: string), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https", let host = url.host(), !host.isEmpty
        else { return nil }
        return url
    }

    public static func port(of string: String) -> Int? {
        guard let url = webURL(string) else { return nil }
        let port = url.port ?? (url.scheme?.lowercased() == "https" ? 443 : 80)
        return (1...65535).contains(port) ? port : nil
    }

    /// The development server runs on this Mac; stopping it kills a local process by its port.
    public static func isLoopback(_ string: String) -> Bool {
        guard let host = webURL(string)?.host()?.lowercased() else { return false }
        return ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host)
    }

    public static func healthURL(_ base: String) -> URL? {
        webURL(base)?.appending(path: "api/health")
    }

    public static func isRepository(_ path: String, fileManager: FileManager = .default) -> Bool {
        !path.isEmpty && fileManager.fileExists(atPath: path + "/package.json")
            && fileManager.fileExists(atPath: path + "/deploy/marie")
    }

    public static func isDeployDir(_ path: String, fileManager: FileManager = .default) -> Bool {
        !path.isEmpty && fileManager.fileExists(atPath: path + "/marie")
            && fileManager.fileExists(atPath: path + "/compose.yaml")
    }
}

/// Why an environment or an action cannot be used.
public enum PlanError: Error, Equatable, Sendable {
    case repositoryMissing
    case devURLInvalid
    case deployDirMissing
    case remoteHostInvalid
    case remoteDirInvalid
    case unavailableAction
}

extension CommandSettings {
    /// Nil when the environment can be operated, else what is missing.
    public func problem(in environment: MarieEnvironment, fileManager: FileManager = .default) -> PlanError? {
        switch environment {
        case .development:
            if !Validation.isRepository(expandedRepoPath, fileManager: fileManager) { return .repositoryMissing }
            let url = urlString(for: .development)
            if Validation.port(of: url) == nil || !Validation.isLoopback(url) { return .devURLInvalid }
        case .localProduction:
            if !Validation.isDeployDir(effectiveDeployDir, fileManager: fileManager) { return .deployDirMissing }
        case .remoteProduction:
            if !Validation.isValidHost(trimmedRemoteHost) { return .remoteHostInvalid }
            if !Validation.isValidRemoteDir(effectiveRemoteDir) { return .remoteDirInvalid }
        }
        return nil
    }

    public var trimmedRemoteHost: String { remoteHost.trimmingCharacters(in: .whitespacesAndNewlines) }

    public var effectiveRemoteDir: String {
        var dir = remoteDir.trimmingCharacters(in: .whitespacesAndNewlines)
        if dir.isEmpty { return Self.defaultRemoteDir }
        while dir.count > 1 && dir.hasSuffix("/") { dir.removeLast() }
        return dir
    }
}
