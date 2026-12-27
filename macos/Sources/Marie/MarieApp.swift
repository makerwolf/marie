import AppKit
import MarieCore
import SwiftUI

/// Asked last for whoever takes a scan, so there is a receiver with any window in front, or none.
final class MarieApplication: NSApplication {
    override func validRequestor(
        forSendType sendType: NSPasteboard.PasteboardType?, returnType: NSPasteboard.PasteboardType?
    ) -> Any? {
        AppModel.shared.phoneScan.receiver(send: sendType, returning: returnType, for: nil)
            ?? super.validRequestor(forSendType: sendType, returnType: returnType)
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: StatusItemController?
    private var menu: MainMenu?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let model = AppModel.shared
        let menu = MainMenu(model: model)
        NSApp.mainMenu = menu.make()
        self.menu = menu
        let statusItem = StatusItemController(model: model)
        model.closePanel = { [weak statusItem] in statusItem?.closePanel() }
        model.openPanel = { [weak statusItem] in statusItem?.openPanel() }
        self.statusItem = statusItem
        noticeOldApp(model)
        model.start()
    }

    /// A click on the Dock symbol without a window.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows visible: Bool) -> Bool {
        // Not by the flag: the symbol in the menu bar is a window too.
        if !sender.windows.contains(where: { $0.isVisible && $0.canBecomeMain }) { AppModel.shared.showStart() }
        return true
    }

    /// The Dock symbol and "Open with". Also before the start is finished: the outbox needs nothing else.
    func application(_ application: NSApplication, open urls: [URL]) { AppModel.shared.take(urls) }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    /// Its symbol would stand beside this one. It is not touched: it may be running a command.
    private func noticeOldApp(_ model: AppModel) {
        guard AppModel.isTheApp, !NSRunningApplication.runningApplications(withBundleIdentifier: Takeover.oldDomain).isEmpty else { return }
        let alert = NSAlert()
        alert.messageText = model.texts.oldAppTitle
        alert.informativeText = model.texts.oldAppText
        alert.addButton(withTitle: model.texts.ok)
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let model = AppModel.shared
        // Ends an edit, so what is in the field counts. Not in a tab: the page must keep its focus if the person cancels.
        NSApp.windows.filter { !($0 is BrowserNSWindow) }.forEach { $0.makeFirstResponder(nil) }
        if model.anyBusy {
            model.closePanel()
            let alert = NSAlert()
            alert.messageText = model.texts.quitTitle
            alert.informativeText = model.texts.quitText
            alert.addButton(withTitle: model.texts.cancel)
            alert.addButton(withTitle: model.texts.quitAnyway)
            NSApp.activate(ignoringOtherApps: true)
            if alert.runModal() == .alertFirstButtonReturn { return .terminateCancel }
        }
        guard !model.browser.tabs.isEmpty else {
            end(model)
            return .terminateNow
        }
        // Also when the Mac shuts down: the question is brought to the front, and if nobody answers it, macOS says which app
        // holds it up.
        Task {
            let quit = await model.browser.mayQuit()
            if quit { end(model) }
            sender.reply(toApplicationShouldTerminate: quit)
        }
        return .terminateLater
    }

    private func end(_ model: AppModel) {
        model.commitAddresses(asking: false)
        model.stopAll()
    }
}

@main
enum Main {
    static func main() {
        let arguments = CommandLine.arguments
        if let flag = arguments.firstIndex(of: "--snapshot"), arguments.count > flag + 1 {
            MainActor.assumeIsolated { Snapshot.write(to: arguments[flag + 1]) }
            return
        }
        if let flag = arguments.firstIndex(of: "--iconset"), arguments.count > flag + 1 {
            do {
                try AppIcon.writeIconset(to: arguments[flag + 1])
            } catch {
                FileHandle.standardError.write(Data("The app icon was not written: \(error)\n".utf8))
                exit(1)
            }
            return
        }
        if let flag = arguments.firstIndex(of: "--build-number"), arguments.count > flag + 1 {
            guard let number = BuildNumber.of(arguments[flag + 1]) else {
                FileHandle.standardError.write(Data("No build number for this version: \(arguments[flag + 1])\n".utf8))
                exit(1)
            }
            return print(number)
        }
        MainActor.assumeIsolated {
            let app = MarieApplication.shared
            let delegate = AppDelegate()
            app.delegate = delegate
            app.setActivationPolicy(.accessory)
            // `run` ends with the process; the application holds its delegate weakly.
            withExtendedLifetime(delegate) { app.run() }
        }
    }
}

/// MARIE's mark without its square, as a template image: the M over a line. While a command runs the line is three dots.
enum MenuBarIcon {
    /// 15 points: at 18 the mark stood larger than its neighbours in the menu bar.
    static func image(busy: Bool, height: CGFloat = 15) -> NSImage {
        // The strokes span 17...47 by 17...51 of the mark's 64 units; here they fill the height with room for the round ends.
        let inset = height / 10
        let unit = (height - 2 * inset) / 34
        let size = NSSize(width: 30 * unit + 2 * inset, height: height)
        let image = NSImage(size: size, flipped: true) { _ in
            func point(_ p: CGPoint) -> NSPoint { NSPoint(x: (p.x - 17) * unit + inset, y: (p.y - 17) * unit + inset) }
            NSColor.black.setStroke()
            NSColor.black.setFill()
            let letter = NSBezierPath()
            letter.move(to: point(MarkShape.letterPoints[0]))
            MarkShape.letterPoints.dropFirst().forEach { letter.line(to: point($0)) }
            letter.lineWidth = height / 9
            letter.lineCapStyle = .round
            letter.lineJoinStyle = .round
            letter.stroke()

            let start = point(MarkShape.linePoints[0]), end = point(MarkShape.linePoints[1])
            let thickness = height / 13
            if busy {
                for step in 0..<3 {
                    let x = start.x + (end.x - start.x) * CGFloat(step) / 2
                    let dot = thickness * 1.5
                    NSBezierPath(ovalIn: NSRect(x: x - dot / 2, y: start.y - dot / 2, width: dot, height: dot)).fill()
                }
            } else {
                let line = NSBezierPath()
                line.move(to: start)
                line.line(to: end)
                line.lineWidth = thickness
                line.lineCapStyle = .round
                NSColor.black.withAlphaComponent(0.7).setStroke()
                line.stroke()
            }
            return true
        }
        image.isTemplate = true
        return image
    }
}
