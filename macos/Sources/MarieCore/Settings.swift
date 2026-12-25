import Foundation

/// What the commands of the server control are built from.
public struct CommandSettings: Equatable, Sendable {
    public static let defaultDevURL = "http://127.0.0.1:3940"
    public static let defaultProdURL = "http://localhost:3950"
    public static let defaultRemoteDir = "/opt/marie"

    public var repoPath = ""
    public var prodDeployDir = ""
    public var prodProject = ""
    public var prodEnvFile = ""
    public var remoteHost = ""
    public var remoteDir = defaultRemoteDir
    /// The addresses of the operated installations; `AppSettings` fills them in, they are not stored here.
    public var addresses: [MarieEnvironment: String] = [:]

    public init() {}

    private static let keys: [(String, WritableKeyPath<CommandSettings, String> & Sendable)] = [
        ("repoPath", \.repoPath), ("prodDeployDir", \.prodDeployDir), ("prodProject", \.prodProject),
        ("prodEnvFile", \.prodEnvFile), ("remoteHost", \.remoteHost), ("remoteDir", \.remoteDir),
    ]

    public static func load(from defaults: UserDefaults) -> CommandSettings {
        var settings = CommandSettings()
        for (key, path) in keys {
            if let value = defaults.string(forKey: key) { settings[keyPath: path] = value }
        }
        return settings
    }

    public func save(to defaults: UserDefaults) {
        for (key, path) in Self.keys { defaults.set(self[keyPath: path], forKey: key) }
    }

    /// A typed path: trimmed, with `~` expanded. Empty stays empty.
    public static func expand(_ path: String) -> String {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "" : (trimmed as NSString).expandingTildeInPath
    }

    public var expandedRepoPath: String { Self.expand(repoPath) }

    public var effectiveDeployDir: String {
        let own = Self.expand(prodDeployDir)
        if !own.isEmpty { return own }
        let repo = expandedRepoPath
        return repo.isEmpty ? "" : repo + "/deploy"
    }

    public func urlString(for environment: MarieEnvironment) -> String {
        Self.effectiveAddress(addresses[environment] ?? "", operation: environment)
    }

    /// The development server and the local installation have an address even when none was typed.
    public static func effectiveAddress(_ address: String, operation: MarieEnvironment?) -> String {
        let typed = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard typed.isEmpty else { return typed }
        switch operation {
        case .development: return defaultDevURL
        case .localProduction: return defaultProdURL
        case .remoteProduction, nil: return ""
        }
    }
}

/// Where the app keeps the development server's log.
public struct AppPaths: Equatable, Sendable {
    public var logDirectory: String

    public init(logDirectory: String) { self.logDirectory = logDirectory }

    public static var standard: AppPaths {
        AppPaths(logDirectory: NSHomeDirectory() + "/Library/Logs/MARIE")
    }

    public var devServerLog: String { logDirectory + "/dev-server.log" }
    /// Holds the process group of the server the app started last.
    public var devServerPid: String { logDirectory + "/dev-server.pid" }
}
