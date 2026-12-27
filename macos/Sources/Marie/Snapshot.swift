import AppKit
import MarieCore
import SwiftUI

/// `Marie --snapshot <folder>` writes pictures of the panel with invented states, light and dark, and ends.
/// It is how the look is checked without clicking through the menu bar; nothing is run and nothing is asked.
@MainActor
enum Snapshot {
    static func write(to folder: String) {
        NSApplication.shared.setActivationPolicy(.prohibited)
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
        plain.scanShortcut = Shortcut(keyCode: 1, modifiers: [.control, .option, .command], characters: "s")
        let refused = AppModel(settings: plain, health: [:], runs: [:])
        refused.addressDrafts[plain.installations[2].id] = "http://marie.example"
        refused.commitAddresses()
        let shared = Handover(sample: [
            Handover.Entry(id: "1", name: "Rechnung-2026-117.pdf", state: .stored(receipt: "r", known: false), installation: plain.installations[0].id),
            Handover.Entry(id: "2", name: "Bahnfahrkarte.pdf", state: .waits(.signedOut), installation: plain.installations[0].id),
            Handover.Entry(id: "3", name: "Notizen.docx", state: .refused(.kind), installation: plain.installations[0].id),
        ], texts: texts, settings: plain)
        let states: [(String, AppModel)] = [
            ("calm", AppModel(settings: settings, health: health([.running, .stopped, .running], settings), runs: [:])),
            ("busy", AppModel(
                settings: settings, health: health([.stopped, .stopped, .running], settings),
                runs: [.development: failed, .remoteProduction: working])),
            ("unset", AppModel(settings: unset, health: [:], runs: [:])),
            ("plain", AppModel(settings: plain, health: health([.running, .stopped], plain), runs: [:])),
            ("empty", AppModel(settings: AppSettings(), health: [:], runs: [:])),
            ("shared", AppModel(
                settings: plain, health: health([.running, .stopped], plain), runs: [:], handover: shared)),
            ("refused", refused),
            ("update", AppModel(
                settings: plain, health: health([.running, .stopped], plain), runs: [:],
                updates: Updates(sample: "2026.12.1", isReady: true))),
            ("update-busy", AppModel(
                settings: settings, health: health([.stopped, .stopped, .running], settings),
                runs: [.remoteProduction: working], updates: Updates(sample: "2026.12.1", isReady: true))),
            ("update-found", AppModel(
                settings: plain, health: health([.running, .stopped], plain), runs: [:],
                updates: Updates(sample: "2026.12.1", isReady: false))),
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
            for (name, model) in states where name == "plain" || name == "empty" || name == "refused" || name == "update" {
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
        for (scheme, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            windows(settings, appearance: appearance) { "\(folder)/\($0)-\(scheme).png" }
            serverAreas(settings, appearance: appearance) { "\(folder)/\($0)-\(scheme).png" }
            let first = FirstStart(texts: texts)
            save(FirstStartView(first: first), appearance: appearance, to: "\(folder)/first-start-\(scheme).png")
            first.address = "https://marie.example"
            first.state = .refused(texts.probeNoAnswer, maySave: true)
            save(FirstStartView(first: first), appearance: appearance, to: "\(folder)/first-start-refused-\(scheme).png")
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

    // MARK: Windows

    private static let windowSize = NSSize(width: 980, height: 560)

    private static func windows(_ settings: AppSettings, appearance: NSAppearance.Name, path: @escaping (String) -> String) {
        let scene = Scene(settings: settings, appearance: appearance, path: path)
        let texts = scene.texts
        let development = settings.installations[0], server = settings.installations[2]

        scene.shoot("window", [scene.tab(server, "Belege"), scene.tab(server, "Rechnungen")])
        scene.shoot("window-development", [scene.tab(development, "Übersicht")])
        scene.shoot("window-bank", [scene.tab(server, "Anmeldung der Bank", base: "https://bank.example/login")])
        scene.shoot("window-find-download", [scene.tab(server, "Belege")]) {
            $0.page.findShown = true
            $0.page.findText = "Miete"
            $0.page.findFailed = true
            $0.page.notice = .init(
                text: texts.downloaded("Rechnung RE-2026-0001.pdf"), file: URL(fileURLWithPath: "/tmp/x.pdf"))
        }
        let problems: [(String, LoadProblem)] = [
            ("unreachable", .unreachable), ("certificate", .certificate), ("failed", .other("Die Antwort ist ungültig.")),
        ]
        for (name, problem) in problems {
            scene.shoot("window-\(name)", [scene.tab(server, "Belege")]) {
                if name == "unreachable" { $0.page.startServer = {} }
                $0.page.fail(problem, at: URL(string: "https://marie.example/receipts")!)
                $0.page.discard()
            }
        }
        scene.end()
    }

    /// The area "Server" in the window of one installation, wide and at the smallest width.
    private static func serverAreas(
        _ settings: AppSettings, appearance: NSAppearance.Name, path: @escaping (String) -> String
    ) {
        let texts = L10n()
        func run(_ action: MarieAction, _ environment: MarieEnvironment, _ lines: [String], code: Int32?) -> CommandRun {
            var run = CommandRun(action: action, follows: false, title: texts.name(action, in: environment))
            lines.forEach { run.buffer.appendLine($0) }
            if let code {
                run.buffer.appendLine(texts.finished(code))
                run.isRunning = false
                run.exitCode = code
            }
            return run
        }
        let states: [(String, Int, [MarieEnvironment: CommandRun])] = [
            ("calm", 2, [:]),
            ("busy", 2, [.remoteProduction: run(
                .ship, .remoteProduction,
                ["$ ship root@marie.example", "Sending main (1a2b3c4) …", "Building the image …", " => [4/9] RUN pnpm install"],
                code: nil)]),
            ("failed", 0, [.development: run(
                .migrate, .development,
                ["$ pnpm db:migrate", "Error: connect ECONNREFUSED 127.0.0.1:54329", "ELIFECYCLE Command failed."], code: 1)]),
        ]
        for (name, own, runs) in states {
            let health = Dictionary(uniqueKeysWithValues: zip(
                settings.installations.map(\.id), [HealthState.running, .stopped, .running]))
            let model = AppModel(settings: settings, health: health, runs: runs)
            let scene = Scene(settings: settings, appearance: appearance, model: model, path: path)
            for (width, size) in [("wide", windowSize), ("narrow", NSSize(width: 640, height: 560))] {
                scene.shoot("server-\(name)-\(width)", [scene.tab(settings.installations[own], "Belege")], size: size) {
                    $0.area.show(true)
                }
            }
            scene.end()
        }
    }

    /// A browser of its own for the pictures, with invented pages given as text, so nothing is loaded from anywhere.
    /// The windows are on screen for a moment, invisible.
    @MainActor
    private struct Scene {
        let texts = L10n()
        let browser: Browser
        let appearance: NSAppearance.Name
        let path: (String) -> String
        /// Preferences under a path, which leaves nothing in Library/Preferences.
        private let preferences = NSTemporaryDirectory() + "marie-snapshot-" + UUID().uuidString

        init(
            settings: AppSettings, appearance: NSAppearance.Name, model: AppModel? = nil,
            path: @escaping (String) -> String
        ) {
            self.appearance = appearance
            self.path = path
            browser = Browser(Browser.Environment(
                texts: texts, settings: { settings }, defaults: UserDefaults(suiteName: preferences)!,
                downloadFolder: FileManager.default.temporaryDirectory, openExternally: { _ in },
                confirmDiscard: { _ in false }, storeRemoved: { _ in }, startServer: { _ in nil },
                windowOpened: { _ in }, windowClosed: { _ in }, nothingToOpen: {}, model: { model }))
        }

        func tab(_ installation: Installation, _ title: String, base: String? = nil) -> BrowserTab {
            let home = installation.home!
            let page = BrowserPage(
                home: home, store: .nonPersistent(), downloadFolder: FileManager.default.temporaryDirectory, texts: texts)
            page.installationName = browser.title(installation)
            page.isDevelopment = installation.isDevelopment
            let tab = BrowserTab(installationID: installation.id, page: page, browser: browser, model: browser.model)
            page.onChange = { [weak tab] in tab?.update() }
            tab.window.appearance = NSAppearance(named: appearance)
            tab.window.alphaValue = 0
            tab.window.animationBehavior = .none
            page.webView.loadHTMLString(Snapshot.sample(title), baseURL: URL(string: base ?? home.description + "/"))
            return tab
        }

        func shoot(
            _ name: String, _ shown: [BrowserTab], size: NSSize = Snapshot.windowSize,
            change: (BrowserTab) -> Void = { _ in }
        ) {
            let front = shown[0]
            front.window.setContentSize(size)
            front.window.orderFrontRegardless()
            var last = front.window as NSWindow
            for other in shown.dropFirst() {
                last.addTabbedWindow(other.window, ordered: .above)
                last = other.window
            }
            front.window.tabGroup?.selectedWindow = front.window
            Snapshot.run(until: { shown.allSatisfy { !$0.page.webView.isLoading } })
            front.update()
            change(front)
            RunLoop.main.run(until: Date().addingTimeInterval(0.6))
            Snapshot.save(front, to: path(name))
            for tab in shown {
                tab.window.delegate = nil
                tab.window.close()
            }
        }

        func end() { removeDomain(preferences) }

        private func removeDomain(_ name: String) {
            UserDefaults.standard.removePersistentDomain(forName: name)
            try? FileManager.default.removeItem(atPath: name + ".plist")
        }
    }

    private static func sample(_ title: String) -> String {
        """
        <!doctype html><meta charset="utf-8"><title>\(title)</title>
        <style>:root { color-scheme: light dark } body { font: 14px -apple-system; margin: 32px }
        td { padding: 6px 24px 6px 0; border-bottom: 1px solid #8884 }</style>
        <h1>\(title)</h1><p>Erfundene Beispielseite.</p>
        <table><tr><td>Muster Handel</td><td>12,00 €</td></tr><tr><td>Beispiel Büro</td><td>48,00 €</td></tr></table>
        """
    }

    private static func run(until done: () -> Bool) {
        let end = Date().addingTimeInterval(10)
        while !done() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
    }

    /// The window with its toolbar and tab bar; the web view draws itself apart and is laid over its place.
    private static func save(_ tab: BrowserTab, to path: String) {
        guard let frame = tab.window.contentView?.superview,
              let bitmap = frame.bitmapImageRepForCachingDisplay(in: frame.bounds)
        else { return }
        frame.cacheDisplay(in: frame.bounds, to: bitmap)
        let web = tab.page.webView
        var page: NSImage?
        var drawn = web.isHidden || web.window == nil
        if !drawn {
            web.takeSnapshot(with: nil) { image, _ in
                page = image
                drawn = true
            }
        }
        run(until: { drawn })
        let image = NSImage(size: frame.bounds.size)
        image.addRepresentation(bitmap)
        let whole = NSImage(size: frame.bounds.size, flipped: false) { bounds in
            image.draw(in: bounds)
            page?.draw(in: frame.convert(web.bounds, from: web))
            return true
        }
        guard let data = whole.tiffRepresentation, let png = NSBitmapImageRep(data: data) else { return }
        try? png.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }
}
