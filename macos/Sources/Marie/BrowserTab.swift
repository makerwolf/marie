import AppKit
import MarieCore
import SwiftUI

/// The window of a tab. The methods give the tab bar its "+".
final class BrowserNSWindow: NSWindow {
    weak var owner: BrowserTab?

    override func newWindowForTab(_ sender: Any?) {
        owner?.browser?.newTab(after: owner)
    }
}

/// One tab: a window in AppKit's own tab bar, with its page and toolbar.
@MainActor
final class BrowserTab: NSObject, NSWindowDelegate {
    let window: BrowserNSWindow
    let page: BrowserPage
    let installationID: UUID
    weak var browser: Browser?
    private let toolbar: BrowserToolbar

    init(installationID: UUID, page: BrowserPage, browser: Browser) {
        self.installationID = installationID
        self.page = page
        self.browser = browser
        window = BrowserNSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        toolbar = BrowserToolbar()
        super.init()
        let content = NSHostingController(rootView: BrowserContent(page: page))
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

    func windowDidMove(_ notification: Notification) { browser?.scheduleSave() }
    func windowDidEndLiveResize(_ notification: Notification) { browser?.scheduleSave() }
    func windowDidBecomeKey(_ notification: Notification) { browser?.scheduleSave() }
}
