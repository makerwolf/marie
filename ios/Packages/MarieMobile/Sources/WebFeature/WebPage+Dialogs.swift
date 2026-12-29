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
        _ = await ask(message, canCancel: false)
    }

    public func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo
    ) async -> Bool {
        await ask(message) != nil
    }

    public func webView(
        _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
        initiatedByFrame frame: WKFrameInfo
    ) async -> String? {
        await ask(prompt, field: defaultText ?? "")
    }

    /// Nil if cancelled, else the text of the field.
    private func ask(_ message: String, canCancel: Bool = true, field: String? = nil) async -> String? {
        guard var top = webView.window?.rootViewController else { return nil }
        while let above = top.presentedViewController, !above.isBeingDismissed { top = above }
        return await withCheckedContinuation { continuation in
            // The host, so that the text of a page does not pass for the app's.
            let alert = UIAlertController(title: foreignHost ?? "MARIE", message: message, preferredStyle: .alert)
            if let field { alert.addTextField { $0.text = field } }
            if canCancel {
                alert.addAction(UIAlertAction(title: Texts.current.cancel, style: .cancel) { _ in continuation.resume(returning: nil) })
            }
            alert.addAction(UIAlertAction(title: Texts.current.ok, style: .default) { [weak alert] _ in
                continuation.resume(returning: alert?.textFields?.first?.text ?? "")
            })
            top.present(alert, animated: true)
        }
    }
}

/// Downloads, also of files the page builds itself: into a folder of the app, then shown, from where they can be shared or
/// saved. The folder is emptied at the next download.
extension WebPage: WKDownloadDelegate {
    private static let folder = URL.temporaryDirectory.appending(path: "Downloads", directoryHint: .isDirectory)

    public func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    public func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    public func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let files = FileManager.default
        if destinations.isEmpty { try? files.removeItem(at: Self.folder) }
        do { try files.createDirectory(at: Self.folder, withIntermediateDirectories: true) } catch {
            downloadFailed = true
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
        guard destinations.removeValue(forKey: ObjectIdentifier(download)) != nil else { return }
        downloadFailed = true
    }
}
