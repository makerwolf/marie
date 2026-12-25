import AppKit
import MarieCore
import SwiftUI

/// The output windows, one per environment, the settings window and the first start, and the Dock presence for every window of
/// the app. While one is open (also minimized), the app stands in the Dock and in the app switcher; with the last one closed it
/// is in the menu bar only.
@MainActor
final class WindowKeeper: NSObject, NSWindowDelegate {
    private var windows: [String: NSWindow] = [:]
    private var open: Set<NSWindow> = []

    func showOutput(_ environment: MarieEnvironment, model: AppModel) {
        show("output-\(environment)", title: model.texts.outputTitle(model.title(environment)), resizable: true) {
            OutputView(model: model, environment: environment).frame(minWidth: 480, minHeight: 280)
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
        opened(window)
        window.makeKeyAndOrderFront(nil)
    }

    func showFirstStart(_ first: FirstStart) {
        show("first-start", title: "MARIE", resizable: false) { FirstStartView(first: first) }
    }

    func closeFirstStart() {
        windows["first-start"]?.close()
        windows["first-start"] = nil
    }

    /// Before a window is shown: macOS shows the app's menu only for an app that is a regular one by then.
    func opened(_ window: NSWindow) {
        open.insert(window)
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
    }

    func closed(_ window: NSWindow) {
        open.remove(window)
        if open.isEmpty { NSApp.setActivationPolicy(.accessory) }
    }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        // Ends an edit, so what is in the field counts.
        window.makeFirstResponder(nil)
        willClose()
        closed(window)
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
