import AppKit
import MarieHelperCore
import SwiftUI

/// The output windows, one per environment, and the settings window.
@MainActor
final class WindowKeeper {
    private var windows: [String: NSWindow] = [:]

    func showOutput(_ environment: MarieEnvironment, model: AppModel) {
        show("output-\(environment)", title: model.texts.outputTitle(environment), resizable: true) {
            OutputView(model: model, environment: environment)
        }
    }

    func showSettings(model: AppModel) {
        show("settings", title: model.texts.settingsTitle, resizable: false) { SettingsView(model: model) }
    }

    private func show(_ key: String, title: String, resizable: Bool, content: () -> some View) {
        let window = windows[key] ?? make(key, title: title, resizable: resizable, content: content())
        windows[key] = window
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    private func make(_ key: String, title: String, resizable: Bool, content: some View) -> NSWindow {
        let controller = NSHostingController(rootView: content)
        controller.sizingOptions = resizable ? [.minSize] : [.preferredContentSize]
        let window = NSWindow(contentViewController: controller)
        window.title = title
        window.styleMask = resizable ? [.titled, .closable, .miniaturizable, .resizable] : [.titled, .closable, .miniaturizable]
        window.isReleasedWhenClosed = false
        if resizable { window.setContentSize(NSSize(width: 760, height: 480)) }
        window.center()
        // Restores the place of the last time, if there is one.
        window.setFrameAutosaveName("helper-\(key)")
        return window
    }
}

/// The menu of an app without a menu bar of its own is not seen, but its shortcuts work: copy and paste, close, quit.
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
