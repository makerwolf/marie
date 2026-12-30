import AppKit
import MarieCore
import Observation
import WebKit

/// One page of one installation: the web view, the rules of navigation and what the strips and the app's own pages show.
/// The page gets no way to call the app: no script message handler and no user script (ADR-0072, section 1).
@MainActor
@Observable
final class BrowserPage: NSObject, WKNavigationDelegate {
    struct Notice: Equatable {
        var text: String
        /// The downloaded file; nil for a failure.
        var file: URL?
    }

    @ObservationIgnored let webView: MarieWebView
    let home: Origin
    @ObservationIgnored let texts: L10n
    @ObservationIgnored let downloadFolder: URL

    var title = ""
    var canGoBack = false
    var canGoForward = false
    var foreignHost: String?
    var problem: LoadProblem?
    var notice: Notice?
    var findShown = false
    var findText = ""
    var findFailed = false
    /// Of the installation, kept up to date from the settings.
    var installationName = ""
    var isDevelopment = false
    /// Set where server control runs this installation.
    var startServer: (() -> Void)?

    @ObservationIgnored var onChange: () -> Void = {}
    @ObservationIgnored var onNewTab: (URL) -> Void = { _ in }
    @ObservationIgnored var openExternally: (URL) -> Void = { _ in }
    @ObservationIgnored var reveal: (URL) -> Void = { NSWorkspace.shared.activateFileViewerSelecting([$0]) }

    @ObservationIgnored var destinations: [ObjectIdentifier: URL] = [:]
    /// Who started what is on its way, and the downloads made of it.
    @ObservationIgnored var starts = NavigationStarts()
    @ObservationIgnored var downloadStarts: [ObjectIdentifier: DownloadStart] = [:]
    @ObservationIgnored var asksForDownload = false
    /// Host and file name; tests answer in place of the person.
    @ObservationIgnored var confirmDownload: ((String, String) async -> Bool)?
    @ObservationIgnored private var requested: URL?
    private(set) var failed: URL?
    @ObservationIgnored private var lastOwn: URL?
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private var crashes = CrashGuard()
    @ObservationIgnored private var waiting: Task<Void, Never>?
    @ObservationIgnored private var delay = 2.0

    init(home: Origin, store: WKWebsiteDataStore, downloadFolder: URL, texts: L10n) {
        self.home = home
        self.texts = texts
        self.downloadFolder = downloadFolder
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store
        configuration.applicationNameForUserAgent = Self.userAgentName
        webView = MarieWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        #if DEBUG
        webView.isInspectable = true
        #endif
        observations = [
            webView.observe(\.title) { [weak self] _, _ in MainActor.assumeIsolated { self?.show() } },
            webView.observe(\.url) { [weak self] _, _ in MainActor.assumeIsolated { self?.show() } },
            webView.observe(\.canGoBack) { [weak self] _, _ in MainActor.assumeIsolated { self?.show() } },
            webView.observe(\.canGoForward) { [weak self] _, _ in MainActor.assumeIsolated { self?.show() } },
        ]
    }

    /// The end of Safari's user agent, so that sites (a bank's sign-in) and the list of sessions of the web app
    /// ("Safari · macOS") take it for what it is built on; the app's name follows for whoever reads the whole string.
    private static var userAgentName: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        return "Version/17.4 Safari/605.1.15 MARIE/\(version)"
    }

    // MARK: Where it is

    /// What the tab is about, also while the page could not be loaded.
    var address: URL? { failed ?? webView.url ?? requested }

    var shownTitle: String { title.isEmpty ? installationName : title }

    private func show() {
        title = webView.title ?? ""
        canGoBack = webView.canGoBack
        canGoForward = webView.canGoForward
        foreignHost = Navigation.foreignHost(of: failed ?? webView.url, home: home)
        if let url = webView.url, Origin(url) == home { lastOwn = url }
        onChange()
    }

    func load(_ url: URL) {
        requested = url
        webView.load(URLRequest(url: url))
    }

    func reload() {
        if let failed { load(failed) } else { webView.reload() }
    }

    func goBack() {
        clearProblem()
        webView.goBack()
    }

    func goForward() {
        clearProblem()
        webView.goForward()
    }

    func returnToMarie() {
        clearProblem()
        if let url = lastOwn ?? home.url { load(url) }
    }

    // MARK: Unsaved input

    /// The page is asked the way a browser asks before closing: a handler that calls `preventDefault` has something.
    /// A page that does not answer must not block closing.
    func holdsInput() async -> Bool {
        guard webView.url != nil else { return false }
        return await Closing.answer(within: .seconds(2), otherwise: false) { reply in
            webView.evaluateJavaScript("window.dispatchEvent(new Event('beforeunload', {cancelable: true}))") { result, _ in
                reply(result as? Bool == false)
            }
        }
    }

    // MARK: Navigation

    func decide(_ action: WKNavigationAction, newWindow: Bool) -> NavigationDecision {
        guard let url = action.request.url else { return .refuse }
        let start = DownloadStart(action, shown: webView.url)
        let request = NavigationRequest(
            url: url, linkClicked: action.navigationType == .linkActivated, newWindow: newWindow,
            mainFrame: action.targetFrame?.isMainFrame ?? true, wantsDownload: action.shouldPerformDownload, start: start)
        let decision = Navigation.decide(request, home: home, current: webView.url)
        if decision == .allow { starts.note(start, for: url) }
        if decision == .refuse, action.shouldPerformDownload { tellRefused(url) }
        if decision == .newTab { onNewTab(url) }
        if decision == .external { openExternally(url) }
        return decision
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        switch decide(action, newWindow: action.targetFrame == nil) {
        case .allow: .allow
        case .download: .download
        case .newTab, .external, .refuse: .cancel
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        let http = response.response as? HTTPURLResponse
        // A proxy whose server does not answer.
        if response.isForMainFrame, let http, (502...504).contains(http.statusCode), let url = http.url {
            fail(.unreachable, at: url)
            return .cancel
        }
        let disposition = http?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased() ?? ""
        guard let url = response.response.url else { return response.canShowMIMEType ? .allow : .cancel }
        let start = starts.take(url, intoMainFrame: response.isForMainFrame, shown: webView.url)
        guard disposition.hasPrefix("attachment") || !response.canShowMIMEType else { return .allow }
        guard Navigation.download(url, start: start, home: home) != .refuse else {
            tellRefused(url)
            return .cancel
        }
        // For `didBecome`.
        starts.note(start, for: url)
        return .download
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        clearProblem()
        show()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if problem == nil { delay = 2 }
        show()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        handle(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        handle(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if crashes.mayReload() { webView.reload() } else if let url = webView.url { fail(.crashed, at: url) }
    }

    // MARK: Pages of the app's own

    private func handle(_ error: any Error) {
        guard let problem = LoadProblem.of(error) else { return }
        let url = (error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL
        if let url = url ?? requested { fail(problem, at: url) }
    }

    func fail(_ problem: LoadProblem, at url: URL) {
        failed = url
        self.problem = problem
        show()
        waiting?.cancel()
        waiting = nil
        guard problem == .unreachable, Origin(url) == home else { return }
        let server = home.description
        waiting = Task { [weak self] in
            while !Task.isCancelled {
                guard let delay = self?.delay else { return }
                try? await Task.sleep(for: .seconds(delay))
                guard await HealthCheck.check(server) == .running, !Task.isCancelled, let self else { continue }
                // If the page still fails while the server says it is well, it is asked less and less often.
                self.delay = min(delay * 2, 60)
                return self.load(url)
            }
        }
    }

    private func clearProblem() {
        waiting?.cancel()
        waiting = nil
        problem = nil
        failed = nil
    }

    /// Before the tab goes.
    func discard() {
        waiting?.cancel()
        // A question that is still open is answered with "no"; whoever asked it waits for that.
        if let window = webView.window { window.sheets.forEach { window.endSheet($0, returnCode: .abort) } }
        observations = []
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
    }

    // MARK: Find

    func find(backwards: Bool = false) {
        guard !findText.isEmpty else { return findFailed = false }
        let configuration = WKFindConfiguration()
        configuration.backwards = backwards
        configuration.wraps = true
        webView.find(findText, configuration: configuration) { [weak self] result in
            self?.findFailed = !result.matchFound
        }
    }

    func closeFind() {
        findShown = false
        findFailed = false
        webView.window?.makeFirstResponder(webView)
    }

    func printPage() {
        guard let window = webView.window else { return }
        let operation = webView.printOperation(with: NSPrintInfo.shared)
        // Without a frame the view WebKit prints from is empty.
        operation.view?.frame = webView.bounds
        operation.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
    }
}
