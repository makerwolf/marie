import Foundation
import Observation
import WebKit

/// Which server, and who is signed in to it. The person signs in in the web view; every area of the app then works with that
/// session, through the command layer of the server like the web app (ADR-0011).
@MainActor
@Observable
public final class Connection: NSObject, WKHTTPCookieStoreObserver {
    public enum Account: Equatable, Sendable {
        case unknown, signedOut, unreachable
        case signedIn(organization: String, scopes: Set<String>)

        /// Whether this account may do it, as far as is known: the server decides in the end.
        public func may(_ scope: String) -> Bool {
            if case .signedIn(_, let scopes) = self { scopes.contains(scope) } else { true }
        }
    }

    public enum Problem: Error, Equatable {
        case address(AddressProblem)
        case noAnswer, notMarie, untrusted
    }

    public private(set) var server: Server?
    public private(set) var account: Account = .unknown
    /// Called when the session may have changed: what waited for a sign-in can go.
    @ObservationIgnored public var onSessionChange: () -> Void = {}

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var store: WKWebsiteDataStore?
    @ObservationIgnored private var checking: Task<Void, Never>?
    @ObservationIgnored private var lastSession: String?

    private static let serverKey = "server", staleKey = "staleStores"

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        server = defaults.data(forKey: Self.serverKey).flatMap { try? JSONDecoder().decode(Server.self, from: $0) }
        super.init()
        observeStore()
        removeStaleStores()
    }

    // MARK: Server

    /// Checks what answers there and takes it. `anyway`: also if nothing answers, as when the server is off just now.
    public func connect(_ typed: String, anyway: Bool = false) async throws(Problem) {
        let origin: Origin
        do { origin = try TypedAddress.origin(typed) } catch { throw .address(error) }
        switch await HealthCheck.probe(origin) {
        case .marie: break
        case .noAnswer: if !anyway { throw .noAnswer }
        case .notMarie: throw .notMarie
        case .untrusted: throw .untrusted
        }
        guard origin != server?.home else { return }
        if let old = server?.id { stale.append(old.uuidString) }
        store?.httpCookieStore.remove(self)
        let new = Server(origin)
        defaults.set(try? JSONEncoder().encode(new), forKey: Self.serverKey)
        account = .unknown
        lastSession = nil
        server = new
        observeStore()
    }

    private var stale: [String] {
        get { defaults.stringArray(forKey: Self.staleKey) ?? [] }
        set { defaults.set(newValue, forKey: Self.staleKey) }
    }

    /// The sign-ins of servers left behind; at a start, when no web view uses them.
    private func removeStaleStores() {
        for id in stale {
            guard let uuid = UUID(uuidString: id), uuid != server?.id else { continue }
            WKWebsiteDataStore.remove(forIdentifier: uuid) { [weak self] error in
                MainActor.assumeIsolated { if error == nil { self?.stale.removeAll { $0 == id } } }
            }
        }
    }

    // MARK: Session

    public var dataStore: WKWebsiteDataStore? {
        if let store { return store }
        store = server.map { WKWebsiteDataStore(forIdentifier: $0.id) }
        return store
    }

    private func observeStore() {
        store = nil
        dataStore?.httpCookieStore.add(self)
    }

    public func cookies() async -> [HTTPCookie] { await dataStore?.httpCookieStore.allCookies() ?? [] }

    nonisolated public func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        Task { @MainActor in
            let all = await cookies()
            // The store also holds the cookies of other sites, such as a bank's sign-in.
            let session = server?.home.flatMap { SessionRequest.session(in: all, at: $0) }
            guard session != lastSession else { return }
            lastSession = session
            await refresh()
            onSessionChange()
        }
    }

    /// Asks the server who is signed in.
    public func refresh() async {
        guard let home = server?.home else { return account = .unknown }
        let id = server?.id
        let found = await Self.account(at: home, cookies: await cookies())
        if id == server?.id { account = found }
    }

    static func account(at home: Origin, cookies: [HTTPCookie]) async -> Account {
        guard let request = SessionRequest.make("GET", "/api/auth/session", to: home, cookies: cookies) else { return .signedOut }
        guard let answer = try? await SessionRequest.send(request) else { return .unreachable }
        return account(status: answer.status, body: answer.body)
    }

    static func account(status: Int, body: Data) -> Account {
        if status == 401 { return .signedOut }
        guard status == 200, let view = try? JSONDecoder().decode(SessionView.self, from: body) else { return .unreachable }
        return .signedIn(organization: view.organization.name, scopes: Set(view.scopes))
    }

    private struct SessionView: Decodable {
        struct Organization: Decodable { let name: String }
        let organization: Organization
        let scopes: [String]
    }
}
