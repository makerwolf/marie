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
    /// Who asked; nil: the page now shown.
    public var start: DownloadStart?

    public init(
        url: URL, linkClicked: Bool = false, newWindow: Bool = false, mainFrame: Bool = true, wantsDownload: Bool = false,
        start: DownloadStart? = nil
    ) {
        self.url = url
        self.linkClicked = linkClicked
        self.newWindow = newWindow
        self.mainFrame = mainFrame
        self.wantsDownload = wantsDownload
        self.start = start
    }
}

/// Who started what may become a download.
public struct DownloadStart: Equatable, Sendable {
    /// Of the frame that asked; nil if it has none of its own (a sandboxed frame) or the app itself asked.
    public var origin: Origin?
    public var fromMainFrame: Bool
    /// Whether the main frame was to show it.
    public var intoMainFrame: Bool
    /// The page in the main frame at that time.
    public var shown: URL?

    public init(origin: Origin? = nil, fromMainFrame: Bool = true, intoMainFrame: Bool = true, shown: URL?) {
        self.origin = origin
        self.fromMainFrame = fromMainFrame
        self.intoMainFrame = intoMainFrame
        self.shown = shown
    }
}

public enum DownloadDecision: Equatable, Sendable {
    case allow
    /// The person decides; the host is that of the file, or of the page that made it.
    case ask(host: String)
    case refuse
}

/// WebKit says who started a navigation when it begins, and that it is a download when its answer is there. This holds the first
/// until the second, by the address after all redirects, for each of which WebKit asks anew.
public struct NavigationStarts: Sendable {
    private var all: [(address: String, start: DownloadStart)] = []

    public init() {}

    public mutating func note(_ start: DownloadStart, for url: URL) {
        all.append((Self.key(url), start))
        // Not every navigation gets an answer.
        if all.count > 50 { all.removeFirst() }
    }

    /// If it was not noted, the page shown is taken for the one that asked; for a frame inside it, nobody is.
    public mutating func take(_ url: URL, intoMainFrame: Bool, shown: URL?) -> DownloadStart {
        guard let index = all.lastIndex(where: { $0.address == Self.key(url) && $0.start.intoMainFrame == intoMainFrame })
        else { return DownloadStart(fromMainFrame: intoMainFrame, intoMainFrame: intoMainFrame, shown: shown) }
        return all.remove(at: index).start
    }

    /// An answer comes without the fragment.
    private static func key(_ url: URL) -> String { String(url.absoluteString.prefix { $0 != "#" }) }
}

/// Whose words a dialog shows.
public enum Speaker: Equatable, Sendable {
    /// The installation.
    case home
    case site(String)
    /// A frame that belongs to no site that could be named.
    case unnamed
}

/// Which address opens where (ADR-0072, section 2).
public enum Navigation {
    /// - Parameters:
    ///   - home: the installation of the window.
    ///   - current: the page now shown. On a foreign one (the sign-in at the bank) links stay in the window.
    public static func decide(_ request: NavigationRequest, home: Origin, current: URL?) -> NavigationDecision {
        let url = request.url
        let scheme = url.scheme?.lowercased() ?? ""
        if request.wantsDownload {
            return download(url, start: request.start ?? DownloadStart(shown: current), home: home) == .refuse ? .refuse : .download
        }
        if scheme == "about" {
            let page = url.absoluteString
            return !request.newWindow && (page == "about:blank" || page == "about:srcdoc") ? .allow : .refuse
        }
        // What a frame inside the page shows is the page's own matter, but not in the clear over the internet.
        if !request.newWindow && !request.mainFrame {
            if isOpenlyReadable(url) { return .refuse }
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

    /// Whether a file is loaded. Asked when a download begins and again once its last address is known. The installation's own
    /// files come by themselves. Another site's need the person's word, and what a frame inside a page starts is refused: the
    /// person sees only the page around it.
    public static func download(_ url: URL, start: DownloadStart, home: Origin) -> DownloadDecision {
        let scheme = url.scheme?.lowercased() ?? ""
        guard ["http", "https", "blob", "data"].contains(scheme), !isOpenlyReadable(url) else { return .refuse }
        let file = pageOrigin(url)
        // Without a page there, it was the app that opened the address.
        let starter = start.origin ?? (start.fromMainFrame ? (start.shown.map(pageOrigin) ?? home) : nil)
        // A `data:` address belongs to whoever made it.
        if starter == home && (file == home || scheme == "data") { return .allow }
        guard start.fromMainFrame, start.intoMainFrame, let host = named(file, home: home) ?? named(starter, home: home)
        else { return .refuse }
        return .ask(host: host)
    }

    /// Plain http to a host outside this Mac and private networks.
    private static func isOpenlyReadable(_ url: URL) -> Bool {
        guard let origin = Origin(url) else { return false }
        return origin.scheme == "http" && !Host.isPrivate(origin.host)
    }

    /// The host to name above a page that is not of the installation; the whole origin if only scheme or port differ.
    public static func foreignHost(of page: URL?, home: Origin) -> String? { named(page.flatMap(pageOrigin), home: home) }

    /// Nil for the installation's own.
    private static func named(_ origin: Origin?, home: Origin) -> String? {
        guard let origin, origin != home else { return nil }
        return origin.host == home.host ? origin.description : origin.host
    }

    /// Who speaks in a dialog of a page: the frame that opened it, not the page around it.
    /// - Parameters:
    ///   - address: what the frame shows, for one without an origin of its own.
    ///   - page: what the main frame shows.
    public static func speaker(origin: Origin?, address: URL?, mainFrame: Bool, page: URL?, home: Origin) -> Speaker {
        if let origin { return named(origin, home: home).map(Speaker.site) ?? .home }
        if let host = named(address.flatMap(pageOrigin), home: home) { return .site(host) }
        guard mainFrame else { return .unnamed }
        return foreignHost(of: page, home: home).map(Speaker.site) ?? .home
    }

    /// A `blob:` address belongs to the origin inside it.
    private static func pageOrigin(_ url: URL) -> Origin? {
        if url.scheme?.lowercased() == "blob" {
            return URL(string: String(url.absoluteString.dropFirst("blob:".count))).flatMap(Origin.init)
        }
        return Origin(url)
    }
}
