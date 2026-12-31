import Foundation
import Testing
import UIKit
import WebKit

@testable import MobileCore
@testable import WebFeature

@MainActor @Suite struct Replies {
    @Test func theFirstAnswerCountsAndNoneIsTheOther() async {
        #expect(await Reply<String?>.wait(otherwise: nil) { $0.give("a"); $0.give("b") } == "a")
        // Never shown, as when nothing can be presented.
        #expect(await Reply<Int>.wait(otherwise: 7) { _ in } == 7)
        // Taken off the screen without an answer.
        var held: Reply<Int>?
        Task {
            try? await Task.sleep(for: .milliseconds(20))
            held = nil
        }
        #expect(await Reply<Int>.wait(otherwise: 8) { held = $0 } == 8)
        #expect(held == nil)
    }
}

@MainActor @Suite(.serialized) struct Pages {
    private func exists(_ url: URL?) -> Bool { url.map { FileManager.default.fileExists(atPath: $0.path) } ?? false }

    @Test func aFileOfAnotherSiteComesAfterAYesAndIsGoneOnceItWasShown() async throws {
        let marie = try await Answering(200, "<title>MARIE</title>", "Content-Type: text/html")
        let bank = try await Answering(200, "%PDF", "Content-Type: application/pdf", "Content-Disposition: attachment; filename=\"Auszug.pdf\"")
        defer { [marie, bank].forEach { $0.listener.cancel() } }
        let page = WebPage(home: marie.origin, store: .nonPersistent())
        // WebKit begins a download only once Safe Browsing of iOS has answered, and in a simulator just started that can take
        // longer than a test waits. The app keeps the check.
        page.webView.configuration.preferences.isFraudulentWebsiteWarningEnabled = false
        var asked: [String] = [], yes = false
        page.confirmDownload = { asked.append("\($0) \($1)"); return yes }
        // A page that is not on the screen is put to sleep, sometimes in the middle of a load.
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: 300))
        page.webView.frame = window.bounds
        window.addSubview(page.webView)
        window.isHidden = false
        page.openIfEmpty()
        try await until { page.title == "MARIE" }

        func go() { page.webView.evaluateJavaScript("location.assign('\(bank.origin)/x'); 1") { _, _ in } }
        go()
        try await until { asked.count == 1 && !page.asksForDownload }
        try await Task.sleep(for: .milliseconds(200))
        #expect(page.downloaded == nil && page.downloadProblem == nil && !exists(WebPage.folder))

        yes = true
        go()
        try await until { page.downloaded != nil }
        #expect(asked == Array(repeating: "\(bank.origin) Auszug.pdf", count: 2))
        let file = page.downloaded
        #expect(exists(file))
        page.downloaded = nil
        #expect(!exists(file) && !exists(WebPage.folder))

        page.webView.evaluateJavaScript("const f = document.createElement('iframe'); f.src = '\(bank.origin)/x'; document.body.append(f); 1") { _, _ in }
        try await until { page.downloadProblem != nil }
        #expect(page.downloadProblem == .refused(host: bank.origin.description) && asked.count == 2)
    }

    /// Without a window, or over a dialog on its way out, nothing can be shown: the page goes on with "no".
    @Test func aQuestionThatCannotBeShownIsAnswered() async throws {
        let page = WebPage(home: Origin(URL(string: "https://marie.example")!)!, store: .nonPersistent())
        #expect(await page.ask("MARIE", "Weiter?") == nil)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100)), root = Busy()
        window.rootViewController = root
        window.addSubview(page.webView)
        #expect(await page.ask("MARIE", "Weiter?") == nil)
        #expect(root.presented == 0)
    }

    /// A controller whose dialog is being dismissed.
    private final class Busy: UIViewController {
        final class Leaving: UIViewController { override var isBeingDismissed: Bool { true } }
        private let leaving = Leaving()
        var presented = 0
        override var presentedViewController: UIViewController? { leaving }
        override func present(_ controller: UIViewController, animated: Bool, completion: (() -> Void)? = nil) { presented += 1 }
    }
}
