import AppKit
import MarieCore

/// Back, forward, reload, the choice of the installation and the way into the browser. No address field.
@MainActor
final class BrowserToolbar: NSObject, NSToolbarDelegate, NSMenuDelegate {
    weak var tab: BrowserTab?
    private var items: [NSToolbarItem.Identifier: NSToolbarItem] = [:]
    private let choice = NSPopUpButton(frame: .zero, pullsDown: false)
    private var areas: NSSegmentedControl?
    private weak var toolbar: NSToolbar?

    private static let back = NSToolbarItem.Identifier("back")
    private static let forward = NSToolbarItem.Identifier("forward")
    private static let reload = NSToolbarItem.Identifier("reload")
    private static let scan = NSToolbarItem.Identifier("scan")
    private static let area = NSToolbarItem.Identifier("area")
    private static let installation = NSToolbarItem.Identifier("installation")
    private static let browser = NSToolbarItem.Identifier("openInBrowser")

    func attach(to window: NSWindow) {
        let toolbar = NSToolbar(identifier: "marie")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.centeredItemIdentifiers = [Self.area]
        window.toolbar = toolbar
        self.toolbar = toolbar
        window.toolbarStyle = .unified
    }

    func update() {
        guard let tab else { return }
        placeAreaSwitch()
        areas?.selectedSegment = tab.area.isShown ? 1 : 0
        // Nothing acts on a page that lies hidden.
        let shown = !tab.area.isShown
        items[Self.back]?.isEnabled = shown && tab.page.canGoBack
        items[Self.forward]?.isEnabled = shown && tab.page.canGoForward
        items[Self.reload]?.isEnabled = shown
        fill()
        fitTitle()
    }

    /// Beside the switch a narrow window has no room for the title: AppKit would move the installations into the
    /// overflow menu. The title stays that of the tab and the window.
    func fitTitle() {
        guard let window = tab?.window else { return }
        let crowded = tab?.browser?.hasServerArea == true && window.frame.width < 830
        window.titleVisibility = crowded ? .hidden : .visible
    }

    /// The switch exists only where there is a server area. AppKit repeats a change in every toolbar of the same name.
    private func placeAreaSwitch() {
        guard let toolbar, let browser = tab?.browser else { return }
        let index = toolbar.items.firstIndex { $0.itemIdentifier == Self.area }
        if !browser.hasServerArea {
            if let index { toolbar.removeItem(at: index) }
        } else if index == nil, let space = toolbar.items.firstIndex(where: { $0.itemIdentifier == .flexibleSpace }) {
            toolbar.insertItem(withItemIdentifier: Self.area, at: space)
        }
    }

    @objc private func areaChosen(_ control: NSSegmentedControl) {
        tab?.area.show(control.selectedSegment == 1)
        // As the area is, also where it refused.
        update()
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

    /// From the button below it, from the overflow menu at the pointer.
    @objc private func scan(_ sender: Any?) {
        guard let tab, let scan = tab.browser?.model?.phoneScan else { return }
        if let button = sender as? NSButton {
            scan.popUp(for: tab.installationID, at: NSPoint(x: 0, y: button.bounds.maxY + 4), in: button)
        } else {
            scan.popUp(for: tab.installationID)
        }
    }

    // MARK: NSToolbarDelegate

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [Self.back, Self.forward, Self.reload, .flexibleSpace, Self.scan, Self.installation, Self.browser]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar) + [Self.area]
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
        case Self.scan:
            let button = NSButton(
                image: NSImage(systemSymbolName: "doc.viewfinder", accessibilityDescription: texts.scanFromPhone) ?? NSImage(),
                target: self, action: #selector(scan))
            button.bezelStyle = .toolbar
            button.setAccessibilityLabel(texts.scanFromPhone)
            item.label = texts.scan
            item.toolTip = texts.scanFromPhone
            item.view = button
            let entry = NSMenuItem(title: texts.scanFromPhone, action: #selector(scan), keyEquivalent: "")
            entry.target = self
            item.menuFormRepresentation = entry
        case Self.area:
            let control = NSSegmentedControl(
                labels: [texts.bookkeeping, texts.servers], trackingMode: .selectOne, target: self,
                action: #selector(areaChosen))
            control.setAccessibilityLabel(texts.areaChoice)
            control.selectedSegment = tab?.area.isShown == true ? 1 : 0
            areas = control
            item.label = texts.areaChoice
            item.view = control
            item.visibilityPriority = .high
        case Self.installation:
            choice.target = self
            choice.action = #selector(chosen)
            choice.setAccessibilityLabel(texts.installationChoice)
            // A long name is cut rather than the whole choice moved into the overflow menu.
            choice.widthAnchor.constraint(lessThanOrEqualToConstant: 200).isActive = true
            (choice.cell as? NSPopUpButtonCell)?.lineBreakMode = .byTruncatingTail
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
