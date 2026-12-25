import Foundation

/// The three sets of commands of the server control.
public enum MarieEnvironment: String, CaseIterable, Codable, Hashable, Sendable {
    case development
    case localProduction
    case remoteProduction
}

public enum MarieAction: String, CaseIterable, Sendable {
    case migrate, start, stop, restart, status, logs
    /// Development only.
    case buildWeb
    /// Production only.
    case update
    /// Remote production only.
    case ship

    public func isAvailable(in environment: MarieEnvironment) -> Bool {
        switch self {
        case .start, .stop, .restart, .status, .logs: true
        // A remote installation gets its migrations with "ship": `marie up` there applies only what its image already holds.
        case .migrate: environment != .remoteProduction
        case .buildWeb: environment == .development
        case .update: environment != .development
        case .ship: environment == .remoteProduction
        }
    }

    /// Actions that interrupt or change a production installation ask first.
    public func needsConfirmation(in environment: MarieEnvironment) -> Bool {
        guard environment != .development else { return false }
        switch self {
        case .stop, .restart, .update, .ship: return true
        default: return false
        }
    }

    /// Whether the output window opens at once; else it opens only when the action fails.
    public var opensOutput: Bool {
        switch self {
        case .start, .stop, .restart: false
        case .migrate, .status, .logs, .buildWeb, .update, .ship: true
        }
    }
}

public enum HealthState: Equatable, Sendable {
    case running
    case stopped
    case unknown
}
