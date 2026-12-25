import AppKit
import MarieCore
import SwiftUI

/// The output windows, one per environment, and the settings window. While one of them is open (also minimized), the app stands in
/// the Dock and in the app switcher; with the last one closed it is in the menu bar only.
@MainActor
final class WindowKeeper: NSObject, NSWindowDelegate {
    private var windows: [String: NSWindow] = [:]
    private var open: Set<NSWindow> = []

    func showOutput(_ environment: MarieEnvironment, model: AppModel) {
        show("output-\(environment)", title: model.texts.outputTitle(model.title(environment)), resizable: true) {
            OutputView(model: model, environment: environment)
        }
    }

    var willClose: () -> Void = {}

    func showSettings(model: AppModel) {
        willClose = { [weak model] in model?.commitAddresses() }
        show("settings", title: model.texts.settingsTitle, resizable: true) { SettingsView(model: model) }
    }

    private func show(_ key: String, title: String, resizable: Bool, content: () -> some View) {
        let window = windows[key] ?? make(key, title: title, resizable: resizable, content: content())
        window.title = title
        windows[key] = window
        open.insert(window)
        // Before the activation: macOS shows the app's menu only for an app that is a regular one by then.
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        // Ends an edit, so what is in the field counts.
        window.makeFirstResponder(nil)
        willClose()
        open.remove(window)
        if open.isEmpty { NSApp.setActivationPolicy(.accessory) }
    }

    private func make(_ key: String, title: String, resizable: Bool, content: some View) -> NSWindow {
        let controller = NSHostingController(rootView: content)
        controller.sizingOptions = resizable ? [.minSize] : [.preferredContentSize]
        let window = NSWindow(contentViewController: controller)
        window.title = title
        window.styleMask = resizable ? [.titled, .closable, .miniaturizable, .resizable] : [.titled, .closable, .miniaturizable]
        window.isReleasedWhenClosed = false
        window.delegate = self
        if resizable {
            window.setContentSize(key == "settings" ? NSSize(width: 560, height: 640) : NSSize(width: 760, height: 480))
        }
        window.center()
        // Restores the place of the last time, if there is one.
        window.setFrameAutosaveName("window-\(key)")
        return window
    }
}

/// The app's menu: seen while a window is open, and the source of the shortcuts for copy and paste, close and quit.
@MainActor
enum MainMenu {
    static func make(_ texts: L10n) -> NSMenu {
        let app = NSMenu()
        app.addItem(withTitle: texts.quit, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: texts.editMenu)
        edit.addItem(withTitle: texts.undo, action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: texts.redo, action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: texts.cut, action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: texts.copy, action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: texts.paste, action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: texts.selectAll, action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let find = edit.addItem(withTitle: texts.find, action: #selector(NSTextView.performFindPanelAction(_:)), keyEquivalent: "f")
        find.tag = Int(NSFindPanelAction.showFindPanel.rawValue)
        let window = NSMenu(title: texts.windowMenu)
        window.addItem(withTitle: texts.closeWindow, action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        window.addItem(withTitle: texts.minimize, action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")

        let main = NSMenu()
        for menu in [app, edit, window] {
            let item = NSMenuItem()
            item.submenu = menu
            main.addItem(item)
        }
        return main
    }
}
