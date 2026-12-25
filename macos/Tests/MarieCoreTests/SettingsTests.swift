import Foundation
import Testing

@testable import MarieCore

/// Preferences under a random name, removed again; the real domains are never written to.
private struct Scratch {
    let name = NSTemporaryDirectory() + "marie-test-" + UUID().uuidString
    let defaults: UserDefaults

    init() { defaults = UserDefaults(suiteName: name)! }

    func remove() { removeDomain(name) }
}

/// The name of scratch preferences is a path in the temporary folder: by a mere name, macOS leaves a file in
/// Library/Preferences behind, also after the domain is removed.
func removeDomain(_ name: String) {
    UserDefaults.standard.removePersistentDomain(forName: name)
    try? FileManager.default.removeItem(atPath: name + ".plist")
}

private let german = L10n(preferredLanguages: ["de-AT"])

@Suite struct TakingOver {
    private func takeOver(_ values: [String: String]) -> (AppSettings, old: [String: Any], new: UserDefaults, () -> Void) {
        let old = Scratch(), new = Scratch()
        for (key, value) in values { old.defaults.set(value, forKey: key) }
        Takeover.run(from: old.name, into: new.defaults, texts: german)
        let kept = UserDefaults.standard.persistentDomain(forName: old.name) ?? [:]
        return (AppSettings.load(from: new.defaults), kept, new.defaults, { old.remove(); new.remove() })
    }

    @Test func oneSetKeyGivesThreeInstallationsAndServerControl() throws {
        let (settings, kept, _, remove) = takeOver(["remoteHost": "root@marie.example", "remoteURL": "https://marie.example"])
        defer { remove() }
        #expect(settings.serverControl)
        #expect(settings.installations.map(\.name) == ["Entwicklung", "Produktion (lokal)", "Produktion (remote)"])
        #expect(settings.installations.map(\.operation) == [.development, .localProduction, .remoteProduction])
        #expect(settings.installations.map(\.isDevelopment) == [true, false, false])
        #expect(settings.installations.map(\.address)
            == [CommandSettings.defaultDevURL, CommandSettings.defaultProdURL, "https://marie.example"])
        #expect(Set(settings.installations.map(\.storeID)).count == 3)
        #expect(settings.fields.remoteHost == "root@marie.example")
        // The one on the server, which had an address.
        #expect(settings.standard?.operation == .remoteProduction)
        #expect(kept.count == 2)
    }

    @Test func withoutAnAddressOnAServerTheStandardStaysTheLocalOne() {
        let (settings, _, _, remove) = takeOver(["remoteHost": "root@marie.example", "remoteURL": "  "])
        defer { remove() }
        #expect(settings.standardID == nil)
        #expect(settings.standard?.operation == .localProduction)
    }

    @Test func nothingSetGivesAnEmptyListAndIsRemembered() throws {
        let old = Scratch(), new = Scratch()
        defer { old.remove(); new.remove() }
        old.defaults.set("1 2 3 4", forKey: "NSWindow Frame helper-settings")
        Takeover.run(from: old.name, into: new.defaults, texts: german)
        #expect(AppSettings.load(from: new.defaults) == AppSettings())
        old.defaults.set("root@marie.example", forKey: "remoteHost")
        Takeover.run(from: old.name, into: new.defaults, texts: german)
        #expect(AppSettings.load(from: new.defaults) == AppSettings())
    }

    @Test func doneOnce() throws {
        let old = Scratch(), new = Scratch()
        defer { old.remove(); new.remove() }
        old.defaults.set("/a", forKey: "repoPath")
        Takeover.run(from: old.name, into: new.defaults, texts: german)
        var settings = AppSettings.load(from: new.defaults)
        for installation in settings.installations { settings[installation.id] = nil }
        settings.serverControl = false
        settings.save(to: new.defaults)
        Takeover.run(from: old.name, into: new.defaults, texts: german)
        #expect(AppSettings.load(from: new.defaults).installations.isEmpty)
    }
}

@Suite struct StoredSettings {
    @Test func survive() {
        let suite = Scratch()
        defer { suite.remove() }
        var settings = AppSettings()
        settings.append(Installation(name: "A", address: "https://marie.example"))
        settings.append(Installation(name: "B", operation: .remoteProduction))
        settings.serverControl = true
        settings.standardID = settings.installations[1].id
        settings.fields.repoPath = "/a"
        settings.save(to: suite.defaults)
        #expect(AppSettings.load(from: suite.defaults) == settings)
    }

    @Test(arguments: ["not json", "[{\"name\": 1}]"])
    func unreadableListIsKept(_ raw: String) {
        let suite = Scratch()
        defer { suite.remove() }
        suite.defaults.set(Data(raw.utf8), forKey: "installations")
        var settings = AppSettings.load(from: suite.defaults)
        #expect(settings.listWasUnreadable)
        #expect(settings.installations.isEmpty)
        #expect(suite.defaults.data(forKey: "installationsUnreadable") == Data(raw.utf8))
        settings.append(Installation(name: "new"))
        settings.save(to: suite.defaults)
        #expect(suite.defaults.data(forKey: "installationsUnreadable") == Data(raw.utf8))
        // A second one does not replace the first.
        suite.defaults.set("other", forKey: "installations")
        _ = AppSettings.load(from: suite.defaults)
        #expect(suite.defaults.data(forKey: "installationsUnreadable") == Data(raw.utf8))
        #expect(suite.defaults.string(forKey: "installationsUnreadable2") == "other")
    }

    @Test func oneInstallationPerSetOfCommands() {
        var settings = AppSettings()
        settings.append(Installation(name: "A", operation: .development))
        settings.append(Installation(name: "B", operation: .development))
        #expect(settings.installations.map(\.operation) == [.development, nil])
        var second = settings.installations[1]
        second.operation = .development
        settings[second.id] = second
        #expect(settings.installations.map(\.operation) == [nil, .development])
    }

    @Test func theStandardIsNeverTheDevelopmentByItself() {
        var settings = AppSettings()
        settings.append(Installation(name: "Dev", isDevelopment: true))
        #expect(settings.standard == nil)
        settings.append(Installation(name: "A"))
        #expect(settings.standard?.name == "A")
        settings.standardID = settings.installations[0].id
        #expect(settings.standard?.name == "Dev")
        settings[settings.installations[0].id] = nil
        #expect(settings.standardID == nil)
        #expect(settings.standard?.name == "A")
    }

    @Test func commandsTakeTheAddressesOfTheOperatedInstallations() {
        var settings = AppSettings()
        settings.append(Installation(address: "http://localhost:4100", operation: .development))
        settings.append(Installation(address: "https://marie.example"))
        #expect(settings.commands.urlString(for: .development) == "http://localhost:4100")
        #expect(settings.commands.urlString(for: .localProduction) == CommandSettings.defaultProdURL)
        #expect(settings.commands.urlString(for: .remoteProduction) == "")
    }

    @Test(arguments: [
        ("https://marie.example/", false), ("https://MARIE.example/path", false), ("HTTPS://marie.example:443", false),
        ("http://marie.example", true), ("https://marie.example:444", true), ("https://other.example", true), ("", true),
    ])
    func anotherOriginGivesANewStore(_ address: String, _ renews: Bool) {
        var installation = Installation(address: "https://marie.example")
        let store = installation.storeID
        installation.setAddress(address)
        #expect((installation.storeID != store) == renews)
    }
}

@Suite struct StaleStores {
    @Test func rememberedForAnotherAddressAndForARemovalUntilForgotten() {
        let suite = Scratch()
        defer { suite.remove() }
        var settings = AppSettings()
        settings.append(Installation(address: "https://marie.example"))
        settings.append(Installation(address: "https://other.example"))
        let first = settings.installations[0], second = settings.installations[1]
        var changed = first
        changed.setAddress("https://marie.example/path")
        changed.name = "A"
        settings[first.id] = changed
        #expect(settings.staleStores.isEmpty)
        changed.setAddress("https://new.example")
        settings[first.id] = changed
        settings[second.id] = nil
        #expect(settings.staleStores == [first.storeID, second.storeID])
        settings.save(to: suite.defaults)
        var loaded = AppSettings.load(from: suite.defaults)
        #expect(loaded.staleStores == [first.storeID, second.storeID])
        loaded.forgetStaleStore(first.storeID)
        #expect(loaded.staleStores == [second.storeID])
    }
}

@Suite struct TakingOverAddresses {
    @Test func oldAddressesAreStoredAsOriginsAndRefusedOnesAsTheyWere() {
        let old = Scratch(), new = Scratch()
        defer { old.remove(); new.remove() }
        old.defaults.set("http://LOCALHOST:3950/", forKey: "prodURL")
        old.defaults.set("http://marie.example", forKey: "remoteURL")
        Takeover.run(from: old.name, into: new.defaults, texts: german)
        let addresses = AppSettings.load(from: new.defaults).installations.map(\.address)
        #expect(addresses == [CommandSettings.defaultDevURL, "http://localhost:3950", "http://marie.example"])
    }
}
