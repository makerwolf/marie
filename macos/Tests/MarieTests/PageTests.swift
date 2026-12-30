import AppKit
import MarieCore
import Testing
import WebKit

@testable import Marie

/// The web view against invented pages on this Mac. Nothing goes to the network and no browser is opened.
@MainActor
@Suite(.serialized) struct Pages {
    @Test func twoInstallationsOnOneHostDoNotShareASignIn() async throws {
        let handler: @Sendable (TestServer.Request) -> TestServer.Response = { request in
            var response = TestServer.Response.html("cookie: \(request.headers["cookie"] ?? "none")")
            if request.path == "/login" { response.headers["Set-Cookie"] = "probe=one; Path=/; HttpOnly" }
            return response
        }
        let first = try TestServer(handler), second = try TestServer(handler)
        defer { first.stop(); second.stop() }
        let ids = [UUID(), UUID()]
        do {
            let a = WKWebsiteDataStore(forIdentifier: ids[0]), b = WKWebsiteDataStore(forIdentifier: ids[1])
            _ = await Loaded(first.url.appending(path: "login"), store: a)
            let other = await Loaded(second.url, store: b)
            #expect(try await script(other.page, "return document.body.textContent") == "cookie: none")
            let same = await Loaded(first.url.appending(path: "again"), store: a)
            #expect(try await script(same.page, "return document.body.textContent") == "cookie: probe=one")
        }
        for id in ids { await removeStore(id) }
    }

    @Test func ownLinksOpenTabsOthersTheBrowser() async throws {
        let server = try TestServer { _ in
            .html(#"<a id="blank" href="/next" target="_blank" rel="noopener">a</a><a id="far" href="https://help.invalid/p">b</a>"#)
        }
        defer { server.stop() }
        let loaded = await Loaded(server.url)
        _ = try await script(loaded.page, "blank.click()")
        #expect(await wait(until: { loaded.tabs.map(\.path) == ["/next"] }))
        _ = try await script(loaded.page, "window.open('/opened')")
        #expect(await wait(until: { loaded.tabs.map(\.path) == ["/next", "/opened"] }))
        _ = try await script(loaded.page, "far.click()")
        #expect(await wait(until: { loaded.external.map(\.host) == ["help.invalid"] }))
        #expect(loaded.page.webView.url?.path == "/")
        let handlers = try await script(loaded.page, "return window.webkit?.messageHandlers === undefined")
        #expect(handlers == "true")
        #expect(try await script(loaded.page, "return navigator.userAgent.includes('MARIE/')") == "true")
    }

    @Test func toTheBankAndBack() async throws {
        let marie = try TestServer { _ in .html("<title>Bank verbinden</title>marie") }
        let back = marie.url
        let bank = try TestServer { _ in .html("<title>Invented Bank</title><a id='r' href='\(back)return'>back</a>") }
        defer { marie.stop(); bank.stop() }
        let loaded = await Loaded(marie.url)
        let page = loaded.page
        _ = try await script(page, "location.assign('\(bank.url)')")
        #expect(await wait(until: { page.title == "Invented Bank" }))
        #expect(page.foreignHost == "http://127.0.0.1:\(bank.port)")
        _ = try await script(page, "r.click()")
        #expect(await wait(until: { page.title == "Bank verbinden" && page.foreignHost == nil }))
        _ = try await script(page, "location.assign('\(bank.url)')")
        #expect(await wait(until: { page.title == "Invented Bank" }))
        page.returnToMarie()
        #expect(await wait(until: { page.webView.url?.path == "/return" && page.foreignHost == nil }))
        #expect(loaded.external.isEmpty)
    }

    @Test func downloadsArriveWithBytesAndName() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "marie-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let pdf = Data("%PDF-1.4\n".utf8) + Data((0..<70_000).map { UInt8($0 % 251) })
        let server = try TestServer { request in
            if request.path == "/file" {
                return TestServer.Response(
                    headers: ["Content-Type": "application/pdf", "Content-Disposition": "attachment; filename=\"Beispiel.pdf\""],
                    body: pdf)
            }
            return .html(#"<a id="same" href="/file">a</a>"#)
        }
        defer { server.stop() }
        let loaded = await Loaded(server.url, downloads: folder)
        let page = loaded.page
        page.confirmDownload = { _, _ in
            Issue.record("asked about a file of the installation")
            return false
        }

        func arrives(_ body: String, as name: String, _ content: Data) async throws {
            page.notice = nil
            _ = try await script(page, body)
            #expect(await wait(until: { page.notice?.file != nil }), "\(name)")
            #expect(page.notice?.file?.lastPathComponent == name)
            #expect(page.notice?.file.flatMap { try? Data(contentsOf: $0) } == content)
            let file = try #require(page.notice?.file)
            #expect(try file.resourceValues(forKeys: [.quarantinePropertiesKey]).quarantineProperties != nil)
        }
        try await arrives("same.click()", as: "Beispiel.pdf", pdf)
        try await arrives("same.click()", as: "Beispiel 2.pdf", pdf)
        // As `downloadBlob` of the web app.
        let blob = """
            const link = document.createElement('a');
            const url = URL.createObjectURL(new Blob([Uint8Array.from([37, 80, 68, 70, 0, 255])], { type: 'application/pdf' }));
            link.href = url; link.download = 'Rechnung.pdf';
            document.body.append(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            """
        try await arrives(blob, as: "Rechnung.pdf", Data([37, 80, 68, 70, 0, 255]))
        #expect(page.webView.url?.path == "/")

        // The bytes of a PDF the page holds in a blob can be read by the page itself.
        let read = try await page.webView.callAsyncJavaScript(
            "const url = URL.createObjectURL(new Blob(['%PDF-1.4'], {type: 'application/pdf'}));"
                + "return await (await fetch(url)).text()", contentWorld: .page)
        #expect(read as? String == "%PDF-1.4")
    }

    @Test func aFileOfAnotherSiteComesOnlyAfterAYesAndNeverFromAFrame() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "marie-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let marie = try TestServer { _ in .html("<title>MARIE</title>") }
        let bank = try TestServer { request in
            switch request.path {
            case "/file":
                TestServer.Response(
                    headers: ["Content-Type": "application/pdf", "Content-Disposition": "attachment; filename=\"Auszug.pdf\""],
                    body: Data("%PDF".utf8))
            case "/moved": TestServer.Response(status: 302, headers: ["Location": "/file"])
            // An address for documentation, where nobody is.
            case "/open": TestServer.Response(status: 302, headers: ["Location": "http://192.0.2.1/x"])
            default: .html("<title>Bank</title><a id='file' href='/file'>a</a><a id='direct' href='/moved' download>b</a><a id='open' href='/open' download>c</a>")
            }
        }
        defer { marie.stop(); bank.stop() }
        let loaded = await Loaded(marie.url, downloads: folder)
        let page = loaded.page, host = "http://127.0.0.1:\(bank.port)"
        var asked: [String] = [], yes = false
        page.confirmDownload = { asked.append("\($0) \($1)"); return yes }
        func files() -> [String] { (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] }
        func frame(_ address: String) async throws {
            page.notice = nil
            _ = try await script(page, "const f = document.createElement('iframe'); f.src = '\(address)'; document.body.append(f)")
            #expect(await wait(until: { page.notice != nil }), "\(address)")
            #expect(page.notice == .init(text: "Download gesperrt: \(host)"))
        }
        // MARIE's page shows a file of another site in a frame, then goes to one.
        try await frame("\(host)/file")
        try await frame("\(host)/moved")
        page.notice = nil
        _ = try await script(page, "location.assign('\(host)/moved')")
        #expect(await wait(until: { asked.count == 1 }))

        _ = try await script(page, "location.assign('\(host)/')")
        #expect(await wait(until: { page.title == "Bank" }))
        for (number, way) in ["file.click()", "direct.click()"].enumerated() {
            _ = try await script(page, way)
            #expect(await wait(until: { asked.count == number + 2 }), "\(way)")
        }
        try await Task.sleep(for: .milliseconds(200))
        #expect(files().isEmpty && page.notice == nil)
        try await frame("/file")
        // Over plain http to the internet, by either way: WebKit ends the download itself, the rules the navigation.
        for way in ["document.getElementById('open').click()", "location.assign('/open')"] {
            _ = try await script(page, way)
            try await Task.sleep(for: .milliseconds(300))
            #expect(page.title == "Bank" && !page.webView.isLoading && page.downloadStarts.isEmpty)
        }
        #expect(asked.count == 3 && files().isEmpty)

        yes = true
        for (number, way) in ["file.click()", "direct.click()"].enumerated() {
            page.notice = nil
            _ = try await script(page, way)
            #expect(await wait(until: { page.notice?.file != nil }), "\(way)")
            #expect(files().count == number + 1)
        }
        #expect(Set(asked) == ["\(host) Auszug.pdf"])
        #expect(page.downloadStarts.isEmpty && page.destinations.isEmpty)
        page.discard()
    }

    @Test func aDialogNamesTheFrameThatOpenedItAndEndsWithThePage() async throws {
        let other = try TestServer { _ in .html("<title>Frame</title><script>setTimeout(() => alert('Passwort?'), 0)</script>") }
        let marie = try TestServer { _ in .html("<title>MARIE</title>") }
        defer { marie.stop(); other.stop() }
        let loaded = await Loaded(marie.url)
        let page = loaded.page
        keepRunLoopGoing
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.alphaValue = 0
        window.contentView = page.webView
        window.orderFront(nil)
        defer { window.close() }
        func texts(_ view: NSView?) -> [String] {
            guard let view else { return [] }
            return ((view as? NSTextField).map { [$0.stringValue] } ?? []) + view.subviews.flatMap(texts)
        }
        page.webView.evaluateJavaScript("setTimeout(() => { window.said = confirm('Weiter?') }, 0)") { _, _ in }
        #expect(await wait(until: { window.attachedSheet != nil }))
        let own = texts(window.attachedSheet?.contentView)
        #expect(own.contains("MARIE"))
        window.attachedSheet.map { window.endSheet($0, returnCode: .alertFirstButtonReturn) }
        #expect(await wait(until: { window.attachedSheet == nil }))
        #expect(try await script(page, "return window.said") == "true")

        _ = try await script(page, "const f = document.createElement('iframe'); f.src = '\(other.url)'; document.body.append(f)")
        #expect(await wait(until: { window.attachedSheet != nil }))
        let shown = texts(window.attachedSheet?.contentView)
        #expect(shown.contains("http://127.0.0.1:\(other.port)") && shown.contains("Passwort?") && !shown.contains("MARIE"))
        // The tab is closed with the question open.
        page.discard()
        #expect(await wait(until: { window.sheets.isEmpty }))
    }

    @Test func unsavedInputIsNoticedAndASilentPageDoesNotBlock() async throws {
        let server = try TestServer { _ in
            .html("""
            <script>
            var dirty = false;
            window.addEventListener('beforeunload', (event) => { if (dirty) event.preventDefault(); });
            </script>
            """)
        }
        defer { server.stop() }
        let loaded = await Loaded(server.url)
        #expect(await loaded.page.holdsInput() == false)
        _ = try await script(loaded.page, "dirty = true")
        #expect(await loaded.page.holdsInput())
        _ = try await script(loaded.page, "setTimeout(() => { const end = Date.now() + 4000; while (Date.now() < end) {} }, 0)")
        try await Task.sleep(for: .milliseconds(100))
        let start = Date()
        #expect(await loaded.page.holdsInput() == false)
        #expect(Date().timeIntervalSince(start) < 3.5)
    }

    @Test func aServerThatIsGoneIsNamedAndLoadedWhenItIsBack() async throws {
        let handler: @Sendable (TestServer.Request) -> TestServer.Response = { request in
            request.path == "/api/health"
                ? TestServer.Response(headers: ["Content-Type": "application/json"], body: Data(#"{"status":"ok"}"#.utf8))
                : .html("<title>Belege</title>")
        }
        let server = try TestServer(handler)
        let port = server.port, url = server.url.appending(path: "receipts")
        server.stop()
        let page = BrowserPage(
            home: Origin(url)!, store: .nonPersistent(), downloadFolder: FileManager.default.temporaryDirectory,
            texts: L10n(preferredLanguages: ["de"]))
        page.load(url)
        #expect(await wait(until: { page.problem == .unreachable }))
        #expect(page.address == url)
        #expect(await HealthCheck.probe(page.home) == .noAnswer)
        let back = try TestServer(port: port, handler)
        defer { back.stop() }
        #expect(await wait(until: { page.title == "Belege" && page.problem == nil }))
        #expect(await HealthCheck.probe(page.home) == .marie)
    }

    @Test func aProxyWithoutItsServerCountsAsNoAnswer() async throws {
        let server = try TestServer { _ in TestServer.Response(status: 502, body: Data()) }
        defer { server.stop() }
        let page = BrowserPage(
            home: Origin(server.url)!, store: .nonPersistent(), downloadFolder: FileManager.default.temporaryDirectory,
            texts: L10n(preferredLanguages: ["de"]))
        page.load(server.url)
        #expect(await wait(until: { page.problem == .unreachable }))
        page.discard()
    }
}
