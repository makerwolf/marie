import Foundation
import Testing

@testable import MarieCore

private func url(_ text: String) -> URL { URL(string: text)! }

@Suite struct TabsOfLastTime {
    private func settings() -> (AppSettings, UUID, UUID) {
        var settings = AppSettings()
        settings.append(Installation(address: "https://marie.example"))
        settings.append(Installation(address: "https://other.example"))
        return (settings, settings.installations[0].id, settings.installations[1].id)
    }

    @Test func keepTheirOrderAndSelectionWithoutPassingPages() {
        let (settings, a, b) = settings()
        let saved = SavedTabs(windows: [
            .init(installation: a, frame: "f", tabs: [
                url("https://marie.example/receipts"), url("https://marie.example/sign-in"),
                url("https://elsewhere.example/x"), url("https://marie.example/invoices#x"),
            ], selected: 3),
            .init(installation: b, frame: "", tabs: [url("https://marie.example/")], selected: 0),
            .init(installation: UUID(), frame: "", tabs: [url("https://marie.example/")], selected: 0),
        ])
        let result = saved.restorable(in: settings)
        #expect(result.windows.count == 1)
        #expect(result.windows[0].tabs.map(\.absoluteString)
            == ["https://marie.example/receipts", "https://marie.example/invoices"])
        #expect(result.windows[0].selected == 1)
    }

    @Test func theSelectionOfADroppedTabMovesToTheOneBefore() {
        let (settings, a, _) = settings()
        let saved = SavedTabs(windows: [.init(installation: a, frame: "", tabs: [
            url("https://marie.example/a"), url("https://marie.example/sign-in"), url("https://marie.example/b"),
        ], selected: 1)])
        #expect(saved.restorable(in: settings).windows[0].selected == 0)
    }

    @Test func atMostTwentyInAll() {
        let (settings, a, b) = settings()
        let many = { (host: String) in (0..<15).map { url("https://\(host)/\($0)") } }
        let saved = SavedTabs(windows: [
            .init(installation: a, frame: "", tabs: many("marie.example"), selected: 14),
            .init(installation: b, frame: "", tabs: many("other.example"), selected: 14),
        ])
        let result = saved.restorable(in: settings)
        #expect(result.windows.map(\.tabs.count) == [15, 5])
        #expect(result.windows[1].selected == 4)
    }

    @Test func surviveTheSettings() {
        let name = "marie-test-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: name)!
        defer { UserDefaults.standard.removePersistentDomain(forName: name) }
        #expect(SavedTabs.load(from: defaults) == SavedTabs())
        let saved = SavedTabs(windows: [.init(installation: UUID(), frame: "f", tabs: [url("https://a.example/")], selected: 0)])
        saved.save(to: defaults)
        #expect(SavedTabs.load(from: defaults) == saved)
    }
}

@Suite struct LoadErrors {
    @Test(arguments: [
        (NSURLErrorDomain, NSURLErrorCancelled, nil),
        ("WebKitErrorDomain", 102, nil),
        (NSURLErrorDomain, NSURLErrorServerCertificateUntrusted, LoadProblem.certificate),
        (NSURLErrorDomain, NSURLErrorServerCertificateHasBadDate, LoadProblem.certificate),
        (NSURLErrorDomain, NSURLErrorCannotConnectToHost, LoadProblem.unreachable),
        (NSURLErrorDomain, NSURLErrorTimedOut, LoadProblem.unreachable),
    ] as [(String, Int, LoadProblem?)])
    func areSorted(_ domain: String, _ code: Int, _ problem: LoadProblem?) {
        #expect(LoadProblem.of(NSError(domain: domain, code: code)) == problem)
    }

    @Test func aPageThatKeepsEndingIsNotLoadedForEver() {
        var guarded = CrashGuard()
        let start = Date()
        let answers = [0, 5, 50, 200].map { guarded.mayReload(now: start + $0) }
        #expect(answers == [true, false, false, true])
    }

    @Test func onlyMarieCountsAsMarie() {
        let ok = Data(#"{"status":"ok"}"#.utf8)
        #expect(ServerProbe.judge(status: 200, body: ok) == .marie)
        #expect(ServerProbe.judge(status: 200, body: Data("<html>".utf8)) == .notMarie)
        #expect(ServerProbe.judge(status: 302, body: Data()) == .notMarie)
        #expect(ServerProbe.judge(status: 404, body: ok) == .notMarie)
        #expect(ServerProbe.judge(status: 502, body: Data()) == .noAnswer)
    }
}

@MainActor
@Suite struct AskingBeforeClosing {
    @Test func oneQuestionPerPageWithInputAndCancelStopsAll() async {
        var asked: [Int] = []
        let all = await Closing.mayClose([1, 2, 3, 4], holdsInput: { $0 % 2 == 0 }) { asked.append($0); return true }
        #expect(all)
        #expect(asked == [2, 4])
        asked = []
        let none = await Closing.mayClose([1, 2, 3, 4], holdsInput: { $0 % 2 == 0 }) { asked.append($0); return false }
        #expect(!none)
        #expect(asked == [2])
    }

    @Test func noAnswerInTimeCountsAsTheGivenOne() async {
        #expect(await Closing.answer(within: .milliseconds(20), otherwise: false) { _ in } == false)
        #expect(await Closing.answer(within: .seconds(5), otherwise: false) { $0(true) } == true)
    }
}
