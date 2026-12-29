@_exported import MarieKit
import Foundation

/// The MARIE this iPhone works with. The identifier names its cookie store and is written on every scan meant for it, so
/// another address is another server: no sign-in and no receipt is carried over by itself.
public struct Server: Codable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public let address: String

    public init(_ origin: Origin) {
        id = UUID()
        address = origin.description
    }

    /// Nil only if the stored address was damaged.
    public var home: Origin? { try? TypedAddress.origin(address) }
    public var host: String { home?.host ?? address }
}
