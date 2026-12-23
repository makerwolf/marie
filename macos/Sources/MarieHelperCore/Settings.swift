import Foundation

public struct HelperSettings: Equatable, Sendable {
    public static let defaultDevURL = "http://127.0.0.1:3940"
    public static let defaultProdURL = "http://localhost:3950"
    public static let defaultRemoteDir = "/opt/marie"

    public var repoPath = ""
    public var devURL = defaultDevURL
    public var prodDeployDir = ""
    public var prodURL = defaultProdURL
    public var prodProject = ""
    public var prodEnvFile = ""
    public var remoteHost = ""
    public var remoteDir = defaultRemoteDir
    public var remoteURL = ""

    public init() {}

    private static let keys: [(String, WritableKeyPath<HelperSettings, String> & Sendable)] = [
        ("repoPath", \.repoPath), ("devURL", \.devURL), ("prodDeployDir", \.prodDeployDir),
        ("prodURL", \.prodURL), ("prodProject", \.prodProject), ("prodEnvFile", \.prodEnvFile),
        ("remoteHost", \.remoteHost), ("remoteDir", \.remoteDir), ("remoteURL", \.remoteURL),
    ]

    public static func load(from defaults: UserDefaults) -> HelperSettings {
        var settings = HelperSettings()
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
        let value: String
        switch environment {
        case .development: value = devURL.isEmpty ? Self.defaultDevURL : devURL
        case .localProduction: value = prodURL.isEmpty ? Self.defaultProdURL : prodURL
        case .remoteProduction: value = remoteURL
        }
        return value.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Where the helper keeps the development server's log.
public struct HelperPaths: Equatable, Sendable {
    public var logDirectory: String

    public init(logDirectory: String) { self.logDirectory = logDirectory }

    public static var standard: HelperPaths {
        HelperPaths(logDirectory: NSHomeDirectory() + "/Library/Logs/MARIE Helper")
    }

    public var devServerLog: String { logDirectory + "/dev-server.log" }
    /// Holds the process group of the server the helper started last.
    public var devServerPid: String { logDirectory + "/dev-server.pid" }
}
