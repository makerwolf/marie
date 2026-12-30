import MobileCore
import UIKit
import WebKit

/// What a browser shows for a page by itself. Files, photos and the camera of a file field are offered by iOS.
extension WebPage: WKUIDelegate {
    /// `window.open` comes here without being asked by the navigation rules.
    public func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        _ = decide(action, newWindow: true)
        return nil
    }

    public func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
        _ = await ask(title(of: frame), message, canCancel: false)
    }

    public func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo
    ) async -> Bool {
        await ask(title(of: frame), message) != nil
    }

    public func webView(
        _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
        initiatedByFrame frame: WKFrameInfo
    ) async -> String? {
        await ask(title(of: frame), prompt, field: defaultText ?? "")
    }

    /// The site that speaks, so that the text of a page, or of a frame inside it, does not pass for the app's.
    private func title(of frame: WKFrameInfo) -> String {
        switch Navigation.speaker(frame, page: webView.url, home: home) {
        case .home: "MARIE"
        case .site(let host): host
        case .unnamed: Texts.current.unnamedPage
        }
    }

    /// Nil if cancelled, else the text of the field. Also nil if nothing can be shown just now, because another dialog is on its
    /// way out or the page is not on the screen.
    func ask(_ title: String, _ message: String, ok: String = Texts.current.ok, canCancel: Bool = true, field: String? = nil) async -> String? {
        guard var top = webView.window?.rootViewController else { return nil }
        while let above = top.presentedViewController, !above.isBeingDismissed { top = above }
        guard top.presentedViewController == nil, !top.isBeingDismissed, top.view.window != nil else { return nil }
        return await Reply<String?>.wait(otherwise: nil) { reply in
            let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
            if let field { alert.addTextField { $0.text = field } }
            // Only the buttons hold the reply: an alert that is taken away answers by going.
            if canCancel {
                alert.addAction(UIAlertAction(title: Texts.current.cancel, style: .cancel) { _ in reply.give(nil) })
            }
            alert.addAction(UIAlertAction(title: ok, style: .default) { [weak alert] _ in
                reply.give(alert?.textFields?.first?.text ?? "")
            })
            top.present(alert, animated: true)
        }
    }
}

/// Downloads, also of files the page builds itself: into a folder of the app, then shown, from where they can be shared or
/// saved. The folder is emptied when the preview closes, at the next download and with another server. A file of another site is
/// asked for first.
extension WebPage: WKDownloadDelegate {
    static let folder = URL.temporaryDirectory.appending(path: "Downloads", directoryHint: .isDirectory)

    public func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloadStarts[ObjectIdentifier(download)] = DownloadStart(navigationAction, shown: webView.url)
        download.delegate = self
    }

    public func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        if let url = navigationResponse.response.url {
            downloadStarts[ObjectIdentifier(download)] = starts.take(url, intoMainFrame: navigationResponse.isForMainFrame, shown: webView.url)
        }
        download.delegate = self
    }

    public func download(
        _ download: WKDownload, decidedPolicyForHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> WKDownload.RedirectPolicy {
        guard let url = request.url, let start = downloadStarts[ObjectIdentifier(download)],
              Navigation.download(url, start: start, home: home) != .refuse
        else {
            tellRefused(request.url)
            return .cancel
        }
        return .allow
    }

    func tellRefused(_ url: URL?) {
        downloadProblem = .refused(host: Navigation.foreignHost(of: url, home: home) ?? foreignHost ?? home.host)
    }

    /// By the last address, before a byte is written.
    private func mayLoad(_ url: URL?, start: DownloadStart?, name: String) async -> Bool {
        guard let url, let start else { return false }
        switch Navigation.download(url, start: start, home: home) {
        case .allow: return true
        case .refuse:
            tellRefused(url)
            return false
        case .ask(let host):
            // One question at a time: a page must not bury the screen under them.
            guard !asksForDownload else { return false }
            asksForDownload = true
            defer { asksForDownload = false }
            if let confirmDownload { return await confirmDownload(host, name) }
            let texts = Texts.current
            return await ask(texts.downloadQuestion(host), texts.downloadQuestionText(name), ok: texts.download) != nil
        }
    }

    /// What was shown is not kept.
    func emptyDownloads() { if destinations.isEmpty { Self.removeDownloads() } }

    /// Also for what a server left behind has sent.
    public static func removeDownloads() { try? FileManager.default.removeItem(at: folder) }

    public func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let start = downloadStarts.removeValue(forKey: ObjectIdentifier(download))
        guard await mayLoad(response.url, start: start, name: DownloadName.safe(suggestedFilename)) else { return nil }
        let files = FileManager.default
        if destinations.isEmpty { try? files.removeItem(at: Self.folder) }
        do { try files.createDirectory(at: Self.folder, withIntermediateDirectories: true) } catch {
            downloadProblem = .failed
            return nil
        }
        let pending = Set(destinations.values.map(\.path))
        let url = DownloadName.free(suggestedFilename, in: Self.folder) { pending.contains($0.path) || files.fileExists(atPath: $0.path) }
        destinations[ObjectIdentifier(download)] = url
        return url
    }

    public func downloadDidFinish(_ download: WKDownload) {
        downloaded = destinations.removeValue(forKey: ObjectIdentifier(download))
    }

    public func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        downloadStarts[ObjectIdentifier(download)] = nil
        guard destinations.removeValue(forKey: ObjectIdentifier(download)) != nil else { return }
        downloadProblem = .failed
    }
}
