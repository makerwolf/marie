import AppKit
import MarieHelperCore
import SwiftUI

/// `MarieHelper --snapshot <folder>` writes pictures of the panel with invented states, light and dark, and ends.
/// It is how the look is checked without clicking through the menu bar; nothing is run and nothing is asked.
@MainActor
enum Snapshot {
    static func write(to folder: String) {
        _ = NSApplication.shared
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)

        var settings = HelperSettings.load(from: UserDefaults(suiteName: "io.github.makerwolf.marie.helper") ?? .standard)
        settings.remoteHost = "root@marie.example"
        settings.remoteURL = "https://marie.example"
        var failed = CommandRun(action: .migrate, follows: false, title: L10n().name(.migrate, in: .development))
        failed.isRunning = false
        failed.exitCode = 1
        let working = CommandRun(action: .ship, follows: false, title: L10n().name(.ship, in: .remoteProduction))

        var empty = HelperSettings()
        empty.repoPath = "/nowhere"
        let states: [(String, AppModel)] = [
            ("calm", AppModel(
                settings: settings, health: [.development: .running, .localProduction: .stopped, .remoteProduction: .running],
                runs: [:])),
            ("busy", AppModel(
                settings: settings, health: [.development: .stopped, .localProduction: .stopped, .remoteProduction: .running],
                runs: [.development: failed, .remoteProduction: working])),
            ("empty", AppModel(settings: empty, health: [:], runs: [:])),
        ]
        var done = CommandRun(action: .status, follows: false, title: "Status")
        done.buffer.appendLine("$ status")
        done.buffer.appendLine("GET http://127.0.0.1:3940/api/health → 200")
        done.buffer.appendLine("TCP 3940: PID 4711")
        done.buffer.appendLine("marie-postgres-dev: Up 36 hours (healthy)")
        done.buffer.appendLine(L10n().finished(0))
        done.isRunning = false
        done.exitCode = 0
        let output = AppModel(settings: settings, health: [:], runs: [.development: done])
        for (scheme, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            save(
                OutputView(model: output, environment: .development).frame(width: 640, height: 300),
                appearance: appearance, to: "\(folder)/output-\(scheme).png")
        }
        for (scheme, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            save(SettingsView(model: output), appearance: appearance, to: "\(folder)/settings-\(scheme).png")
            // The menu bar symbol, eight times its size, idle and busy, on a bar of the scheme.
            let icons = HStack(spacing: 24) {
                Image(nsImage: MenuBarIcon.image(busy: false, height: 144)).renderingMode(.template)
                Image(nsImage: MenuBarIcon.image(busy: true, height: 144)).renderingMode(.template)
                Image(nsImage: MenuBarIcon.image(busy: false)).renderingMode(.template)
                Image(nsImage: MenuBarIcon.image(busy: true)).renderingMode(.template)
            }
            .foregroundStyle(Theme.text).padding(24).background(Theme.sunken)
            save(icons, appearance: appearance, to: "\(folder)/icon-\(scheme).png")
        }
        for (name, model) in states {
            for (scheme, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
                save(PanelView(model: model), appearance: appearance, to: "\(folder)/panel-\(name)-\(scheme).png")
            }
        }
    }

    private static func save(_ view: some View, appearance: NSAppearance.Name, to path: String) {
        let host = NSHostingView(rootView: view)
        host.appearance = NSAppearance(named: appearance)
        host.frame = NSRect(origin: .zero, size: host.fittingSize)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: appearance)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }
}
