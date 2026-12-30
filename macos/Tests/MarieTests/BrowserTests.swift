import AppKit
import MarieCore
import Testing
import WebKit

@testable import Marie

/// What a test sees of the app around the windows.
@MainActor
final class Stage {
    var settings = AppSettings()
    var model: AppModel?
    var asked: [String] = []
    var discard = false
    var external: [URL] = []
    var nothing = 0
    let server: TestServer
    private let second: TestServer
    let defaults: UserDefaults
    private let removeDefaults: () -> Void
    private(set) var browser: Browser!

    init() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        keepRunLoopGoing
        let page: @Sendable (TestServer.Request) -> TestServer.Response = { request in
            .html("""
            <title>\(request.path)</title>
            <script>
            var dirty = false;
            window.addEventListener('beforeunload', (event) => { if (dirty) event.preventDefault(); });
            </script>
            """)
        }
        server = try TestServer(page)
        second = try TestServer(page)
        (defaults, removeDefaults) = scratchDefaults()
        settings.append(Installation(name: "Büro", address: Origin(server.url)!.description))
        settings.append(Installation(name: "Test", address: Origin(second.url)!.description, isDevelopment: true))
        browser = make()
    }

    func make() -> Browser {
        Browser(Browser.Environment(
            texts: L10n(preferredLanguages: ["de"]),
            settings: { self.settings }, defaults: defaults,
            downloadFolder: FileManager.default.temporaryDirectory,
            openExternally: { self.external.append($0) },
            confirmDiscard: { tab in
                self.asked.append(tab.page.title)
                return self.discard
            },
            storeRemoved: { self.settings.forgetStaleStore($0) },
            startServer: { _ in nil },
            // Invisible: the tests run on a person's screen.
            windowOpened: { $0.alphaValue = 0 }, windowClosed: { _ in },
            nothingToOpen: { self.nothing += 1 },
            model: { self.model }))
    }

    var office: UUID { settings.installations[0].id }
    var test: UUID { settings.installations[1].id }

    func loaded(_ tabs: [BrowserTab]) async -> Bool {
        await wait(until: { tabs.allSatisfy { !$0.page.title.isEmpty } })
    }

    func end() async {
        browser.tabs.forEach { $0.page.discard(); $0.window.delegate = nil; $0.window.close() }
        let stores = settings.installations.map(\.storeID) + settings.staleStores
        browser = nil
        server.stop()
        second.stop()
        removeDefaults()
        for id in stores { await removeStore(id) }
    }
}

@MainActor
@Suite(.serialized) struct Windows {
    @Test func tabsOfOneInstallationShareAWindowAndAnotherHasItsOwn() async throws {
        let stage = try Stage()
        let browser: Browser = stage.browser
        browser.show(stage.office)
        let first = try #require(browser.tabs.first)
        browser.newTab(after: first)
        browser.show(stage.test)
        #expect(browser.tabs.count == 3)
        #expect(first.group.count == 2)
        #expect(browser.tabs[2].group.count == 1)
        #expect(browser.tabs[2].page.isDevelopment)
        #expect(first.window.tabbingIdentifier != browser.tabs[2].window.tabbingIdentifier)
        // Choosing it again goes to its window.
        browser.show(stage.office)
        #expect(browser.tabs.count == 3)
        browser.newWindow(like: first)
        #expect(browser.tabs.count == 4)
        #expect(browser.tabs[3].group.count == 1)
        #expect(await stage.loaded(browser.tabs))
        #expect(await wait(until: { first.window.title == "/" }))
        await stage.end()
    }

    @Test func oneCancelStopsTheClosingOfAll() async throws {
        let stage = try Stage()
        let browser: Browser = stage.browser
        browser.show(stage.office)
        browser.newTab(after: browser.tabs[0])
        browser.newTab(after: browser.tabs[1])
        #expect(await stage.loaded(browser.tabs))
        let tabs = browser.tabs
        _ = try await script(tabs[0].page, "dirty = true")
        _ = try await script(tabs[2].page, "dirty = true")

        tabs[0].closeWindow()
        #expect(await wait(until: { !stage.asked.isEmpty }))
        try await Task.sleep(for: .milliseconds(200))
        #expect(stage.asked.count == 1)
        #expect(browser.tabs.count == 3)

        // ⌘W and the cross of a tab come this way.
        tabs[1].window.performClose(nil)
        #expect(await wait(until: { browser.tabs.count == 2 }))
        #expect(stage.asked.count == 1)

        // "Close other tabs" of AppKit asks them one by one in one turn.
        _ = browser.tabs[1].window.perform(NSSelectorFromString("performCloseOtherTabs:"), with: nil)
        #expect(await wait(1, until: { browser.tabs.count == 1 }) == false)
        #expect(stage.asked.count == 2)
        #expect(browser.tabs.count == 2)

        #expect(await browser.mayQuit() == false)
        #expect(stage.asked.count == 3)
        stage.discard = true
        browser.tabs[0].closeWindow()
        #expect(await wait(until: { browser.tabs.isEmpty }))
        #expect(stage.asked.count == 5)
        await stage.end()
    }

    @Test func tabsComeBackAtTheNextStart() async throws {
        let stage = try Stage()
        let browser: Browser = stage.browser
        browser.show(stage.office)
        browser.open(stage.office, url: stage.server.url.appending(path: "receipts"), after: browser.tabs[0])
        browser.open(stage.office, url: stage.server.url.appending(path: "sign-in"), after: browser.tabs[1])
        browser.show(stage.test)
        #expect(await stage.loaded(browser.tabs))
        browser.tabs[0].window.tabGroup?.selectedWindow = browser.tabs[1].window
        #expect(await browser.mayQuit())

        let next = stage.make()
        next.restore()
        #expect(next.tabs.map { $0.page.address?.path } == ["/", "/receipts", "/"])
        #expect(next.tabs[0].group.count == 2)
        #expect(next.tabs[0].window.tabGroup?.selectedWindow === next.tabs[1].window)
        next.tabs.forEach { $0.page.discard(); $0.window.delegate = nil; $0.window.close() }
        await stage.end()
    }

    @Test func whatMayNotBeOpenedAgainIsNotWrittenDown() async throws {
        let stage = try Stage()
        func written() -> String { stage.defaults.data(forKey: "openTabs").map { String(decoding: $0, as: UTF8.self) } ?? "" }
        // As an older version left it.
        SavedTabs(windows: [.init(installation: stage.office, frame: "", tabs: [
            stage.server.url.appending(path: "invitation/old-token"), URL(string: "https://bank.example/?code=old-token")!,
        ], selected: 0)]).save(to: stage.defaults)
        #expect(written().contains("old-token"))
        let browser: Browser = stage.browser
        browser.restore()
        #expect(!written().contains("old-token"))
        browser.open(stage.office, url: stage.server.url.appending(path: "invitation/new-token"), after: browser.tabs[0])
        browser.open(stage.office, url: stage.server.url.appending(path: "receipts"), after: browser.tabs[1])
        #expect(await stage.loaded(browser.tabs))
        #expect(await wait(until: { written().contains("receipts") }))
        #expect(browser.openTabs.windows.first?.tabs.count == 3)
        #expect(!written().contains("token"))
        await stage.end()
    }

    @Test func withoutSavedTabsTheStandardOpens() async throws {
        let stage = try Stage()
        stage.browser.restore()
        #expect(stage.browser.tabs.map(\.installationID) == [stage.office])
        await stage.end()
    }

    @Test func anOldStoreIsDeletedOnceItsPagesAreGone() async throws {
        let stage = try Stage()
        let browser: Browser = stage.browser
        browser.show(stage.office)
        #expect(await stage.loaded(browser.tabs))
        let old = try #require(stage.settings[stage.office]).storeID
        #expect(await WKWebsiteDataStore.allDataStoreIdentifiers.contains(old))

        #expect(await browser.closeTabs(of: stage.office))
        var changed = try #require(stage.settings[stage.office])
        changed.setAddress("https://marie.example")
        stage.settings[changed.id] = changed
        #expect(stage.settings.staleStores == [old])
        await browser.removeStaleStores()
        #expect(stage.settings.staleStores.isEmpty)
        #expect(await WKWebsiteDataStore.allDataStoreIdentifiers.contains(old) == false)
        await stage.end()
    }

    @Test func theZoomIsKeptPerInstallation() async throws {
        let stage = try Stage()
        let browser: Browser = stage.browser
        browser.show(stage.office)
        browser.zoom(browser.tabs[0], step: 1)
        browser.newTab(after: browser.tabs[0])
        browser.show(stage.test)
        #expect(browser.tabs.map { $0.page.webView.pageZoom } == [1.1, 1.1, 1])
        browser.zoom(browser.tabs[0], step: 0)
        #expect(browser.tabs[1].page.webView.pageZoom == 1)
        await stage.end()
    }
}

@MainActor
@Suite struct FirstStarting {
    @Test func saysWhatIsWrongAndStoresOnlyWhatFits() async {
        let first = FirstStart(texts: L10n(preferredLanguages: ["de"]))
        var stored: [(String, String)] = []
        var answer = ServerProbe.noAnswer
        first.probe = { _ in answer }
        first.store = { stored.append(($0, $1.description)) }
        first.address = "http://marie.example"
        await first.connect()
        #expect(first.state == .refused(first.texts.addressProblem(.insecure), maySave: false))
        first.address = "marie.example"
        await first.connect()
        #expect(first.state == .refused(first.texts.probeNoAnswer, maySave: true))
        first.saveAnyway()
        answer = .notMarie
        await first.connect()
        #expect(first.state == .refused(first.texts.probeNotMarie, maySave: false))
        answer = .marie
        first.name = " "
        await first.connect()
        #expect(stored.map(\.0) == ["MARIE", "MARIE"])
        #expect(stored.map(\.1) == ["https://marie.example", "https://marie.example"])
    }
}
