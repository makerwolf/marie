import AppKit
import MarieCore
import WebKit

/// What a browser shows for a page by itself. As sheets: a modal loop inside these tasks would hold the main queue.
/// WebKit does not say which types a file input accepts, so the panel offers all.
extension BrowserPage: WKUIDelegate {
    /// `window.open` comes here without being asked by the navigation rules.
    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        _ = decide(action, newWindow: true)
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
        _ = await ask(title(of: frame), message, buttons: [texts.ok])
    }

    func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo
    ) async -> Bool {
        await ask(title(of: frame), message, buttons: [texts.ok, texts.cancel])
    }

    func webView(
        _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
        initiatedByFrame frame: WKFrameInfo
    ) async -> String? {
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        field.stringValue = defaultText ?? ""
        return await ask(title(of: frame), prompt, buttons: [texts.ok, texts.cancel], accessory: field) ? field.stringValue : nil
    }

    func webView(
        _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo
    ) async -> [URL]? {
        guard let window = webView.window else { return nil }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil
    }

    /// The site that speaks, so that the text of a page, or of a frame inside it, does not pass for the app's.
    private func title(of frame: WKFrameInfo) -> String {
        switch Navigation.speaker(frame, page: webView.url, home: home) {
        case .home: "MARIE"
        case .site(let host): host
        case .unnamed: texts.unnamedPage
        }
    }

    func ask(_ title: String, _ message: String, buttons: [String], accessory: NSView? = nil) async -> Bool {
        guard let window = webView.window else { return false }
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.accessoryView = accessory
        buttons.forEach { alert.addButton(withTitle: $0) }
        if let accessory { alert.window.initialFirstResponder = accessory }
        return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
    }
}
