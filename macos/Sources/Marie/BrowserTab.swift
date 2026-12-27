import AppKit
import MarieCore
import SwiftUI

/// The window of a tab. The methods give the tab bar its "+".
final class BrowserNSWindow: NSWindow {
    weak var owner: BrowserTab?

    override func newWindowForTab(_ sender: Any?) {
        owner?.browser?.newTab(after: owner)
    }

    /// A scan started from this window goes to its installation.
    override func validRequestor(
        forSendType sendType: NSPasteboard.PasteboardType?, returnType: NSPasteboard.PasteboardType?
    ) -> Any? {
        owner?.browser?.model?.phoneScan.receiver(send: sendType, returning: returnType, for: owner?.installationID)
            ?? super.validRequestor(forSendType: sendType, returnType: returnType)
    }
}

/// One tab: a window in AppKit's own tab bar, with its page and toolbar.
@MainActor
final class BrowserTab: NSObject, NSWindowDelegate {
    let window: BrowserNSWindow
    let page: BrowserPage
    let installationID: UUID
    let area = ServerArea()
    weak var browser: Browser?
    private let toolbar: BrowserToolbar

    init(installationID: UUID, page: BrowserPage, browser: Browser, model: AppModel? = nil) {
        self.installationID = installationID
        self.page = page
        self.browser = browser
        window = BrowserNSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        toolbar = BrowserToolbar()
        super.init()
        area.tab = self
        let content = NSHostingController(rootView: BrowserContent(page: page, area: area, model: model))
        content.sizingOptions = []
        window.contentViewController = content
        window.setContentSize(NSSize(width: 1180, height: 800))
        window.contentMinSize = NSSize(width: 640, height: 420)
        window.owner = self
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        // Tabs only of the same installation.
        window.tabbingIdentifier = "marie-\(installationID.uuidString)"
        toolbar.tab = self
        toolbar.attach(to: window)
    }

    /// The tabs of this tab's window, in their order.
    var group: [NSWindow] { window.tabbedWindows ?? [window] }

    func update() {
        window.title = page.shownTitle
        if browser?.hasServerArea == false { area.show(false) }
        toolbar.update()
    }

    /// The window with all its tabs.
    func closeWindow() {
        browser?.requestClose(group.compactMap { ($0 as? BrowserNSWindow)?.owner })
    }

    // MARK: NSWindowDelegate

    /// Never at once: the page is asked first. Several tabs closed together arrive one by one and are asked as one.
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        browser?.requestClose([self])
        return browser == nil
    }

    func windowDidResize(_ notification: Notification) { toolbar.fitTitle() }
    func windowDidMove(_ notification: Notification) { browser?.scheduleSave() }
    func windowDidEndLiveResize(_ notification: Notification) { browser?.scheduleSave() }
    func windowDidBecomeKey(_ notification: Notification) { browser?.scheduleSave() }
}
