import MobileCore
import QuickLook
import SwiftUI
import WebKit

/// The web app of the server. It brings its own title bar and navigation; the app adds one line above for what a browser has.
public struct WebScreen: View {
    @Bindable var page: WebPage
    private let texts = Texts.current

    public init(page: WebPage) { self.page = page }

    public var body: some View {
        VStack(spacing: 0) {
            if let host = page.foreignHost, page.problem == nil {
                HStack {
                    Text(texts.foreignPage(host)).font(.footnote.weight(.medium)).lineLimit(2)
                    Spacer()
                    Button(texts.backToMarie) { page.returnToMarie() }.font(.footnote.weight(.semibold))
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(Theme.warnSoft)
                .foregroundStyle(Theme.warn)
            }
            ZStack {
                WebContent(webView: page.webView)
                if let problem = page.problem { ProblemView(page: page, problem: problem) }
            }
        }
        // As the web app's title bar above and its navigation below.
        .background { VStack(spacing: 0) { Theme.bg; Theme.surface }.ignoresSafeArea() }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button(texts.back, systemImage: "chevron.left") { page.webView.goBack() }.disabled(!page.canGoBack)
                Button(texts.reload, systemImage: "arrow.clockwise") { page.reload() }
            }
        }
        .onAppear { page.openIfEmpty() }
        .quickLookPreview($page.downloaded)
        .alert(
            page.downloadProblem.map(texts.title) ?? "",
            isPresented: Binding(get: { page.downloadProblem != nil }, set: { if !$0 { page.downloadProblem = nil } })
        ) { Button(texts.ok) {} }
        .confirmationDialog(
            texts.unsavedTitle, isPresented: Binding(get: { page.leaving != nil }, set: { if !$0 { page.leaving = nil } }),
            titleVisibility: .visible, presenting: page.leaving
        ) { url in
            Button(texts.discard, role: .destructive) { page.load(url) }
        } message: { _ in Text(texts.unsavedText) }
        .sheet(item: $page.child) { child in
            NavigationStack {
                WebScreen(page: child)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button(texts.done) { page.child = nil } }
                    }
            }
        }
    }
}

private struct WebContent: UIViewRepresentable {
    let webView: WKWebView

    /// The web view outlives this screen, so it lies in a view that does not.
    func makeUIView(context: Context) -> UIView { UIView() }

    func updateUIView(_ holder: UIView, context: Context) {
        guard webView.superview !== holder else { return }
        webView.frame = holder.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        holder.addSubview(webView)
    }
}

private struct ProblemView: View {
    let page: WebPage
    let problem: LoadProblem
    private let texts = Texts.current

    var body: some View {
        ContentUnavailableView {
            Label(texts.title(problem), systemImage: problem == .certificate ? "lock.trianglebadge.exclamationmark" : "wifi.exclamationmark")
        } description: {
            Text(texts.text(problem, page.foreignHost ?? page.home.host))
        } actions: {
            Button(texts.retry) { page.reload() }.buttonStyle(.borderedProminent)
        }
        .background(Theme.bg)
    }
}

extension Texts {
    var back: String { t("Zurück", "Back") }
    var reload: String { t("Neu laden", "Reload") }
    func foreignPage(_ host: String) -> String { t("Fremde Seite: \(host)", "Another site: \(host)") }
    var backToMarie: String { t("Zurück zu MARIE", "Back to MARIE") }
    func title(_ problem: DownloadProblem) -> String {
        switch problem {
        case .failed: t("Die Datei konnte nicht geladen werden", "The file could not be downloaded")
        case .refused(let host): t("Download gesperrt: \(host)", "Download blocked: \(host)")
        }
    }
    func downloadQuestion(_ host: String) -> String { t("Datei von \(host) laden?", "Download a file from \(host)?") }
    func downloadQuestionText(_ name: String) -> String {
        t("„\(name)“ kommt nicht von Ihrem MARIE. Laden Sie nur, was Sie erwarten.",
          "“\(name)” does not come from your MARIE. Download only what you expect.")
    }
    var download: String { t("Laden", "Download") }
    /// Above a dialog of a frame that belongs to no site with a name.
    var unnamedPage: String { t("Eingebettete fremde Seite", "Embedded page of another site") }
    var unsavedTitle: String { t("Ungespeicherte Eingaben", "Unsaved input") }
    var unsavedText: String { t("Die geöffnete Seite hat Eingaben, die noch nicht gespeichert sind.", "The open page has input that is not saved yet.") }

    func title(_ problem: LoadProblem) -> String {
        switch problem {
        case .unreachable: t("Der Server antwortet nicht", "The server does not answer")
        case .certificate: t("Zertifikat nicht vertrauenswürdig", "Certificate not trusted")
        case .crashed, .other: t("Die Seite konnte nicht geladen werden", "The page could not be loaded")
        }
    }

    func text(_ problem: LoadProblem, _ host: String) -> String {
        switch problem {
        case .unreachable: t("\(host) ist nicht erreichbar.", "\(host) cannot be reached.")
        case .certificate:
            t("Dieses iPhone vertraut dem Zertifikat von \(host) nicht. Die Verbindung wird deshalb nicht aufgebaut.",
              "This iPhone does not trust the certificate of \(host), so no connection is made.")
        case .crashed: t("Die Seite wurde unerwartet beendet.", "The page ended unexpectedly.")
        case .other(let message): message
        }
    }
}
