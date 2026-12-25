import Foundation

/// Why a page is not shown.
public enum LoadProblem: Equatable, Sendable {
    case unreachable
    /// The Mac does not trust the certificate. There is no way past it.
    case certificate
    /// The web content process ended again right after it was loaded anew.
    case crashed
    case other(String)

    /// Nil for what is no error: a load that was cancelled, refused by the rules or turned into a download.
    public static func of(_ error: any Error) -> LoadProblem? {
        let error = error as NSError
        if error.domain == "WebKitErrorDomain" && (error.code == 102 || error.code == 204) { return nil }
        guard error.domain == NSURLErrorDomain else { return .other(error.localizedDescription) }
        switch error.code {
        case NSURLErrorCancelled: return nil
        case NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateUntrusted,
             NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorServerCertificateNotYetValid:
            return .certificate
        case NSURLErrorTimedOut, NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost,
             NSURLErrorDNSLookupFailed, NSURLErrorNotConnectedToInternet:
            return .unreachable
        default: return .other(error.localizedDescription)
        }
    }
}

/// A page whose web content process ended is loaded again, but not over and over.
public struct CrashGuard: Sendable {
    private var last: Date?

    public init() {}

    public mutating func mayReload(now: Date = Date()) -> Bool {
        defer { last = now }
        return last.map { now.timeIntervalSince($0) > 60 } ?? true
    }
}
