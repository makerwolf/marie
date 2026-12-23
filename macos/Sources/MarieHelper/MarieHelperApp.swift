import AppKit
import MarieHelperCore
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let model = AppModel.shared
        if model.anyBusy {
            let alert = NSAlert()
            alert.messageText = model.texts.quitTitle
            alert.informativeText = model.texts.quitText
            alert.addButton(withTitle: model.texts.cancel)
            alert.addButton(withTitle: model.texts.quitAnyway)
            NSApp.activate(ignoringOtherApps: true)
            if alert.runModal() == .alertFirstButtonReturn { return .terminateCancel }
        }
        model.stopAll()
        return .terminateNow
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
        MarieHelperApp.main()
    }
}

struct MarieHelperApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    private let model = AppModel.shared

    var body: some Scene {
        // The menu bar item is the first scene, so no window opens at launch.
        MenuBarExtra {
            PanelView(model: model)
        } label: {
            MenuBarIcon(busy: model.anyBusy)
        }
        .menuBarExtraStyle(.window)

        WindowGroup("MARIE Helper", id: "output", for: MarieEnvironment.self) { $environment in
            if let environment { OutputView(model: model, environment: environment) }
        }
        .defaultSize(width: 760, height: 480)

        Window(model.texts.settingsTitle, id: "settings") {
            SettingsView(model: model)
        }
        .windowResizability(.contentSize)
    }
}

/// The server rack, with a dot while a command runs.
struct MenuBarIcon: View {
    let busy: Bool

    var body: some View {
        Image(nsImage: Self.image(busy: busy))
            .accessibilityLabel("MARIE Helper")
    }

    private static func image(busy: Bool) -> NSImage {
        let symbol = NSImage(systemSymbolName: "server.rack", accessibilityDescription: "MARIE Helper") ?? NSImage()
        guard busy else {
            symbol.isTemplate = true
            return symbol
        }
        let size = NSSize(width: symbol.size.width + 4, height: symbol.size.height)
        let image = NSImage(size: size, flipped: false) { _ in
            symbol.draw(in: NSRect(origin: .zero, size: symbol.size))
            NSColor.black.setFill()
            NSBezierPath(ovalIn: NSRect(x: size.width - 7, y: 0, width: 7, height: 7)).fill()
            return true
        }
        image.isTemplate = true
        return image
    }
}
