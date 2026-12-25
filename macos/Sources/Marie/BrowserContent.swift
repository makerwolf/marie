import MarieCore
import SwiftUI
import WebKit

/// The inside of a tab: strips, find bar, the page, and over it the app's own pages.
struct BrowserContent: View {
    @Bindable var page: BrowserPage
    let area: ServerArea
    let model: AppModel?

    private var texts: L10n { page.texts }

    var body: some View {
        ZStack {
            bookkeeping
                .disabled(area.isShown)
                .accessibilityHidden(area.isShown)
            if area.isShown, let model { ServerView(model: model, area: area) }
        }
    }

    private var bookkeeping: some View {
        VStack(spacing: 0) {
            if page.isDevelopment {
                strip(Theme.warnSoft, Theme.warn) {
                    Image(systemName: "hammer.fill")
                    Text(texts.development).fontWeight(.semibold)
                }
            }
            if let host = page.foreignHost {
                strip(Theme.accentSoft, Theme.text) {
                    Image(systemName: "arrow.up.right.square")
                    Text(texts.foreignPage(host)).lineLimit(1).truncationMode(.middle)
                    Button(texts.backToMarie) { page.returnToMarie() }
                        .buttonStyle(PanelButtonStyle(kind: .tinted))
                }
            }
            if let notice = page.notice { noticeStrip(notice) }
            if page.findShown { FindBar(page: page) }
            ZStack {
                WebViewHost(webView: page.webView, hidden: page.problem != nil || area.isShown)
                if let problem = page.problem { problemPage(problem) }
            }
        }
        .background(Theme.bg)
    }

    private func strip(_ background: Color, _ foreground: Color, @ViewBuilder content: () -> some View) -> some View {
        HStack(spacing: 8, content: content)
            .font(.system(size: 12))
            .foregroundStyle(foreground)
            .frame(maxWidth: .infinity, minHeight: 30)
            .padding(.horizontal, 12)
            .background(background)
    }

    private func noticeStrip(_ notice: BrowserPage.Notice) -> some View {
        let failed = notice.file == nil
        return strip(failed ? Theme.dangerSoft : Theme.okSoft, failed ? Theme.danger : Theme.text) {
            Image(systemName: failed ? "exclamationmark.triangle.fill" : "arrow.down.circle.fill")
            Text(notice.text).lineLimit(1).truncationMode(.middle)
            if let file = notice.file {
                Button(texts.showInFinder) { page.reveal(file) }.buttonStyle(PanelButtonStyle(kind: .tinted))
            }
            Button { page.notice = nil } label: { Image(systemName: "xmark") }
                .buttonStyle(PanelButtonStyle(square: true))
                .accessibilityLabel(texts.close)
        }
        // A good notice goes by itself; a failure stays until it is closed.
        .task(id: notice) {
            guard !failed, (try? await Task.sleep(for: .seconds(12))) != nil else { return }
            page.notice = nil
        }
    }

    private func problemPage(_ problem: LoadProblem) -> some View {
        let url = page.failed
        let host = url?.host() ?? page.home.host
        let own = url.flatMap(Origin.init) == page.home
        let (symbol, title, text): (String, String, String) = switch problem {
        case .unreachable:
            ("network.slash", texts.unreachableTitle,
             own ? texts.unreachableText(host) : texts.unreachableForeignText(host))
        case .certificate: ("lock.trianglebadge.exclamationmark", texts.certificateTitle, texts.certificateText(host))
        case .crashed: ("exclamationmark.triangle", texts.loadFailedTitle, texts.crashedText)
        case .other(let reason): ("exclamationmark.triangle", texts.loadFailedTitle, reason)
        }
        return VStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 36, weight: .light)).foregroundStyle(Theme.muted)
            Text(title).font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.text)
            Text(text)
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 440)
            HStack(spacing: 8) {
                Button(texts.retry) { page.reload() }.buttonStyle(PanelButtonStyle(kind: .prominent))
                if own, problem == .unreachable, let start = page.startServer {
                    Button(texts.startServer, action: start).buttonStyle(PanelButtonStyle(kind: .tinted))
                }
                if !own {
                    Button(texts.backToMarie) { page.returnToMarie() }.buttonStyle(PanelButtonStyle(kind: .tinted))
                }
            }
            .padding(.top, 4)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg)
    }
}

private struct FindBar: View {
    @Bindable var page: BrowserPage
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 4) {
            Spacer()
            if page.findFailed {
                Text(page.texts.notFound).font(.system(size: 11)).foregroundStyle(Theme.muted)
            }
            TextField("", text: $page.findText, prompt: Text(page.texts.findPrompt))
                .textFieldStyle(.roundedBorder)
                .font(.system(size: 12))
                .frame(width: 240)
                .focused($focused)
                .onSubmit {
                    page.find(backwards: NSEvent.modifierFlags.contains(.shift))
                    focused = true
                }
                .onChange(of: page.findText) { page.find() }
                .accessibilityLabel(page.texts.findPrompt)
            button("chevron.up", page.texts.findPrevious) { page.find(backwards: true) }
            button("chevron.down", page.texts.findNext) { page.find() }
            button("xmark", page.texts.close) { page.closeFind() }
        }
        .padding(.horizontal, 10)
        .frame(height: 34)
        .background(Theme.sunken)
        .onExitCommand { page.closeFind() }
        .onAppear { focused = true }
    }

    private func button(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: symbol) }
            .buttonStyle(PanelButtonStyle(square: true))
            .help(label)
            .accessibilityLabel(label)
    }
}

private struct WebViewHost: NSViewRepresentable {
    let webView: WKWebView
    /// Under a page or an area of the app's own, so that no key reaches it.
    let hidden: Bool

    func makeNSView(context: Context) -> WKWebView { webView }
    func updateNSView(_ view: WKWebView, context: Context) { view.isHidden = hidden }
}
