import Foundation
import MarieCore
import WebKit

/// Downloads, also of files the page builds itself, into the downloads folder. Those of another site are asked for first.
extension BrowserPage: WKDownloadDelegate {
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloadStarts[ObjectIdentifier(download)] = DownloadStart(navigationAction, shown: webView.url)
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        if let url = navigationResponse.response.url {
            downloadStarts[ObjectIdentifier(download)] = starts.take(url, intoMainFrame: navigationResponse.isForMainFrame, shown: webView.url)
        }
        download.delegate = self
    }

    func download(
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
        notice = Notice(text: texts.downloadRefused(Navigation.foreignHost(of: url, home: home) ?? foreignHost ?? home.host))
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
            // One question at a time: a page must not bury the window under them.
            guard !asksForDownload else { return false }
            asksForDownload = true
            defer { asksForDownload = false }
            if let confirmDownload { return await confirmDownload(host, name) }
            return await ask(texts.downloadQuestion(host), texts.downloadQuestionText(name), buttons: [texts.download, texts.cancel])
        }
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let start = downloadStarts.removeValue(forKey: ObjectIdentifier(download))
        guard await mayLoad(response.url, start: start, name: DownloadName.safe(suggestedFilename)) else { return nil }
        do {
            try FileManager.default.createDirectory(at: downloadFolder, withIntermediateDirectories: true)
        } catch {
            notice = Notice(text: texts.downloadFailed(DownloadName.safe(suggestedFilename)))
            return nil
        }
        // A file of a download under way may not exist yet.
        let pending = Set(destinations.values.map(\.path))
        let url = DownloadName.free(suggestedFilename, in: downloadFolder) {
            pending.contains($0.path) || (try? FileManager.default.attributesOfItem(atPath: $0.path)) != nil
        }
        destinations[ObjectIdentifier(download)] = url
        return url
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard var url = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        // Tells macOS to look at a program or a script before it runs. Not by `LSFileQuarantineEnabled` in the Info.plist: that
        // would mark all that the commands of the server control write too, and macOS ends a program so marked.
        var values = URLResourceValues()
        values.quarantineProperties = [
            kLSQuarantineAgentNameKey as String: "MARIE", kLSQuarantineTypeKey as String: kLSQuarantineTypeWebDownload as String,
        ]
        try? url.setResourceValues(values)
        notice = Notice(text: texts.downloaded(url.lastPathComponent), file: url)
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        downloadStarts[ObjectIdentifier(download)] = nil
        guard let url = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        // The part that arrived is not the file.
        try? FileManager.default.removeItem(at: url)
        notice = Notice(text: texts.downloadFailed(url.lastPathComponent))
    }
}
