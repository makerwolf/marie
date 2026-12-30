import AppKit
import MarieCore
import Observation
import SwiftUI

/// The running or last command of one environment.
struct CommandRun {
    let id = UUID()
    let action: MarieAction
    let follows: Bool
    var title: String
    var buffer = OutputBuffer()
    var isRunning = true
    var cancelled = false
    var exitCode: Int32?
    /// The area "Server" it was started in; nil from the panel.
    weak var origin: ServerArea?
}

@MainActor
@Observable
final class AppModel {
    static let shared = AppModel()

    let texts = L10n()
    let paths = AppPaths.standard
    var settings: AppSettings {
        didSet {
            guard !isSample else { return }
            settings.save(to: .standard)
            browser.settingsChanged()
            handover?.send()
            if settings.scanShortcut != oldValue.scanShortcut { setShortcut() }
        }
    }
    /// Addresses being typed; they count once the field is left.
    var addressDrafts: [UUID: String] = [:]
    /// Why the typed address was not taken.
    var addressProblems: [UUID: AddressProblem] = [:]
    private(set) var health: [UUID: HealthState] = [:]
    private(set) var runs: [MarieEnvironment: CommandRun] = [:]
    /// The panel lies above every window and alert, so it gives way to them.
    @ObservationIgnored var closePanel: () -> Void = {}
    @ObservationIgnored var openPanel: () -> Void = {}
    /// Files on their way to MARIE: shared, scanned, opened.
    private(set) var handover: Handover?
    /// The scan's shortcut could not be registered.
    private(set) var shortcutTaken = false
    @ObservationIgnored private let outbox = Outbox.shared() ?? .own()
    @ObservationIgnored private(set) lazy var phoneScan = PhoneScan(
        texts: texts,
        title: { [unowned self] id in (id.map { settings[$0] } ?? settings.standard).map { title($0) } },
        store: { [unowned self] in try outbox.add($0, name: $1, for: $2) },
        lost: { [unowned self] in tellScanLost() })
    /// Nil in a build of one's own, which never updates itself.
    private(set) var updates: Updates?
    @ObservationIgnored private let notifications = Notifications()
    @ObservationIgnored private let windows = WindowKeeper()
    @ObservationIgnored private(set) lazy var browser = makeBrowser()
    @ObservationIgnored private lazy var firstStart = makeFirstStart()
    /// Installations whose tabs are being closed for a change of the address.
    @ObservationIgnored private var changing: Set<UUID> = []

    @ObservationIgnored private var processes: [MarieEnvironment: RunningProcess] = [:]

    /// A model with a given state and nothing running, for the pictures of `--snapshot`.
    init(
        settings: AppSettings, health: [UUID: HealthState], runs: [MarieEnvironment: CommandRun], handover: Handover? = nil,
        updates: Updates? = nil
    ) {
        self.settings = settings
        self.health = health
        self.runs = runs
        self.handover = handover
        self.updates = updates
        isSample = true
    }

    @ObservationIgnored private var isSample = false

    private init() {
        if Self.isTheApp { Takeover.run(into: .standard) }
        settings = AppSettings.load(from: .standard)
        if Updates.hasFeed { updates = Updates(isBusy: { [unowned self] in anyBusy }) }
        Task { [weak self] in
            while let self {
                self.refreshHealth()
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }

    // MARK: State

    func isBusy(_ environment: MarieEnvironment) -> Bool {
        guard let run = runs[environment] else { return false }
        return run.isRunning && !run.follows
    }

    /// Not a build under another name, which has settings of its own and leaves the old app's alone.
    static var isTheApp: Bool { Bundle.main.bundleIdentifier == "io.github.makerwolf.marie" }

    var anyBusy: Bool { MarieEnvironment.allCases.contains(where: isBusy) }
    var anyRunning: Bool { runs.values.contains(where: \.isRunning) }

    func refreshHealth() {
        guard !isSample else { return }
        for installation in settings.installations {
            let id = installation.id
            let url = address(of: installation)
            guard !url.isEmpty else {
                health[id] = .unknown
                continue
            }
            Task {
                let state = await HealthCheck.check(url)
                // The settings may have changed while the request was under way.
                if let current = settings[id], url == address(of: current) { health[id] = state }
            }
        }
    }

    // MARK: Installations

    func address(of installation: Installation) -> String {
        CommandSettings.effectiveAddress(installation.address, operation: installation.operation)
    }

    func health(of installation: Installation) -> HealthState { health[installation.id] ?? .unknown }

    func health(of environment: MarieEnvironment) -> HealthState {
        settings.installation(for: environment).map(health(of:)) ?? .unknown
    }

    func title(_ installation: Installation) -> String {
        if !installation.name.isEmpty { return installation.name }
        return installation.address.isEmpty ? texts.unnamed : installation.address
    }

    func title(_ environment: MarieEnvironment) -> String {
        settings.installation(for: environment).map(title) ?? texts.name(environment)
    }

    func addInstallation() {
        settings.append(Installation())
    }

    /// `asking` false: the pages have been asked already, as at quit.
    func commitAddresses(asking: Bool = true) {
        for (id, typed) in addressDrafts { commitAddress(typed, of: id, asking: asking) }
    }

    func commitAddress(_ typed: String, of id: UUID, asking: Bool = true) {
        guard var installation = settings[id] else { return }
        let address: String
        do {
            address = try TypedAddress.origin(typed).description
        } catch .empty {
            address = ""
        } catch {
            // What was typed stays in the field, with the reason below it.
            addressProblems[id] = error
            return
        }
        addressProblems[id] = nil
        guard address != installation.address else { return addressDrafts[id] = nil }
        let store = installation.storeID
        installation.setAddress(address)
        // Another server: its pages go, after the question about unsaved input.
        guard installation.storeID != store, !isSample, browser.hasTabs(id) else { return apply(installation) }
        guard !changing.contains(id) else { return }
        changing.insert(id)
        Task {
            defer { changing.remove(id) }
            var closed = true
            if asking { closed = await browser.closeTabs(of: id) }
            if closed {
                var current = settings[id]
                current?.setAddress(address)
                if let current { apply(current) }
            } else {
                addressDrafts[id] = nil
            }
        }
    }

    private func apply(_ installation: Installation) {
        addressDrafts[installation.id] = nil
        settings[installation.id] = installation
        health[installation.id] = .unknown
        refreshHealth()
        if !isSample { Task { await browser.removeStaleStores() } }
    }

    func confirmRemoval(of id: UUID) {
        guard let installation = settings[id] else { return }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = texts.removeTitle(title(installation))
        alert.informativeText = texts.removeText
        alert.addButton(withTitle: texts.remove)
        alert.addButton(withTitle: texts.cancel)
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        Task {
            guard await browser.closeTabs(of: id) else { return }
            if let operation = installation.operation { stopRun(operation) }
            addressDrafts[id] = nil
            addressProblems[id] = nil
            settings[id] = nil
            await browser.removeStaleStores()
        }
    }

    // MARK: Windows

    func showOutput(_ environment: MarieEnvironment) {
        closePanel()
        openOutputWindow(environment)
    }

    /// Tests stand in.
    @ObservationIgnored lazy var openOutputWindow: (MarieEnvironment) -> Void = { [unowned self] in
        windows.showOutput($0, model: self)
    }

    func showSettings() {
        closePanel()
        windows.showSettings(model: self)
    }

    /// The window of an installation; the settings where its address does not allow one.
    func openWindow(_ installation: Installation) {
        closePanel()
        if installation.home == nil { showSettings() } else { browser.show(installation.id) }
    }

    /// At the start and at a click on the Dock symbol without a window.
    func showStart() {
        if settings.installations.isEmpty { showFirstStart() } else { browser.showStandard() }
    }

    func start() {
        Task { await browser.removeStaleStores() }
        if settings.installations.isEmpty { showFirstStart() } else { browser.restore() }
        startHandover()
        setShortcut()
        updates?.start()
    }

    func checkForUpdates() {
        closePanel()
        updates?.check()
    }

    // MARK: Files on their way to MARIE

    private func startHandover() {
        guard handover == nil else { return }
        outbox.adopt(.own())
        notifications.opened = { [unowned self] installation, receipt, needsPanel in
            if needsPanel { return openPanel() }
            guard let installation, settings[installation]?.home != nil else { return showStart() }
            if let receipt { openReceipt(receipt, in: installation) } else { browser.show(installation) }
        }
        notifications.start()
        let handover = Handover(outbox: outbox, environment: Handover.Environment(
            texts: texts,
            settings: { [unowned self] in settings },
            title: { [unowned self] in title($0) },
            cookies: { [unowned self] in await browser.cookies(of: $0) },
            // A copy under another name, as for a test, does not ask for the permission.
            notify: { [unowned self] in if Self.isTheApp { notifications.show($0) } }))
        self.handover = handover
        handover.start()
    }

    /// Files put on the Dock symbol or opened with MARIE. They go out without a question, as shared ones do; very many at once
    /// are more likely a slip.
    func take(_ files: [URL]) {
        let files = files.filter(\.isFileURL)
        guard !files.isEmpty else { return }
        if files.count > 20 {
            let alert = NSAlert()
            alert.messageText = texts.sendManyTitle(files.count)
            alert.informativeText = texts.sendManyText
            alert.addButton(withTitle: texts.sendMany)
            alert.addButton(withTitle: texts.cancel)
            NSApp.activate(ignoringOtherApps: true)
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        // Not here: a copy from another volume takes its time. The outbox is watched and says when one is there.
        Task.detached { [outbox] in
            for file in files where (try? outbox.add(copyOf: file)) == nil { try? outbox.addUnreadable() }
        }
    }

    /// The menu takes the place of the panel.
    func scanFromPanel() {
        let place = NSEvent.mouseLocation
        closePanel()
        phoneScan.popUpSoon(at: place)
    }

    /// Off while a new one is being pressed, else the old one would open the menu.
    func pauseShortcut(_ pause: Bool) { if pause { HotKey.unregister() } else { setShortcut() } }

    private func setShortcut() {
        // A copy under another name leaves the shortcut to the app.
        guard Self.isTheApp else { return }
        guard let shortcut = settings.scanShortcut else {
            HotKey.unregister()
            return shortcutTaken = false
        }
        shortcutTaken = !HotKey.register(shortcut) { [unowned self] in
            closePanel()
            phoneScan.popUp(for: nil)
        }
    }

    private func tellScanLost() {
        closePanel()
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = texts.scanLostTitle
        alert.informativeText = texts.scanLostText
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    func openReceipt(_ id: String, in installation: UUID) {
        closePanel()
        guard UUID(uuidString: id) != nil else { return browser.show(installation) }
        browser.open("/receipts/\(id.lowercased())", in: installation)
    }

    private func showFirstStart() {
        closePanel()
        windows.showFirstStart(firstStart)
    }

    private func makeFirstStart() -> FirstStart {
        let first = FirstStart(texts: texts)
        first.store = { [weak self] name, origin in
            guard let self else { return }
            let installation = Installation(name: name, address: origin.description)
            settings.append(installation)
            refreshHealth()
            windows.closeFirstStart()
            browser.show(installation.id)
        }
        return first
    }

    private func makeBrowser() -> Browser {
        Browser(Browser.Environment(
            texts: texts,
            settings: { [unowned self] in settings },
            defaults: .standard,
            downloadFolder: FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0],
            openExternally: { NSWorkspace.shared.open($0) },
            confirmDiscard: { [unowned self] tab in await confirmDiscard(tab) },
            storeRemoved: { [unowned self] in settings.forgetStaleStore($0) },
            startServer: { [unowned self] installation in
                guard settings.serverControl, let environment = installation.operation else { return nil }
                return { [unowned self] in perform(.start, in: environment) }
            },
            windowOpened: { [unowned self] in windows.opened($0) },
            windowClosed: { [unowned self] in windows.closed($0) },
            nothingToOpen: { [unowned self] in
                if settings.installations.isEmpty { showFirstStart() } else { showSettings() }
            },
            model: { [unowned self] in self }))
    }

    private func confirmDiscard(_ tab: BrowserTab) async -> Bool {
        closePanel()
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = texts.unsavedTitle
        alert.informativeText = texts.unsavedText(tab.page.shownTitle)
        // The first button answers to Return: keeping the input.
        alert.addButton(withTitle: texts.cancel)
        alert.addButton(withTitle: texts.discard)
        NSApp.activate(ignoringOtherApps: true)
        if tab.window.isMiniaturized { tab.window.deminiaturize(nil) }
        tab.window.makeKeyAndOrderFront(nil)
        return await alert.beginSheetModal(for: tab.window) == .alertSecondButtonReturn
    }

    func openInBrowser(_ installation: Installation) {
        closePanel()
        if let url = Validation.webURL(address(of: installation)) { NSWorkspace.shared.open(url) }
    }

    // MARK: Commands

    /// `area`: the area "Server" it is started in, which asks in its window and shows the output itself.
    func perform(_ action: MarieAction, in environment: MarieEnvironment, from area: ServerArea? = nil) {
        guard !isBusy(environment) else { return }
        guard action.needsConfirmation(in: environment) else { return launch(action, in: environment, from: area) }
        closePanel()
        let alert = confirmation(action, in: environment)
        if let window = area?.tab?.window {
            Task {
                if await alert.beginSheetModal(for: window) == .alertFirstButtonReturn {
                    launch(action, in: environment, from: area)
                }
            }
        } else {
            NSApp.activate(ignoringOtherApps: true)
            if alert.runModal() == .alertFirstButtonReturn { launch(action, in: environment, from: area) }
        }
    }

    private func launch(_ action: MarieAction, in environment: MarieEnvironment, from area: ServerArea?) {
        // The question took its time: look again.
        guard !isBusy(environment) else { return }

        let plan: CommandPlan
        do {
            plan = try Plans.plan(for: action, in: environment, settings: settings.commands, paths: paths, texts: texts)
        } catch {
            refreshHealth()
            return
        }

        // A followed log gives way to the next command.
        processes[environment]?.terminate()
        processes[environment] = nil

        let id = begin(action, in: environment, follows: plan.follows, from: area)
        Task { await execute(plan, run: id, in: environment) }
    }

    /// Records the run and shows where its output will be.
    @discardableResult
    func begin(_ action: MarieAction, in environment: MarieEnvironment, follows: Bool = false, from area: ServerArea? = nil)
        -> UUID
    {
        var run = CommandRun(action: action, follows: follows, title: texts.name(action, in: environment))
        run.origin = area
        runs[environment] = run
        if let area { area.pick(environment) } else if action.opensOutput { showOutput(environment) }
        return run.id
    }

    /// A failure is shown: in the window, unless the area it was started in is still to be seen.
    func finish(_ id: UUID, in environment: MarieEnvironment, code: Int32) {
        var failed = false
        let current = update(id, environment) { run in
            run.isRunning = false
            run.exitCode = code
            if run.cancelled {
                run.buffer.appendLine(texts.aborted)
            } else {
                run.buffer.appendLine(texts.finished(code))
                failed = code != 0
            }
        }
        guard current else { return }
        processes[environment] = nil
        refreshHealth()
        updates?.commandEnded()
        if failed, runs[environment]?.origin?.isOnScreen != true { showOutput(environment) }
    }

    /// Stops the running command (a followed log, or one that takes too long).
    func stopRun(_ environment: MarieEnvironment) {
        guard runs[environment]?.isRunning == true else { return }
        runs[environment]?.cancelled = true
        processes[environment]?.terminate()
    }

    /// On quit: nothing keeps running except a development server that has come up.
    func stopAll() {
        for environment in MarieEnvironment.allCases { stopRun(environment) }
    }

    private func confirmation(_ action: MarieAction, in environment: MarieEnvironment) -> NSAlert {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = texts.confirmTitle(action, in: environment, of: title(environment))
        alert.informativeText = texts.confirmText(action)
        alert.addButton(withTitle: texts.name(action, in: environment))
        alert.addButton(withTitle: texts.cancel)
        return alert
    }

    /// False once another command has taken the environment's place.
    private func update(_ id: UUID, _ environment: MarieEnvironment, _ change: (inout CommandRun) -> Void) -> Bool {
        guard runs[environment]?.id == id else { return false }
        change(&runs[environment]!)
        return true
    }

    private func execute(_ plan: CommandPlan, run id: UUID, in environment: MarieEnvironment) async {
        var code: Int32 = 0
        for step in plan.steps {
            guard runs[environment]?.id == id, runs[environment]?.cancelled == false else { break }
            _ = update(id, environment) { $0.buffer.appendLine("$ " + step.display) }
            do {
                if case .detached(let logFile, let pidFile) = step.mode {
                    code = try await launchServer(step, logFile: logFile, pidFile: pidFile, run: id, in: environment)
                } else {
                    code = try await runToEnd(step, run: id, in: environment)
                }
            } catch {
                _ = update(id, environment) { $0.buffer.appendLine(texts.couldNotStart(error.localizedDescription)) }
                code = -1
            }
            if code != 0 { break }
        }

        finish(id, in: environment, code: code)
    }

    private func childEnvironment(_ step: CommandPlan) -> [String: String] {
        Plans.childEnvironment(inherited: ProcessInfo.processInfo.environment, adding: step.environment)
    }

    private func runToEnd(_ step: CommandPlan, run id: UUID, in environment: MarieEnvironment) async throws -> Int32 {
        let (process, events) = try ProcessRunner.start(
            executable: step.executable, arguments: step.arguments, environment: childEnvironment(step),
            workingDirectory: step.workingDirectory, output: .events)
        processes[environment] = process
        var code: Int32 = -1
        for await event in events {
            switch event {
            case .output(let data):
                // The events are read to their end even when nobody shows them any more.
                _ = update(id, environment) { $0.buffer.append(data) }
            case .exit(let status):
                code = status
            }
        }
        return code
    }

    /// Starts the development server and waits until it answers, ends or two minutes pass.
    private func launchServer(
        _ step: CommandPlan, logFile: String, pidFile: String, run id: UUID, in environment: MarieEnvironment
    ) async throws -> Int32 {
        let files = FileManager.default
        try files.createDirectory(atPath: paths.logDirectory, withIntermediateDirectories: true)
        try ProcessRunner.createLog(logFile)
        let handle = FileHandle(forWritingAtPath: logFile)
        let offset = try handle?.seekToEnd() ?? 0
        try handle?.write(contentsOf: Data("=== MARIE: \(Date().ISO8601Format()) ===\n".utf8))
        try handle?.close()

        let (process, _) = try ProcessRunner.start(
            executable: step.executable, arguments: step.arguments, environment: childEnvironment(step),
            workingDirectory: step.workingDirectory, output: .appendTo(logFile))
        processes[environment] = process
        try String(process.pid).write(toFile: pidFile, atomically: true, encoding: .utf8)
        _ = update(id, environment) { $0.buffer.appendLine(texts.serverComingUp) }

        let url = settings.commands.urlString(for: environment)
        let deadline = Date().addingTimeInterval(120)
        while Date() < deadline {
            if runs[environment]?.id != id || runs[environment]?.cancelled == true { return -1 }
            if let status = process.exitCode {
                showLog(logFile, from: offset, run: id, in: environment)
                _ = update(id, environment) { $0.buffer.appendLine(texts.serverExited) }
                return status == 0 ? 1 : status
            }
            if await HealthCheck.check(url) == .running {
                _ = update(id, environment) { $0.buffer.appendLine(texts.serverUp) }
                return 0
            }
            try? await Task.sleep(for: .seconds(1))
        }
        showLog(logFile, from: offset, run: id, in: environment)
        _ = update(id, environment) { $0.buffer.appendLine(texts.serverSilent) }
        return 1
    }

    /// The part of the log written since `offset`, at most its last 64 KB.
    private func showLog(_ path: String, from offset: UInt64, run id: UUID, in environment: MarieEnvironment) {
        guard let handle = FileHandle(forReadingAtPath: path) else { return }
        defer { try? handle.close() }
        guard let end = try? handle.seekToEnd() else { return }
        let start = max(offset, end > 65_536 ? end - 65_536 : 0)
        guard (try? handle.seek(toOffset: start)) != nil, let data = try? handle.readToEnd() else { return }
        _ = update(id, environment) {
            $0.buffer.append(data)
            $0.buffer.appendLine("")
        }
    }
}
