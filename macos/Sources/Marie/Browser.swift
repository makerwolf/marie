import AppKit
import MarieCore
import WebKit

/// All windows and tabs: opening, closing with the question about unsaved input, the tabs of last time and the cookie
/// stores. What it needs from the app comes in from outside, so that tests can stand in.
@MainActor
final class Browser {
    struct Environment {
        var texts: L10n
        var settings: () -> AppSettings
        var defaults: UserDefaults
        var downloadFolder: URL
        var openExternally: (URL) -> Void
        /// The person's answer to "discard the input of this page?".
        var confirmDiscard: (BrowserTab) async -> Bool
        var storeRemoved: (UUID) -> Void
        /// Nil where server control does not run the installation.
        var startServer: (Installation) -> (() -> Void)?
        /// Windows come and go: the app stands in the Dock while there is one.
        var windowOpened: (NSWindow) -> Void
        var windowClosed: (NSWindow) -> Void
        /// Where no installation can be opened: the first start or the settings.
        var nothingToOpen: () -> Void
        var model: () -> AppModel? = { nil }
    }

    private let environment: Environment
    private(set) var tabs: [BrowserTab] = []
    private var stores: [UUID: WKWebsiteDataStore] = [:]
    private var closeRequests: [BrowserTab] = []
    private var asking = false
    private var savePending = false
    /// While the tabs of last time are opened, and after the quit is settled, nothing is written over them.
    private var saveHeld = false

    init(_ environment: Environment) { self.environment = environment }

    var installations: [Installation] { environment.settings().installations.filter { $0.home != nil } }

    func title(_ installation: Installation) -> String {
        installation.name.isEmpty ? installation.address : installation.name
    }

    func tab(of window: NSWindow?) -> BrowserTab? { (window as? BrowserNSWindow)?.owner }

    /// What the area "Server" of a tab shows and runs.
    var model: AppModel? { environment.model() }

    var hasServerArea: Bool { !environment.settings().operated.isEmpty }

    func hasTabs(_ installation: UUID) -> Bool { tabs.contains { $0.installationID == installation } }

    // MARK: Opening

    /// Goes to the window of the installation, or opens one.
    func show(_ id: UUID) {
        let own = tabs.filter { $0.installationID == id }
        let ordered = NSApp.orderedWindows.compactMap { tab(of: $0) }.first { $0.installationID == id }
        if let found = ordered ?? own.first {
            if found.window.isMiniaturized { found.window.deminiaturize(nil) }
            // Going to an installation means going to its bookkeeping.
            found.area.show(false)
            front(found)
        } else {
            open(id)
        }
    }

    /// The standard installation, else the first that has an address.
    func showStandard() {
        let settings = environment.settings()
        let usable = installations
        guard let target = usable.first(where: { $0.id == settings.standard?.id }) ?? usable.first else {
            return environment.nothingToOpen()
        }
        show(target.id)
    }

    /// A window of its own, or a tab behind `anchor`.
    @discardableResult
    func open(_ id: UUID, url: URL? = nil, after anchor: BrowserTab? = nil, frame: String? = nil) -> BrowserTab? {
        guard let installation = environment.settings()[id], let home = installation.home,
              let address = url ?? home.url
        else { return nil }
        let page = BrowserPage(home: home, store: store(of: installation), downloadFolder: environment.downloadFolder, texts: environment.texts)
        page.webView.pageZoom = zoom(of: id)
        page.openExternally = environment.openExternally
        let tab = BrowserTab(installationID: id, page: page, browser: self, model: model)
        page.onChange = { [weak self, weak tab] in
            tab?.update()
            self?.scheduleSave()
        }
        page.onNewTab = { [weak self, weak tab] url in self?.open(id, url: url, after: tab) }
        tabs.append(tab)
        apply(installation, to: tab)
        environment.windowOpened(tab.window)
        if let anchor {
            anchor.window.addTabbedWindow(tab.window, ordered: .above)
            front(tab)
        } else {
            place(tab.window, frame: frame)
            // A new window stays one, whatever the system's preference for tabs.
            tab.window.tabbingMode = .disallowed
            front(tab)
            tab.window.tabbingMode = .automatic
        }
        page.load(address)
        scheduleSave()
        return tab
    }

    private func store(of installation: Installation) -> WKWebsiteDataStore {
        let store = stores[installation.storeID] ?? WKWebsiteDataStore(forIdentifier: installation.storeID)
        stores[installation.storeID] = store
        return store
    }

    /// The person's session there, for what the app itself sends.
    func cookies(of installation: Installation) async -> [HTTPCookie] {
        await store(of: installation).httpCookieStore.allCookies()
    }

    /// A page of the installation, as a tab of its window if there is one.
    func open(_ path: String, in id: UUID) {
        guard let home = environment.settings()[id]?.home, let url = URL(string: home.description + path) else { return }
        let shown = NSApp.orderedWindows.compactMap { tab(of: $0) }.first { $0.installationID == id }
        open(id, url: url, after: shown ?? tabs.first { $0.installationID == id })
    }

    private func front(_ tab: BrowserTab) {
        tab.window.tabGroup?.selectedWindow = tab.window
        tab.window.makeKeyAndOrderFront(nil)
        if tab.page.problem == nil, !tab.area.isShown { tab.window.makeFirstResponder(tab.page.webView) }
    }

    private func place(_ window: NSWindow, frame: String?) {
        if let frame, !NSRectFromString(frame).isEmpty {
            // A screen that is gone: AppKit moves the window back when it is shown.
            return window.setFrame(NSRectFromString(frame), display: false)
        }
        if let other = tabs.last(where: { $0.window !== window })?.window {
            window.setFrame(other.frame.offsetBy(dx: 24, dy: -24), display: false)
        } else {
            window.center()
        }
    }

    func newTab(after anchor: BrowserTab?) {
        guard let anchor else { return showStandard() }
        open(anchor.installationID, after: anchor)
    }

    func newWindow(like tab: BrowserTab?) {
        if let tab { open(tab.installationID) } else if let id = environment.settings().standard?.id ?? installations.first?.id {
            open(id)
        } else {
            environment.nothingToOpen()
        }
    }

    // MARK: The page

    /// The page shown, if it is one of the installation's; else its start.
    func openInBrowser(_ tab: BrowserTab) {
        let shown = tab.page.address.flatMap { Origin($0) == tab.page.home ? $0 : nil }
        if let url = shown ?? tab.page.home.url { environment.openExternally(url) }
    }

    func reload(_ tab: BrowserTab) {
        // Over a page that could not be loaded, this is the same attempt again.
        if tab.page.problem != nil { return tab.page.reload() }
        Task {
            if await mayClose([tab]) { tab.page.reload() }
        }
    }

    private static func zoomKey(_ id: UUID) -> String { "zoom-\(id.uuidString)" }

    private func zoom(of id: UUID) -> Double {
        let stored = environment.defaults.double(forKey: Self.zoomKey(id))
        return stored > 0 ? stored : 1
    }

    /// `step` 0 is the original size.
    func zoom(_ tab: BrowserTab, step: Int) {
        let steps = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
        let current = zoom(of: tab.installationID)
        let next = step == 0 ? 1 : (step > 0 ? steps.first { $0 > current + 0.001 } : steps.last { $0 < current - 0.001 }) ?? current
        environment.defaults.set(next, forKey: Self.zoomKey(tab.installationID))
        for other in tabs where other.installationID == tab.installationID { other.page.webView.pageZoom = next }
    }

    // MARK: Closing

    /// Closes after the question. Requests of one turn of the run loop are one: "Cancel" stops all of them.
    func requestClose(_ requested: [BrowserTab]) {
        guard !asking else { return }
        let first = closeRequests.isEmpty
        for tab in requested where !closeRequests.contains(where: { $0 === tab }) { closeRequests.append(tab) }
        guard first else { return }
        DispatchQueue.main.async {
            let batch = self.closeRequests
            self.closeRequests = []
            Task {
                if await self.mayClose(batch) { batch.forEach(self.close) }
            }
        }
    }

    /// One question per page that holds input.
    func mayClose(_ some: [BrowserTab]) async -> Bool {
        guard !asking else { return false }
        asking = true
        defer { asking = false }
        return await Closing.mayClose(
            some, holdsInput: { await $0.page.holdsInput() },
            confirm: { tab in
                tab.window.tabGroup?.selectedWindow = tab.window
                // The page that holds the input is shown with the question.
                tab.area.show(false)
                return await self.environment.confirmDiscard(tab)
            })
    }

    private func close(_ tab: BrowserTab) {
        guard let index = tabs.firstIndex(where: { $0 === tab }) else { return }
        tabs.remove(at: index)
        tab.area.close()
        tab.page.discard()
        tab.window.delegate = nil
        tab.window.close()
        tab.window.contentViewController = nil
        environment.windowClosed(tab.window)
        scheduleSave()
    }

    /// Before the address of an installation changes or it is removed. False: the person wants to keep its pages.
    func closeTabs(of installation: UUID) async -> Bool {
        let own = tabs.filter { $0.installationID == installation }
        guard await mayClose(own) else { return false }
        own.forEach(close)
        return true
    }

    /// Before the app ends. After "yes" the tabs are written down once more and then left alone.
    func mayQuit() async -> Bool {
        guard await mayClose(tabs) else { return false }
        save()
        saveHeld = true
        return true
    }

    // MARK: Settings

    func settingsChanged() {
        for tab in tabs {
            guard let installation = environment.settings()[tab.installationID] else { continue }
            apply(installation, to: tab)
        }
        // An address can change without being typed, as when another set of commands brings its own.
        let moved = tabs.filter { environment.settings()[$0.installationID].map(\.home) != $0.page.home }
        if !moved.isEmpty { requestClose(moved) }
    }

    private func apply(_ installation: Installation, to tab: BrowserTab) {
        tab.page.installationName = title(installation)
        tab.page.isDevelopment = installation.isDevelopment
        tab.page.startServer = environment.startServer(installation)
        tab.update()
    }

    /// Deletes the cookie stores that are no longer used; what fails is tried again at the next start.
    func removeStaleStores() async {
        for id in environment.settings().staleStores {
            guard !environment.settings().installations.contains(where: { $0.storeID == id }),
                  !tabs.contains(where: { $0.page.webView.configuration.websiteDataStore.identifier == id })
            else { continue }
            stores[id] = nil
            // A web view just closed may hold the store for a moment.
            for _ in 0..<10 {
                if !(await WKWebsiteDataStore.allDataStoreIdentifiers).contains(id) {
                    environment.storeRemoved(id)
                    break
                }
                try? await WKWebsiteDataStore.remove(forIdentifier: id)
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
    }

    // MARK: Tabs of last time

    func restore() {
        let saved = SavedTabs.load(from: environment.defaults).restorable(in: environment.settings())
        // Up to 2026.12.0-alpha.8 every address was written down as it was, also one with a token in it.
        saved.save(to: environment.defaults)
        guard !saved.windows.isEmpty else { return showStandard() }
        saveHeld = true
        for window in saved.windows {
            var opened: [BrowserTab] = []
            for url in window.tabs {
                if let tab = open(window.installation, url: url, after: opened.last, frame: window.frame) { opened.append(tab) }
            }
            if opened.indices.contains(window.selected) { front(opened[window.selected]) }
        }
        saveHeld = false
        scheduleSave()
    }

    func scheduleSave() {
        guard !savePending, !saveHeld else { return }
        savePending = true
        DispatchQueue.main.async {
            self.savePending = false
            if !self.saveHeld { self.save() }
        }
    }

    var openTabs: SavedTabs {
        var saved = SavedTabs()
        var seen: Set<ObjectIdentifier> = []
        for first in tabs where !seen.contains(ObjectIdentifier(first.window)) {
            let group = first.group.compactMap { tab(of: $0) }
            group.forEach { seen.insert(ObjectIdentifier($0.window)) }
            let selected = first.window.tabGroup?.selectedWindow ?? first.window
            saved.windows.append(SavedTabs.Window(
                installation: first.installationID, frame: NSStringFromRect(selected.frame),
                tabs: group.compactMap(\.page.address), selected: group.firstIndex { $0.window === selected } ?? 0))
        }
        return saved
    }

    /// Only what may be opened again: an invitation, a sign-in or a page of the bank is not written down at all.
    private func save() { openTabs.restorable(in: environment.settings()).save(to: environment.defaults) }
}
