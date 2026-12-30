import MobileCore
import Observation
import UIKit
import WebKit

enum DownloadProblem: Equatable {
    case failed
    case refused(host: String)
}

/// One page of the web app: the web view and the rules of navigation, the same as on the Mac (`Navigation` of MarieKit).
/// The page gets no way to call the app: no script message handler and no user script (ADR-0072, section 1).
@MainActor
@Observable
public final class WebPage: NSObject, WKNavigationDelegate, Identifiable {
    @ObservationIgnored let webView: WKWebView
    @ObservationIgnored let home: Origin
    @ObservationIgnored private let store: WKWebsiteDataStore

    private(set) var title = ""
    private(set) var foreignHost: String?
    private(set) var problem: LoadProblem?
    private(set) var canGoBack = false
    private(set) var isLoading = false
    /// What the page opened in a new tab; it lies over this one, whose input stays.
    var child: WebPage?
    /// Shown until the person closes it.
    var downloaded: URL? { didSet { if downloaded == nil, oldValue != nil { emptyDownloads() } } }
    var downloadProblem: DownloadProblem?
    /// Where to go once the person gives up the input of the page.
    var leaving: URL?

    @ObservationIgnored var destinations: [ObjectIdentifier: URL] = [:]
    /// Who started what is on its way, and the downloads made of it.
    @ObservationIgnored var starts = NavigationStarts()
    @ObservationIgnored var downloadStarts: [ObjectIdentifier: DownloadStart] = [:]
    @ObservationIgnored var asksForDownload = false
    /// Host and file name; tests answer in place of the person.
    @ObservationIgnored var confirmDownload: ((String, String) async -> Bool)?
    @ObservationIgnored private var requested: URL?
    @ObservationIgnored private var failed: URL?
    @ObservationIgnored private var lastOwn: URL?
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private var crashes = CrashGuard()

    public init(home: Origin, store: WKWebsiteDataStore) {
        self.home = home
        self.store = store
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        // The end of Safari's own, for sites that look for it (a bank's sign-in); the app's name follows.
        configuration.applicationNameForUserAgent = "Version/18.0 Mobile/15E148 Safari/604.1 MARIE/\(version)"
        webView = WKWebView(frame: .zero, configuration: configuration)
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
            webView.observe(\.isLoading) { [weak self] _, _ in MainActor.assumeIsolated { self?.show() } },
        ]
    }

    private func show() {
        title = webView.title ?? ""
        canGoBack = webView.canGoBack
        isLoading = webView.isLoading
        foreignHost = Navigation.foreignHost(of: failed ?? webView.url, home: home)
        if let url = webView.url, Origin(url) == home { lastOwn = url }
    }

    // MARK: Where it goes

    /// A place in MARIE, such as "/receipts/…". A page with unsaved input is not left without a question.
    public func open(_ path: String) async {
        guard let url = URL(string: home.description + path) else { return }
        child = nil
        if await holdsInput() { leaving = url } else { load(url) }
    }

    /// The first page, unless one is shown already.
    public func openIfEmpty() {
        if requested == nil, let url = home.url { load(url) }
    }

    func load(_ url: URL) {
        requested = url
        problem = nil
        failed = nil
        webView.load(URLRequest(url: url))
    }

    func reload() {
        if let failed { load(failed) } else { webView.reload() }
    }

    func returnToMarie() {
        if let url = lastOwn ?? home.url { load(url) }
    }

    /// The page is asked the way a browser asks before closing: a handler that calls `preventDefault` has something. A page
    /// that does not answer in time has nothing to say.
    func holdsInput() async -> Bool {
        guard webView.url != nil, problem == nil else { return false }
        return await withCheckedContinuation { continuation in
            var waiting: CheckedContinuation<Bool, Never>? = continuation
            func answer(_ holds: Bool) {
                waiting?.resume(returning: holds)
                waiting = nil
            }
            webView.evaluateJavaScript("window.dispatchEvent(new Event('beforeunload', {cancelable: true}))") { result, _ in
                answer(result as? Bool == false)
            }
            Task {
                try? await Task.sleep(for: .seconds(2))
                answer(false)
            }
        }
    }

    // MARK: Navigation

    func decide(_ action: WKNavigationAction, newWindow: Bool) -> NavigationDecision {
        guard let url = action.request.url else { return .refuse }
        let start = DownloadStart(action, shown: webView.url)
        let decision = Navigation.decide(
            NavigationRequest(
                url: url, linkClicked: action.navigationType == .linkActivated, newWindow: newWindow,
                mainFrame: action.targetFrame?.isMainFrame ?? true, wantsDownload: action.shouldPerformDownload, start: start),
            home: home, current: webView.url)
        if decision == .allow { starts.note(start, for: url) }
        if decision == .refuse, action.shouldPerformDownload { tellRefused(url) }
        if decision == .newTab {
            let page = WebPage(home: home, store: store)
            page.load(url)
            child = page
        }
        if decision == .external { UIApplication.shared.open(url) }
        return decision
    }

    public func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        switch decide(action, newWindow: action.targetFrame == nil) {
        case .allow: .allow
        case .download: .download
        case .newTab, .external, .refuse: .cancel
        }
    }

    public func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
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

    public func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        problem = nil
        failed = nil
        show()
    }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { handle(error) }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        handle(error)
    }

    /// iOS ends the process of a page that was long in the background.
    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if crashes.mayReload() { webView.reload() } else if let url = webView.url { fail(.crashed, at: url) }
    }

    private func handle(_ error: any Error) {
        guard let problem = LoadProblem.of(error) else { return }
        let url = (error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL
        if let url = url ?? requested { fail(problem, at: url) }
    }

    private func fail(_ problem: LoadProblem, at url: URL) {
        failed = url
        self.problem = problem
        show()
    }
}
