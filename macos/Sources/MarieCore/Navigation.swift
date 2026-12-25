import Foundation

public enum NavigationDecision: String, Sendable {
    /// In the same place.
    case allow
    /// A new tab of the same installation.
    case newTab
    /// The default browser, or the mail or phone app.
    case external
    case refuse
    case download
}

public struct NavigationRequest: Sendable {
    public var url: URL
    /// A click on a link, as opposed to a navigation the page or a server started.
    public var linkClicked: Bool
    /// `target=_blank` or `window.open`.
    public var newWindow: Bool
    public var mainFrame: Bool
    public var wantsDownload: Bool

    public init(
        url: URL, linkClicked: Bool = false, newWindow: Bool = false, mainFrame: Bool = true, wantsDownload: Bool = false
    ) {
        self.url = url
        self.linkClicked = linkClicked
        self.newWindow = newWindow
        self.mainFrame = mainFrame
        self.wantsDownload = wantsDownload
    }
}

/// Which address opens where (ADR-0072, section 2).
public enum Navigation {
    /// - Parameters:
    ///   - home: the installation of the window.
    ///   - current: the page now shown. On a foreign one (the sign-in at the bank) links stay in the window.
    public static func decide(_ request: NavigationRequest, home: Origin, current: URL?) -> NavigationDecision {
        let url = request.url
        let scheme = url.scheme?.lowercased() ?? ""
        if request.wantsDownload { return ["http", "https", "blob", "data"].contains(scheme) ? .download : .refuse }
        if scheme == "about" {
            let page = url.absoluteString
            return !request.newWindow && (page == "about:blank" || page == "about:srcdoc") ? .allow : .refuse
        }
        // What a frame inside the page shows is the page's own matter.
        if !request.newWindow && !request.mainFrame {
            return ["http", "https", "blob", "data"].contains(scheme) ? .allow : .refuse
        }
        let shown = current.flatMap(pageOrigin)
        if scheme == "blob" {
            let inner = pageOrigin(url)
            if inner == home { return request.newWindow ? .newTab : .allow }
            return !request.newWindow && inner != nil && inner == shown ? .allow : .refuse
        }
        guard let origin = Origin(url) else {
            return request.linkClicked && (scheme == "mailto" || scheme == "tel") ? .external : .refuse
        }
        if origin == home { return request.newWindow ? .newTab : .allow }
        if request.newWindow { return .external }
        // To the bank the web app leaves by itself (`lib/navigation.ts`); a link on a page of MARIE goes to the browser.
        if request.linkClicked && (shown == nil || shown == home) { return .external }
        if origin.scheme == "https" { return .allow }
        // As `isSafeRedirect` of the web app: plain http on this Mac, for development and tests.
        return Host.isThisMac(origin.host) && Host.isThisMac(home.host) ? .allow : .refuse
    }

    /// The host to name above a page that is not of the installation; the whole origin if only scheme or port differ.
    public static func foreignHost(of page: URL?, home: Origin) -> String? {
        guard let origin = page.flatMap(pageOrigin), origin != home else { return nil }
        return origin.host == home.host ? origin.description : origin.host
    }

    /// A `blob:` address belongs to the origin inside it.
    private static func pageOrigin(_ url: URL) -> Origin? {
        if url.scheme?.lowercased() == "blob" {
            return URL(string: String(url.absoluteString.dropFirst("blob:".count))).flatMap(Origin.init)
        }
        return Origin(url)
    }
}
