import Foundation

/// The settings of "MARIE Helper", read once. Its preferences are never changed.
public enum Takeover {
    public static let oldDomain = "io.github.makerwolf.marie.helper"
    static let doneKey = "helperSettingsTakenOver"
    static let oldKeys = [
        "repoPath", "devURL", "prodDeployDir", "prodURL", "prodProject", "prodEnvFile", "remoteHost", "remoteDir",
        "remoteURL",
    ]

    public static func run(
        from domain: String = oldDomain, reading source: UserDefaults = .standard, into defaults: UserDefaults,
        texts: L10n = L10n()
    ) {
        guard !defaults.bool(forKey: doneKey) else { return }
        defer { defaults.set(true, forKey: doneKey) }
        guard defaults.object(forKey: AppSettings.installationsKey) == nil,
              let old = source.persistentDomain(forName: domain), oldKeys.contains(where: { old[$0] != nil })
        else { return }

        func value(_ key: String) -> String? { old[key] as? String }
        var settings = AppSettings()
        settings.serverControl = true
        settings.fields.repoPath = value("repoPath") ?? ""
        settings.fields.prodDeployDir = value("prodDeployDir") ?? ""
        settings.fields.prodProject = value("prodProject") ?? ""
        settings.fields.prodEnvFile = value("prodEnvFile") ?? ""
        settings.fields.remoteHost = value("remoteHost") ?? ""
        settings.fields.remoteDir = value("remoteDir") ?? CommandSettings.defaultRemoteDir
        for (environment, key) in [
            (MarieEnvironment.development, "devURL"), (.localProduction, "prodURL"), (.remoteProduction, "remoteURL"),
        ] {
            let written = CommandSettings.effectiveAddress(value(key) ?? "", operation: environment)
            settings.append(Installation(
                name: texts.name(environment), address: (try? TypedAddress.origin(written))?.description ?? written,
                operation: environment, isDevelopment: environment == .development))
        }
        // The installation the person works with is the one on the server, if there was one.
        if value("remoteURL")?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false {
            settings.standardID = settings.installation(for: .remoteProduction)?.id
        }
        settings.save(to: defaults)
    }
}
