import Foundation
import MarieCore
import WebKit

/// Downloads, also of files the page builds itself, into the downloads folder.
extension BrowserPage: WKDownloadDelegate {
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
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
        guard let url = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        notice = Notice(text: texts.downloaded(url.lastPathComponent), file: url)
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        guard let url = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        // The part that arrived is not the file.
        try? FileManager.default.removeItem(at: url)
        notice = Notice(text: texts.downloadFailed(url.lastPathComponent))
    }
}
