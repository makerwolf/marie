import Foundation
import Testing

@testable import MarieKit

private func url(_ string: String) -> URL { URL(string: string)! }
private let home = Origin(url("https://marie.example"))!
private let local = Origin(url("http://127.0.0.1:3940"))!

@Suite struct TypedAddresses {
    @Test(arguments: [
        ("marie.example", "https://marie.example"),
        ("  MARIE.Example.  ", "https://marie.example"),
        ("https://marie.example:443/receipts?q=1#x", "https://marie.example"),
        ("marie.example:8443/a@b", "https://marie.example:8443"),
        ("HTTPS://marie.example:8443/", "https://marie.example:8443"),
        ("127.0.0.1:3940", "http://127.0.0.1:3940"),
        ("localhost:3950/", "http://localhost:3950"),
        ("[::1]:3940", "http://[::1]:3940"),
        ("http://[0:0:0:0:0:0:0:1]", "http://[::1]"),
        ("http://10.1.2.3", "http://10.1.2.3"),
        ("http://172.31.0.1", "http://172.31.0.1"),
        ("http://192.168.1.5:80", "http://192.168.1.5"),
        ("http://169.254.1.1", "http://169.254.1.1"),
        ("http://100.64.0.1", "http://100.64.0.1"),
        ("http://100.127.255.254", "http://100.127.255.254"),
        ("http://[fd00::1]", "http://[fd00::1]"),
        ("http://[fe80::1]", "http://[fe80::1]"),
        ("http://nas", "http://nas"),
        ("http://büro.local", "http://xn--bro-hoa.local"),
        ("http://vm.tail-net.ts.net:3950", "http://vm.tail-net.ts.net:3950"),
        ("bücher.example", "https://xn--bcher-kva.example"),
        ("１２７。0.0.1", "http://127.0.0.1"),
        ("192.168.0.10", "https://192.168.0.10"),
    ])
    func accepted(_ typed: String, _ origin: String) throws {
        #expect(try TypedAddress.origin(typed).description == origin)
    }

    @Test(arguments: [
        ("", AddressProblem.empty), ("   ", .empty),
        ("javascript:alert(1)", .unsupportedScheme), ("file:///etc/passwd", .unsupportedScheme),
        ("data:text/html,x", .unsupportedScheme), ("ftp://marie.example", .unsupportedScheme),
        ("mailto:a@marie.example", .unsupportedScheme), ("http:/marie.example", .unsupportedScheme),
        ("user:secret@marie.example", .userInfo), ("https://marie.example@evil.example", .userInfo),
        ("http://marie.example", .insecure), ("http://8.8.8.8", .insecure), ("http://172.32.0.1", .insecure),
        ("http://100.128.0.1", .insecure), ("http://127.0.0.1.example.com", .insecure),
        ("http://[2001:db8::1]", .insecure), ("http://[::ffff:8.8.8.8]", .insecure),
        ("http://[::ffff:127.0.0.1]", .insecure), ("http://xn--bcher-kva.example", .insecure),
        ("http://ts.net.example", .insecure),
        ("2130706433", .invalid), ("http://0177.0.0.1", .invalid), ("http://127.1", .invalid),
        ("0x7f.0.0.1", .invalid), ("10.0.0.256", .invalid), ("http://010.0.0.1", .invalid),
        ("marie example", .invalid), ("https://", .invalid), ("marie..example", .invalid), (".example", .invalid),
        ("marie%2eexample", .invalid), ("https://marie.example:0", .invalid), ("marie.example:65536", .invalid),
        ("marie.example:", .invalid), ("fd00::1", .invalid), ("[marie.example]", .invalid), ("[fe80::1%en0]", .invalid),
        ("https:\\\\marie.example", .invalid),
    ])
    func refused(_ typed: String, _ problem: AddressProblem) {
        #expect(throws: problem) { try TypedAddress.origin(typed) }
    }

    @Test func originsCompareWhateverTheSpelling() {
        #expect(Origin(url("HTTPS://Marie.Example:443/x")) == home)
        #expect(Origin(url("http://[0:0::1]:80")) == Origin(url("http://[::1]")))
        #expect(Origin(url("https://marie.example:444")) != home)
        #expect(Origin(url("file:///x")) == nil)
    }
}

@Suite struct Navigations {
    private func decide(
        _ address: String, from current: String? = "https://marie.example/bank", home installation: Origin = home,
        click: Bool = false, newWindow: Bool = false, mainFrame: Bool = true, download: Bool = false
    ) -> NavigationDecision {
        Navigation.decide(
            NavigationRequest(
                url: url(address), linkClicked: click, newWindow: newWindow, mainFrame: mainFrame, wantsDownload: download),
            home: installation, current: current.map(url))
    }

    @Test func linksOfMarie() {
        #expect(decide("https://marie.example/receipts", click: true) == .allow)
        #expect(decide("https://marie.example/receipts/1", click: true, newWindow: true) == .newTab)
    }

    @Test func otherSitesGoToTheBrowser() {
        #expect(decide("https://other.example", click: true) == .external)
        #expect(decide("https://other.example", newWindow: true) == .external)
        #expect(decide("http://marie.example", click: true) == .external)
        #expect(decide("https://marie.example.evil.example", click: true) == .external)
        #expect(decide("https://other.example", from: nil, click: true) == .external)
        #expect(decide("mailto:a@marie.example", click: true) == .external)
        #expect(decide("tel:123", click: true) == .external)
        #expect(decide("mailto:a@marie.example") == .refuse)
    }

    @Test func toTheBankAndBackInTheSameTab() {
        #expect(decide("https://bank.example/sign-in") == .allow)
        #expect(decide("https://login.bank.example/code", from: "https://bank.example/sign-in", click: true) == .allow)
        #expect(decide("https://marie.example/bank/connection/return?account=1", from: "https://bank.example/ok") == .allow)
        #expect(decide("https://help.bank.example", from: "https://bank.example", newWindow: true) == .external)
        #expect(decide("http://bank.example", from: "https://bank.example", click: true) == .refuse)
        #expect(decide("http://127.0.0.1:4000/sca") == .refuse)
        #expect(decide("http://127.0.0.1:4000/sca", from: "http://127.0.0.1:3940/bank", home: local) == .allow)
    }

    @Test(arguments: ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "about:config", "x-app://open"])
    func refusedAsMainPage(_ address: String) {
        #expect(decide(address, click: true) == .refuse)
        #expect(decide(address, newWindow: true) == .refuse)
    }

    @Test func framesBlobsAndDownloads() {
        #expect(decide("about:blank") == .allow)
        #expect(decide("data:text/html,x", mainFrame: false) == .allow)
        #expect(decide("javascript:alert(1)", mainFrame: false) == .refuse)
        #expect(decide("https://other.example/x", mainFrame: false) == .allow)
        #expect(decide("http://other.example/x", mainFrame: false) == .refuse)
        #expect(decide("http://192.168.1.5/x", mainFrame: false) == .allow)
        #expect(decide("blob:https://marie.example/1", newWindow: true) == .newTab)
        #expect(decide("blob:https://marie.example/1") == .allow)
        #expect(decide("blob:https://other.example/1") == .refuse)
        #expect(decide("blob:https://bank.example/1", from: "https://bank.example") == .allow)
        #expect(decide("blob:null/1") == .refuse)
        #expect(decide("blob:https://marie.example/1", click: true, download: true) == .download)
        #expect(decide("https://marie.example/api/x", download: true) == .download)
        #expect(decide("file:///etc/passwd", download: true) == .refuse)
        // The question comes later, once the name and the last address are known.
        #expect(decide("https://bank.example/x", from: "https://bank.example", click: true, download: true) == .download)
        #expect(decide("http://bank.example/x", from: "https://bank.example", click: true, download: true) == .refuse)
    }

    @Test func aForeignHostIsNamed() {
        func named(_ page: String) -> String? { Navigation.foreignHost(of: url(page), home: home) }
        #expect(named("https://marie.example/bank") == nil)
        #expect(named("blob:https://marie.example/1") == nil)
        #expect(named("about:blank") == nil)
        #expect(named("https://bank.example/x") == "bank.example")
        #expect(named("http://marie.example") == "http://marie.example")
        #expect(named("https://mаrie.example") == "xn--mrie-53d.example")
    }
}

@Suite struct Downloads {
    private let bank = Origin(url("https://bank.example"))!

    private func decide(
        _ address: String, by origin: Origin?, fromMain: Bool = true, intoMain: Bool = true,
        shown: String? = "https://marie.example/bank", home installation: Origin = home
    ) -> DownloadDecision {
        Navigation.download(
            url(address), start: DownloadStart(origin: origin, fromMainFrame: fromMain, intoMainFrame: intoMain, shown: shown.map(url)),
            home: installation)
    }

    @Test func theInstallationsOwnComeWithoutAQuestion() {
        for address in ["https://marie.example/api/x", "blob:https://marie.example/1", "data:text/csv,a"] {
            #expect(decide(address, by: home) == .allow)
            #expect(decide(address, by: home, fromMain: false, intoMain: false) == .allow)
        }
        // Opened by the app: a new tab, whose first answer is the file.
        #expect(decide("https://marie.example/api/x", by: nil, shown: nil) == .allow)
        #expect(decide("https://marie.example/api/x", by: nil, shown: "https://marie.example/api/x") == .allow)
        #expect(decide("http://127.0.0.1:3940/api/x", by: local, shown: "http://127.0.0.1:3940/", home: local) == .allow)
    }

    @Test func anotherSiteAsksAndIsNamed() {
        let page = "https://bank.example/accounts"
        #expect(decide("https://bank.example/a.pdf", by: bank, shown: page) == .ask(host: "bank.example"))
        #expect(decide("blob:https://bank.example/1", by: bank, shown: page) == .ask(host: "bank.example"))
        #expect(decide("data:text/csv,a", by: bank, shown: page) == .ask(host: "bank.example"))
        // Where the file comes from counts, not the page that points there.
        #expect(decide("https://files.example/a.pdf", by: bank, shown: page) == .ask(host: "files.example"))
        #expect(decide("https://files.example/a.pdf", by: home) == .ask(host: "files.example"))
        #expect(decide("https://marie.example/api/handover-package", by: bank, shown: page) == .ask(host: "bank.example"))
        // A page whose server took its origin away.
        #expect(decide("https://bank.example/a.pdf", by: nil, shown: page) == .ask(host: "bank.example"))
        #expect(decide("data:text/csv,a", by: nil, shown: page) == .ask(host: "bank.example"))
        // Another port of the same host is another site.
        #expect(
            decide("http://127.0.0.1:4000/a", by: Origin(url("http://127.0.0.1:4000")), shown: "http://127.0.0.1:4000/", home: local)
                == .ask(host: "http://127.0.0.1:4000"))
    }

    @Test func framesInsideAPageGetNoneFromElsewhere() {
        for shown in ["https://marie.example/bank", "https://bank.example/"] {
            #expect(decide("https://bank.example/a", by: bank, fromMain: false, intoMain: false, shown: shown) == .refuse)
            // A frame that sends the page around it to a file, and a page that puts one into a frame.
            #expect(decide("https://bank.example/a", by: bank, fromMain: false, shown: shown) == .refuse)
            #expect(decide("https://bank.example/a", by: bank, intoMain: false, shown: shown) == .refuse)
            #expect(decide("https://marie.example/api/x", by: bank, fromMain: false, intoMain: false, shown: shown) == .refuse)
            // A sandboxed frame has no origin.
            #expect(decide("data:text/csv,a", by: nil, fromMain: false, intoMain: false, shown: shown) == .refuse)
        }
        #expect(decide("https://bank.example/a", by: home, intoMain: false) == .refuse)
    }

    @Test(arguments: ["http://bank.example/a", "http://marie.example/a", "http://8.8.8.8/a", "file:///etc/passwd", "ftp://bank.example/a", "about:blank", "blob:null/1"])
    func neverLoaded(_ address: String) {
        #expect(decide(address, by: home) == .refuse)
        #expect(decide(address, by: nil, shown: nil) == .refuse)
        if !address.hasPrefix("blob") { #expect(decide(address, by: bank, shown: "https://bank.example") == .refuse) }
    }

    @Test func plainHttpInAPrivateNetworkIsAsked() {
        #expect(decide("http://nas/a.pdf", by: home) == .ask(host: "nas"))
    }

    @Test func whoStartedItIsFoundByTheLastAddress() {
        var starts = NavigationStarts()
        let shown = url("https://marie.example/")
        let frame = DownloadStart(origin: bank, fromMainFrame: false, intoMainFrame: false, shown: shown)
        starts.note(DownloadStart(origin: home, shown: shown), for: url("https://bank.example/a#x"))
        starts.note(frame, for: url("https://bank.example/a"))
        #expect(starts.take(url("https://bank.example/a"), intoMainFrame: true, shown: nil).origin == home)
        #expect(starts.take(url("https://bank.example/a"), intoMainFrame: false, shown: nil) == frame)
        // Each once; then the page shown stands for the main frame, and nobody for one inside.
        #expect(starts.take(url("https://bank.example/a"), intoMainFrame: true, shown: shown) == DownloadStart(shown: shown))
        #expect(
            starts.take(url("https://bank.example/a"), intoMainFrame: false, shown: shown)
                == DownloadStart(fromMainFrame: false, intoMainFrame: false, shown: shown))
        for number in 0..<60 { starts.note(frame, for: url("https://bank.example/\(number)")) }
        #expect(starts.take(url("https://bank.example/0"), intoMainFrame: false, shown: nil).origin == nil)
        #expect(starts.take(url("https://bank.example/59"), intoMainFrame: false, shown: nil) == frame)
    }
}

@Suite struct Speakers {
    private func speaker(_ origin: String?, _ address: String?, main: Bool = false, page: String = "https://marie.example/") -> Speaker {
        Navigation.speaker(
            origin: origin.flatMap { Origin(url($0)) }, address: address.map(url), mainFrame: main, page: url(page), home: home)
    }

    @Test func aFrameSpeaksForItselfNotForThePageAroundIt() {
        #expect(speaker("https://marie.example", "https://marie.example/x", main: true) == .home)
        #expect(speaker("https://ads.example", "https://ads.example/x") == .site("ads.example"))
        #expect(speaker("https://ads.example", "https://ads.example/x", page: "https://bank.example/") == .site("ads.example"))
        #expect(speaker("https://marie.example", nil, page: "https://bank.example/") == .home)
        #expect(speaker("https://bank.example", nil, main: true, page: "https://bank.example/") == .site("bank.example"))
    }

    @Test func aFrameWithoutAnOriginNeverPassesForMarie() {
        #expect(speaker(nil, "https://ads.example/x") == .site("ads.example"))
        #expect(speaker(nil, "data:text/html,x") == .unnamed)
        #expect(speaker(nil, "https://marie.example/x") == .unnamed)
        #expect(speaker(nil, nil, main: true, page: "https://bank.example/") == .site("bank.example"))
    }

    @Test func originsInTheWordsOfWebKit() {
        #expect(Origin(protocol: "https", host: "marie.example", port: 0) == home)
        #expect(Origin(protocol: "http", host: "[::1]", port: 3940) == Origin(url("http://[::1]:3940")))
        #expect(Origin(protocol: "", host: "", port: 0) == nil)
        #expect(Origin(protocol: "data", host: "", port: 0) == nil)
    }
}

@Suite struct PageAddresses {
    @Test func theLogHasNeitherQueryNorFragmentNorUser() {
        #expect(PageAddress.logged(url("https://u:p@marie.example/bank?account=1#token=x")) == "https://marie.example/bank")
        #expect(PageAddress.logged(url("https://marie.example/invitation/abc")) == "https://marie.example/invitation/…")
        #expect(
            PageAddress.logged(url("http://127.0.0.1:3940/receipts/0198c1f2-aaaa-7bbb-8ccc-0123456789ab"))
                == "http://127.0.0.1:3940/receipts/…")
        #expect(PageAddress.logged(url("data:text/html,secret")) == "data:…")
        #expect(PageAddress.logged(nil) == "-")
    }

    @Test func pagesOfMarieAreOpenedAgainWithoutTheFragment() {
        #expect(
            PageAddress.restorable(url("https://marie.example/receipts?state=ready#top"), home: home)
                == url("https://marie.example/receipts?state=ready"))
        #expect(PageAddress.restorable(url("https://marie.example/bank/connection"), home: home) != nil)
        #expect(PageAddress.restorable(url("https://marie.example/setup-guide"), home: home) != nil)
    }

    @Test(arguments: [
        "https://marie.example/sign-in?redirect=%2F", "https://marie.example/setup#token=x",
        "https://marie.example/SETUP/", "https://marie.example/invitation/abc",
        "https://marie.example/bank/connection/return?account=1", "https://marie.example/oauth/interaction/1",
        "https://marie.example/sign%2Din", "https://marie.example/api/handover-package", "https://other.example/receipts",
        "https://u@marie.example/receipts", "blob:https://marie.example/1",
    ])
    func othersAreNot(_ address: String) {
        #expect(PageAddress.restorable(url(address), home: home) == nil)
    }
}

@Suite struct DownloadNames {
    @Test(arguments: [
        ("Rechnung.pdf", "Rechnung.pdf"), ("../../etc/passwd", "passwd"), ("a\\b.csv", "b.csv"), ("..", "download"),
        (".zshrc", "zshrc"), ("", "download"), ("/", "download"), (" a:b.pdf ", "a-b.pdf"),
        ("x\u{202E}fdp.app", "xfdp.app"), ("a\nb.pdf", "ab.pdf"),
    ])
    func safe(_ suggested: String, _ name: String) {
        #expect(DownloadName.safe(suggested) == name)
    }

    @Test func longNamesKeepTheirEnding() {
        let name = DownloadName.safe(String(repeating: "ä", count: 300) + ".pdf")
        #expect(name.utf8.count <= 200)
        #expect(name.hasSuffix("ä.pdf"))
        #expect(DownloadName.safe("a." + String(repeating: "x", count: 400)).utf8.count <= 200)
    }

    @Test func aNumberUntilTheNameIsFree() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "marie-test-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        #expect(DownloadName.free("a.pdf", in: folder).lastPathComponent == "a.pdf")
        try Data().write(to: folder.appending(path: "a.pdf"))
        try FileManager.default.createSymbolicLink(
            atPath: folder.appending(path: "a 2.pdf").path, withDestinationPath: "/nowhere")
        #expect(DownloadName.free("a.pdf", in: folder).lastPathComponent == "a 3.pdf")
        #expect(DownloadName.free("../a.pdf", in: folder).deletingLastPathComponent().path == folder.path)
    }
}
