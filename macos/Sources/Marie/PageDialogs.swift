import AppKit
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
        _ = await ask(message, buttons: [texts.ok])
    }

    func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo
    ) async -> Bool {
        await ask(message, buttons: [texts.ok, texts.cancel])
    }

    func webView(
        _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
        initiatedByFrame frame: WKFrameInfo
    ) async -> String? {
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        field.stringValue = defaultText ?? ""
        return await ask(prompt, buttons: [texts.ok, texts.cancel], accessory: field) ? field.stringValue : nil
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

    private func ask(_ message: String, buttons: [String], accessory: NSView? = nil) async -> Bool {
        guard let window = webView.window else { return false }
        let alert = NSAlert()
        // The host, so that the text of a page does not pass for the app's.
        alert.messageText = foreignHost ?? "MARIE"
        alert.informativeText = message
        alert.accessoryView = accessory
        buttons.forEach { alert.addButton(withTitle: $0) }
        if let accessory { alert.window.initialFirstResponder = accessory }
        return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
    }
}
