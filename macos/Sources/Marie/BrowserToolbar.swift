import AppKit
import MarieCore

/// Back, forward, reload, the choice of the installation and the way into the browser. No address field.
@MainActor
final class BrowserToolbar: NSObject, NSToolbarDelegate, NSMenuDelegate {
    weak var tab: BrowserTab?
    private var items: [NSToolbarItem.Identifier: NSToolbarItem] = [:]
    private let choice = NSPopUpButton(frame: .zero, pullsDown: false)

    private static let back = NSToolbarItem.Identifier("back")
    private static let forward = NSToolbarItem.Identifier("forward")
    private static let reload = NSToolbarItem.Identifier("reload")
    private static let installation = NSToolbarItem.Identifier("installation")
    private static let browser = NSToolbarItem.Identifier("openInBrowser")

    func attach(to window: NSWindow) {
        let toolbar = NSToolbar(identifier: "marie")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        window.toolbar = toolbar
        window.toolbarStyle = .unified
    }

    func update() {
        guard let page = tab?.page else { return }
        items[Self.back]?.isEnabled = page.canGoBack
        items[Self.forward]?.isEnabled = page.canGoForward
        fill()
    }

    private func fill() {
        guard let tab, let browser = tab.browser else { return }
        choice.removeAllItems()
        for installation in browser.installations {
            // Not `addItem(withTitle:)`, which drops an entry of the same name.
            let item = NSMenuItem(title: browser.title(installation), action: nil, keyEquivalent: "")
            item.representedObject = installation.id
            choice.menu?.addItem(item)
            if installation.id == tab.installationID { choice.select(item) }
        }
    }

    @objc private func chosen() {
        guard let tab, let id = choice.selectedItem?.representedObject as? UUID else { return }
        // This window stays with its installation.
        fill()
        if id != tab.installationID { tab.browser?.show(id) }
    }

    @objc private func goBack() { tab?.page.goBack() }
    @objc private func goForward() { tab?.page.goForward() }
    @objc private func reloadPage() { if let tab { tab.browser?.reload(tab) } }
    @objc private func openInBrowser() { if let tab { tab.browser?.openInBrowser(tab) } }

    // MARK: NSToolbarDelegate

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [Self.back, Self.forward, Self.reload, .flexibleSpace, Self.installation, Self.browser]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    func toolbar(
        _ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        guard let texts = tab?.page.texts else { return nil }
        let item = NSToolbarItem(itemIdentifier: id)
        func button(_ symbol: String, _ label: String, _ action: Selector) {
            item.label = label
            item.toolTip = label
            item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
            item.target = self
            item.action = action
            item.isBordered = true
            item.autovalidates = false
        }
        switch id {
        case Self.back:
            button("chevron.left", texts.back, #selector(goBack))
            item.isNavigational = true
            item.isEnabled = false
        case Self.forward:
            button("chevron.right", texts.forward, #selector(goForward))
            item.isNavigational = true
            item.isEnabled = false
        case Self.reload:
            button("arrow.clockwise", texts.reload, #selector(reloadPage))
            item.isNavigational = true
        case Self.installation:
            choice.target = self
            choice.action = #selector(chosen)
            choice.setAccessibilityLabel(texts.installationChoice)
            fill()
            item.label = texts.installationChoice
            item.view = choice
        default:
            button("safari", texts.openInBrowser, #selector(openInBrowser))
        }
        items[id] = item
        return item
    }
}
