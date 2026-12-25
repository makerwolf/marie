import AppKit
import MarieCore
import SwiftUI

/// `Marie --snapshot <folder>` writes pictures of the panel with invented states, light and dark, and ends.
/// It is how the look is checked without clicking through the menu bar; nothing is run and nothing is asked.
@MainActor
enum Snapshot {
    static func write(to folder: String) {
        _ = NSApplication.shared
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)

        // Invented settings only: the person's are not read. The source folder is an empty stand-in that makes the cards
        // count as set up.
        let fixture = FileManager.default.temporaryDirectory.path + "/marie-snapshot-" + UUID().uuidString
        try? FileManager.default.createDirectory(atPath: fixture + "/deploy", withIntermediateDirectories: true)
        for name in ["package.json", "deploy/marie", "deploy/compose.yaml"] {
            FileManager.default.createFile(atPath: fixture + "/" + name, contents: Data())
        }
        defer { try? FileManager.default.removeItem(atPath: fixture) }

        let texts = L10n()
        var settings = AppSettings()
        settings.serverControl = true
        settings.fields.repoPath = fixture
        settings.fields.remoteHost = "root@marie.example"
        for (environment, address) in [
            (MarieEnvironment.development, CommandSettings.defaultDevURL), (.localProduction, CommandSettings.defaultProdURL),
            (.remoteProduction, "https://marie.example"),
        ] {
            settings.append(Installation(
                name: texts.name(environment), address: address, operation: environment,
                isDevelopment: environment == .development))
        }
        func health(_ states: [HealthState], _ settings: AppSettings) -> [UUID: HealthState] {
            Dictionary(uniqueKeysWithValues: zip(settings.installations.map(\.id), states))
        }
        var failed = CommandRun(action: .migrate, follows: false, title: texts.name(.migrate, in: .development))
        failed.isRunning = false
        failed.exitCode = 1
        let working = CommandRun(action: .ship, follows: false, title: texts.name(.ship, in: .remoteProduction))

        var unset = settings
        unset.fields = CommandSettings()
        var plain = AppSettings()
        plain.append(Installation(name: "Büro", address: "https://marie.example"))
        plain.append(Installation(name: "Test", address: "http://127.0.0.1:3940", isDevelopment: true))
        plain.append(Installation(name: "Neu"))
        let refused = AppModel(settings: plain, health: [:], runs: [:])
        refused.addressDrafts[plain.installations[2].id] = "http://marie.example"
        refused.commitAddresses()
        let states: [(String, AppModel)] = [
            ("calm", AppModel(settings: settings, health: health([.running, .stopped, .running], settings), runs: [:])),
            ("busy", AppModel(
                settings: settings, health: health([.stopped, .stopped, .running], settings),
                runs: [.development: failed, .remoteProduction: working])),
            ("unset", AppModel(settings: unset, health: [:], runs: [:])),
            ("plain", AppModel(settings: plain, health: health([.running, .stopped], plain), runs: [:])),
            ("empty", AppModel(settings: AppSettings(), health: [:], runs: [:])),
            ("refused", refused),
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
            save(SettingsContent(model: output), appearance: appearance, to: "\(folder)/settings-\(scheme).png")
            for (name, model) in states where name == "plain" || name == "empty" || name == "refused" {
                save(SettingsContent(model: model), appearance: appearance, to: "\(folder)/settings-\(name)-\(scheme).png")
            }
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
