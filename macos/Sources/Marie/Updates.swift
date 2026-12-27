import AppKit
import Observation
import Sparkle

/// New versions of the app, loaded and installed by Sparkle. Only a published build has the address of the feed (bundle.sh).
/// An update is loaded quietly and installed at quitting; until then the panel and the menu say so, and no window opens by
/// itself. It is never installed under a running command.
@MainActor
@Observable
final class Updates: NSObject {
    /// The version that is loaded and waits for the app to quit.
    private(set) var ready: String?
    /// A version that was found and is shown in Sparkle's window at the person's wish.
    private(set) var found: String?
    var looks = true {
        didSet { if looks != oldValue { controller?.updater.automaticallyChecksForUpdates = looks } }
    }
    var installs = true {
        didSet { if installs != oldValue { controller?.updater.automaticallyDownloadsUpdates = installs } }
    }

    @ObservationIgnored private let isBusy: () -> Bool
    @ObservationIgnored private var controller: SPUStandardUpdaterController?
    @ObservationIgnored private var install: (() -> Void)?
    /// A restart asked for in Sparkle's window while a command runs.
    @ObservationIgnored private var postponed: (() -> Void)?

    static var hasFeed: Bool { Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") is String }

    static var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "–"
    }

    init(isBusy: @escaping () -> Bool) { self.isBusy = isBusy }

    /// For the pictures of `--snapshot`.
    init(sample version: String, isReady: Bool) {
        isBusy = { false }
        if isReady { ready = version } else { found = version }
    }

    func start() {
        guard controller == nil else { return }
        let controller = SPUStandardUpdaterController(
            startingUpdater: false, updaterDelegate: self, userDriverDelegate: self)
        self.controller = controller
        looks = controller.updater.automaticallyChecksForUpdates
        installs = controller.updater.automaticallyDownloadsUpdates
        controller.startUpdater()
    }

    /// Whether the menu item can do something now.
    var mayAct: Bool { ready != nil ? !isBusy() : controller?.updater.canCheckForUpdates == true }

    /// Installs what is loaded and starts the app again; else looks for a new version and shows the answer.
    func check() {
        guard ready != nil else { return controller?.checkForUpdates(nil) ?? () }
        // Can be called again if a page with unsaved input kept the app from quitting.
        if !isBusy() { install?() }
    }

    // MARK: What Sparkle reports

    func loaded(_ version: String, install: @escaping () -> Void) {
        found = nil
        ready = version
        self.install = install
    }

    /// True if the restart has to wait for a running command.
    func postpones(_ restart: @escaping () -> Void) -> Bool {
        guard isBusy() else { return false }
        postponed = restart
        return true
    }

    func commandEnded() {
        guard let restart = postponed, !isBusy() else { return }
        postponed = nil
        restart()
    }

    func noticed(_ version: String?) { found = version }
}

extension Updates: SPUUpdaterDelegate {
    func updater(
        _ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem,
        immediateInstallationBlock immediateInstallHandler: @escaping () -> Void
    ) -> Bool {
        loaded(item.displayVersionString, install: immediateInstallHandler)
        return true
    }

    func updater(
        _ updater: SPUUpdater, shouldPostponeRelaunchForUpdate item: SUAppcastItem,
        untilInvokingBlock installHandler: @escaping () -> Void
    ) -> Bool {
        postpones(installHandler)
    }
}

extension Updates: @preconcurrency SPUStandardUserDriverDelegate {
    var supportsGentleScheduledUpdateReminders: Bool { true }

    /// What was not asked for opens no window.
    func standardUserDriverShouldHandleShowingScheduledUpdate(_ update: SUAppcastItem, andInImmediateFocus immediateFocus: Bool)
        -> Bool { false }

    func standardUserDriverWillHandleShowingUpdate(
        _ handleShowingUpdate: Bool, forUpdate update: SUAppcastItem, state: SPUUserUpdateState
    ) {
        if !handleShowingUpdate { noticed(update.displayVersionString) }
    }

    func standardUserDriverWillFinishUpdateSession() { noticed(nil) }
}
