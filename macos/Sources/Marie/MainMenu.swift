import AppKit
import MarieCore

/// The app's menu: seen while a window is open. A key goes to the page first and to the menu only if the page leaves it;
/// none of these is ⌘K, ⌘S, ⌘↩ or Escape.
@MainActor
final class MainMenu: NSObject, NSMenuItemValidation {
    private let model: AppModel

    init(model: AppModel) { self.model = model }

    func make() -> NSMenu {
        let texts = model.texts
        let app = NSMenu()
        if model.updates != nil { item(app, texts.checkForUpdates, #selector(checkForUpdates), "") }
        item(app, texts.settingsMenu, #selector(settings), ",")
        app.addItem(.separator())
        system(app, texts.hide, #selector(NSApplication.hide(_:)), "h")
        system(app, texts.hideOthers, #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
        system(app, texts.showAll, #selector(NSApplication.unhideAllApplications(_:)), "")
        app.addItem(.separator())
        system(app, texts.quit, #selector(NSApplication.terminate(_:)), "q")

        let file = NSMenu(title: texts.fileMenu)
        item(file, texts.newTab, #selector(newTab), "t")
        item(file, texts.newWindow, #selector(newWindow), "n")
        file.addItem(.separator())
        item(file, texts.openInBrowser, #selector(openInBrowser), "")
        item(file, texts.printMenu, #selector(printPage), "p")
        file.addItem(.separator())
        // AppKit fills and enables this one entry; every other place borrows it (PhoneScan.swift).
        file.addItem(PhoneScan.menuItem(texts))
        file.addItem(.separator())
        system(file, texts.closeWindow, #selector(NSWindow.performClose(_:)), "w")
        item(file, texts.closeAllTabs, #selector(closeAllTabs), "w", [.command, .shift])

        let edit = NSMenu(title: texts.editMenu)
        system(edit, texts.undo, Selector(("undo:")), "z")
        system(edit, texts.redo, Selector(("redo:")), "Z")
        edit.addItem(.separator())
        system(edit, texts.cut, #selector(NSText.cut(_:)), "x")
        system(edit, texts.copy, #selector(NSText.copy(_:)), "c")
        system(edit, texts.paste, #selector(NSText.paste(_:)), "v")
        system(edit, texts.selectAll, #selector(NSText.selectAll(_:)), "a")
        edit.addItem(.separator())
        item(edit, texts.find, #selector(find), "f")
        item(edit, texts.findNext, #selector(findNext), "g")
        item(edit, texts.findPrevious, #selector(findPrevious), "G")

        let view = NSMenu(title: texts.viewMenu)
        item(view, texts.bookkeeping, #selector(showBookkeeping), "1", [.command, .option])
        item(view, texts.servers, #selector(showServers), "2", [.command, .option])
        view.addItem(.separator())
        item(view, texts.reload, #selector(reload), "r")
        view.addItem(.separator())
        item(view, texts.zoomIn, #selector(zoomIn), "+")
        // Where "+" needs the shift key, "=" is the same key without it.
        let plain = item(view, texts.zoomIn, #selector(zoomIn), "=")
        plain.isHidden = true
        plain.allowsKeyEquivalentWhenHidden = true
        item(view, texts.zoomOut, #selector(zoomOut), "-")
        item(view, texts.actualSize, #selector(actualSize), "0")

        let history = NSMenu(title: texts.historyMenu)
        item(history, texts.back, #selector(back), "[")
        item(history, texts.forward, #selector(forward), "]")

        let window = NSMenu(title: texts.windowMenu)
        system(window, texts.minimize, #selector(NSWindow.performMiniaturize(_:)), "m")
        system(window, texts.zoomWindow, #selector(NSWindow.performZoom(_:)), "")
        window.addItem(.separator())
        system(window, texts.previousTab, #selector(NSWindow.selectPreviousTab(_:)), "\t", [.control, .shift])
        system(window, texts.nextTab, #selector(NSWindow.selectNextTab(_:)), "\t", [.control])
        NSApp.windowsMenu = window

        let main = NSMenu()
        for menu in [app, file, edit, view, history, window] {
            let item = NSMenuItem()
            item.submenu = menu
            main.addItem(item)
        }
        return main
    }

    @discardableResult
    private func item(
        _ menu: NSMenu, _ title: String, _ action: Selector, _ key: String, _ modifiers: NSEvent.ModifierFlags? = nil
    ) -> NSMenuItem {
        let item = system(menu, title, action, key, modifiers)
        item.target = self
        return item
    }

    /// Without a target: whoever has the focus answers.
    @discardableResult
    private func system(
        _ menu: NSMenu, _ title: String, _ action: Selector, _ key: String, _ modifiers: NSEvent.ModifierFlags? = nil
    ) -> NSMenuItem {
        let item = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
        if let modifiers { item.keyEquivalentModifierMask = modifiers }
        return item
    }

    private var tab: BrowserTab? { model.browser.tab(of: NSApp.keyWindow) }

    /// The tab's area "Server", while it lies over the page.
    private var server: ServerArea? { tab.flatMap { $0.area.isShown ? $0.area : nil } }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(settings), #selector(newTab), #selector(newWindow): return true
        case #selector(checkForUpdates):
            // Once one is loaded, there is nothing to look for before it is installed.
            if let ready = model.updates?.ready { item.title = model.texts.installUpdate(ready) }
            return model.updates?.mayAct == true
        // The output window has a find of its own.
        case #selector(find): return NSApp.keyWindow != nil
        case #selector(showBookkeeping), #selector(showServers):
            let available = tab != nil && model.browser.hasServerArea
            item.state = available && (server != nil) == (item.action == #selector(showServers)) ? .on : .off
            return available
        case #selector(back): return server == nil && tab?.page.canGoBack == true
        case #selector(forward): return server == nil && tab?.page.canGoForward == true
        case #selector(reload), #selector(printPage), #selector(zoomIn), #selector(zoomOut), #selector(actualSize):
            return tab != nil && server == nil
        default: return tab != nil
        }
    }

    @objc private func checkForUpdates() { model.checkForUpdates() }
    @objc private func settings() { model.showSettings() }
    @objc private func newTab() { model.browser.newTab(after: tab) }
    @objc private func newWindow() { model.browser.newWindow(like: tab) }
    @objc private func openInBrowser() { if let tab { model.browser.openInBrowser(tab) } }
    @objc private func printPage() { tab?.page.printPage() }
    @objc private func closeAllTabs() { tab?.closeWindow() }
    @objc private func reload() { if let tab { model.browser.reload(tab) } }
    @objc private func zoomIn() { if let tab { model.browser.zoom(tab, step: 1) } }
    @objc private func zoomOut() { if let tab { model.browser.zoom(tab, step: -1) } }
    @objc private func actualSize() { if let tab { model.browser.zoom(tab, step: 0) } }
    @objc private func back() { tab?.page.goBack() }
    @objc private func forward() { tab?.page.goForward() }
    @objc private func showBookkeeping() { tab?.area.show(false) }
    @objc private func showServers() { tab?.area.show(true) }

    @objc private func findNext() {
        if let server { server.find(.nextMatch) } else { tab?.page.find() }
    }

    @objc private func findPrevious() {
        if let server { server.find(.previousMatch) } else { tab?.page.find(backwards: true) }
    }

    @objc private func find() {
        if let server { return server.find(.showFindInterface) }
        if let tab { return tab.page.findShown = true }
        let item = NSMenuItem()
        item.tag = Int(NSFindPanelAction.showFindPanel.rawValue)
        NSApp.sendAction(#selector(NSTextView.performFindPanelAction(_:)), to: nil, from: item)
    }
}
