import MobileCore
import Observation
import ScanFeature
import WebFeature

/// The areas the first screen leads to. A native area (invoices, estimates, the calculator: ADR-0078) becomes a case here and
/// a target of its own in Packages/MarieMobile; until then its pages are those of the web app.
enum Area: Hashable {
    case bookkeeping
}

/// Puts the parts together: one connection, used by every area.
@MainActor
@Observable
final class AppModel {
    let connection: Connection
    let sender: Sender
    let scan: ScanFlow
    var path: [Area] = []
    private(set) var page: WebPage?
    @ObservationIgnored private var pageServer: Server?

    init() {
        let connection = Connection()
        self.connection = connection
        let sender = Sender(server: { connection.server }, cookies: { await connection.cookies() })
        self.sender = sender
        scan = ScanFlow(draft: ScanDraft(), sender: sender)
        connection.onSessionChange = { sender.send() }
        serverChanged()
    }

    func becameActive() {
        sender.send()
        Task { await connection.refresh() }
    }

    /// The page of the old server goes with it.
    func serverChanged() {
        guard connection.server != pageServer else { return }
        pageServer = connection.server
        page = nil
        if let home = connection.server?.home, let store = connection.dataStore { page = WebPage(home: home, store: store) }
        sender.send()
    }

    func open(receipt id: String) {
        path = [.bookkeeping]
        Task { await page?.open("/receipts/\(id.lowercased())") }
    }
}
