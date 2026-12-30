import WebKit

/// What WebKit says about a frame, in the words of the rules.
extension Origin {
    /// Nil for a frame without an origin of its own, such as a sandboxed one.
    @MainActor
    public init?(_ frame: WKFrameInfo) {
        let origin = frame.securityOrigin
        self.init(protocol: origin.protocol, host: origin.host, port: origin.port)
    }
}

extension DownloadStart {
    /// - Parameter shown: the page in the main frame.
    @MainActor
    public init(_ action: WKNavigationAction, shown: URL?) {
        self.init(
            origin: Origin(action.sourceFrame), fromMainFrame: action.sourceFrame.isMainFrame,
            intoMainFrame: action.targetFrame?.isMainFrame ?? true, shown: shown)
    }
}

extension Navigation {
    @MainActor
    public static func speaker(_ frame: WKFrameInfo, page: URL?, home: Origin) -> Speaker {
        speaker(
            origin: Origin(frame), address: frame.request.url, mainFrame: frame.isMainFrame, page: page, home: home)
    }
}
