import Foundation

/// One MARIE the person opens, and, if it is operated from this Mac, which set of commands belongs to it.
public struct Installation: Codable, Equatable, Identifiable, Sendable {
    public var id: UUID
    public var name: String
    public private(set) var address: String
    /// The identifier of its cookie store: a new one for another origin, so no sign-in is carried to another server.
    public private(set) var storeID: UUID
    public var operation: MarieEnvironment?
    public var isDevelopment: Bool

    public init(
        name: String = "", address: String = "", operation: MarieEnvironment? = nil, isDevelopment: Bool = false
    ) {
        id = UUID()
        self.name = name
        self.address = address
        storeID = UUID()
        self.operation = operation
        self.isDevelopment = isDevelopment
    }

    public mutating func setAddress(_ new: String) {
        if Self.origin(of: new) != Self.origin(of: address) { storeID = UUID() }
        address = new
    }

    /// Where its windows go: nil without an address that may be opened.
    public var home: Origin? {
        try? TypedAddress.origin(CommandSettings.effectiveAddress(address, operation: operation))
    }

    private static func origin(of address: String) -> String {
        Validation.webURL(address).flatMap(Origin.init)?.description ?? address
    }
}

/// Everything the app stores.
public struct AppSettings: Equatable, Sendable {
    public private(set) var installations: [Installation] = []
    public var serverControl = false
    /// The person's choice; see `standard`.
    public var standardID: UUID?
    /// Opens the scan from any program; none until the person chooses one.
    public var scanShortcut: Shortcut?
    /// The command fields, without the addresses.
    public var fields = CommandSettings()
    /// The stored list could not be read; it was kept under `unreadableKey`.
    public private(set) var listWasUnreadable = false
    /// Cookie stores no installation uses any more and that are still to be deleted.
    public private(set) var staleStores: [UUID] = []

    static let installationsKey = "installations"
    static let unreadableKey = "installationsUnreadable"
    private static let serverControlKey = "serverControl"
    private static let scanShortcutKey = "scanShortcut"
    private static let standardKey = "standardInstallation"
    private static let staleKey = "staleStores"

    public init() {}

    public static func load(from defaults: UserDefaults) -> AppSettings {
        var settings = AppSettings()
        settings.fields = CommandSettings.load(from: defaults)
        settings.serverControl = defaults.bool(forKey: serverControlKey)
        settings.scanShortcut = defaults.data(forKey: scanShortcutKey)
            .flatMap { try? JSONDecoder().decode(Shortcut.self, from: $0) }
        settings.standardID = defaults.string(forKey: standardKey).flatMap(UUID.init)
        settings.staleStores = (defaults.stringArray(forKey: staleKey) ?? []).compactMap(UUID.init)
        if let stored = defaults.object(forKey: installationsKey) {
            if let data = stored as? Data, let list = try? JSONDecoder().decode([Installation].self, from: data) {
                for installation in list { settings.append(installation) }
            } else {
                settings.listWasUnreadable = true
                keep(stored, in: defaults)
            }
        }
        return settings
    }

    /// Puts an unreadable value aside, without replacing one put aside before.
    private static func keep(_ value: Any, in defaults: UserDefaults) {
        var key = unreadableKey
        var number = 1
        while let kept = defaults.object(forKey: key) {
            if (kept as AnyObject).isEqual(value) { return }
            number += 1
            key = "\(unreadableKey)\(number)"
        }
        defaults.set(value, forKey: key)
    }

    public func save(to defaults: UserDefaults) {
        fields.save(to: defaults)
        defaults.set(serverControl, forKey: Self.serverControlKey)
        defaults.set(scanShortcut.flatMap { try? JSONEncoder().encode($0) }, forKey: Self.scanShortcutKey)
        defaults.set(standardID?.uuidString, forKey: Self.standardKey)
        defaults.set(staleStores.map(\.uuidString), forKey: Self.staleKey)
        if let data = try? JSONEncoder().encode(installations) { defaults.set(data, forKey: Self.installationsKey) }
    }

    // MARK: List

    public subscript(id: UUID) -> Installation? {
        get { installations.first { $0.id == id } }
        set {
            guard let index = installations.firstIndex(where: { $0.id == id }) else { return }
            let store = installations[index].storeID
            if newValue?.storeID != store { staleStores.append(store) }
            if let newValue {
                installations[index] = newValue
                if let operation = newValue.operation { release(operation, except: id) }
            } else {
                installations.remove(at: index)
                if standardID == id { standardID = nil }
            }
        }
    }

    public mutating func forgetStaleStore(_ id: UUID) {
        staleStores.removeAll { $0 == id }
    }

    public mutating func append(_ installation: Installation) {
        var installation = installation
        // At most one installation per set of commands.
        if let operation = installation.operation, self.installation(for: operation) != nil { installation.operation = nil }
        installations.append(installation)
    }

    private mutating func release(_ operation: MarieEnvironment, except id: UUID) {
        for index in installations.indices where installations[index].id != id && installations[index].operation == operation {
            installations[index].operation = nil
        }
    }

    public func installation(for environment: MarieEnvironment) -> Installation? {
        installations.first { $0.operation == environment }
    }

    /// The installations the server control runs; none while it is off.
    public var operated: [Installation] {
        serverControl ? installations.filter { $0.operation != nil } : []
    }

    /// Where a file without a window goes: the person's choice, else the first one that is not marked as development.
    public var standard: Installation? {
        installations.first { $0.id == standardID } ?? installations.first { !$0.isDevelopment }
    }

    /// The command fields together with the addresses of the operated installations, as `Plans` takes them.
    public var commands: CommandSettings {
        var commands = fields
        commands.addresses = [:]
        for installation in installations {
            if let operation = installation.operation { commands.addresses[operation] = installation.address }
        }
        return commands
    }
}
