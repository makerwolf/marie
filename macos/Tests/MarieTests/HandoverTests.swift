import Foundation
import MarieCore
import os
import Testing
import WebKit

@testable import Marie

/// A server that takes files as MARIE does, and an outbox beside it.
@MainActor
private final class Desk {
    let taken = OSAllocatedUnfairLock<[TestServer.Request]>(initialState: [])
    let status = OSAllocatedUnfairLock(initialState: 201)
    var settings = AppSettings()
    var cookies: [HTTPCookie] = []
    var notices: [Handover.Notice] = []
    var trashed: [String] = []
    let outbox: Outbox
    private let base: URL
    private(set) var server: TestServer!
    private(set) var handover: Handover!

    init() throws {
        base = FileManager.default.temporaryDirectory.appending(path: "marie-desk-\(UUID().uuidString)", directoryHint: .isDirectory)
        outbox = Outbox(folder: base.appending(path: "Outbox"))
        server = try TestServer { [taken, status] request in
            let status = status.withLock { $0 }
            guard status == 201 else {
                return TestServer.Response(status: status, body: Data(#"{"error":{"reason":"r","code":"unsupported_file_type"}}"#.utf8))
            }
            let known = taken.withLock { all in
                defer { all.append(request) }
                return all.contains { $0.body == request.body }
            }
            return TestServer.Response(body: Data(#"{"receipt":{"id":"id"},"created":\#(!known),"duplicateOf":null}"#.utf8))
        }
        settings.append(Installation(name: "Büro", address: Origin(server.url)!.description))
        handover = Handover(outbox: outbox, environment: Handover.Environment(
            texts: L10n(preferredLanguages: ["de"]), settings: { [unowned self] in settings }, title: { $0.name },
            cookies: { [unowned self] _ in cookies }, notify: { [unowned self] in notices.append($0) },
            trash: { [unowned self] in trashed.append($0.lastPathComponent); return true }, retry: .milliseconds(50)))
    }

    func signIn() {
        cookies = [HTTPCookie(properties: [.name: "marie_session", .value: "s", .domain: "127.0.0.1", .path: "/"])!]
    }

    func share(_ name: String, _ content: String, size: UInt64? = nil) throws {
        let file = base.appending(path: name)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        try Data(content.utf8).write(to: file)
        if let size { try FileHandle(forWritingTo: file).truncate(atOffset: size) }
        try outbox.add(copyOf: file)
    }

    func end() {
        handover.stop()
        server.stop()
        try? FileManager.default.removeItem(at: base)
    }
}

@MainActor
@Suite(.serialized)
struct HandoverTests {
    @Test func sharedFilesArriveAndLeaveTheMac() async throws {
        let desk = try Desk()
        defer { desk.end() }
        desk.signIn()
        try desk.share("a.pdf", "%PDF-a")
        try desk.share("b.pdf", "%PDF-b")
        desk.handover.start()
        #expect(await wait(until: { desk.notices.count == 1 }))
        #expect(desk.notices[0].title == "2 Belege an MARIE übergeben")
        #expect(desk.notices[0].receipt == nil)
        #expect(desk.outbox.items().isEmpty)
        let sent = desk.taken.withLock { $0 }
        #expect(sent.map(\.method) == ["POST", "POST"])
        #expect(sent.map { $0.headers["x-marie-file-name"] } == ["a.pdf", "b.pdf"])
        #expect(sent[0].body == Data("%PDF-a".utf8))
        #expect(sent[0].headers["cookie"] == "marie_session=s")

        // One that arrives while the app runs, with the same bytes.
        try desk.share("noch einmal.pdf", "%PDF-a")
        #expect(await wait(until: { desk.notices.count == 2 }))
        #expect(desk.notices[1].title == "Der Beleg war schon da")
        #expect(desk.notices[1].receipt == "id")
        #expect(desk.handover.entries.count == 3)
    }

    @Test func aFileWaitsForTheSignInAndIsToldOnce() async throws {
        let desk = try Desk()
        defer { desk.end() }
        try desk.share("a.pdf", "%PDF-a")
        desk.handover.start()
        #expect(await wait(until: { desk.notices.count == 1 }))
        #expect(desk.handover.entries.map(\.state) == [.waits(.signedOut)])
        #expect(desk.notices[0].text.contains("Büro"))
        #expect(!desk.notices[0].text.contains("a.pdf"))
        try await Task.sleep(for: .milliseconds(300))
        #expect(desk.notices.count == 1)
        #expect(desk.outbox.items().count == 1)
        #expect(desk.taken.withLock { $0.isEmpty })
        desk.signIn()
        #expect(await wait(until: { desk.notices.count == 2 }))
        #expect(desk.handover.entries.map(\.state) == [.stored(receipt: "id", known: false)])
        #expect(desk.outbox.items().isEmpty)
    }

    @Test func aServerProblemKeepsTheFile() async throws {
        let desk = try Desk()
        defer { desk.end() }
        desk.signIn()
        desk.status.withLock { $0 = 500 }
        try desk.share("a.pdf", "%PDF-a")
        desk.handover.start()
        #expect(await wait(until: { desk.handover.entries.first?.state == .waits(.serverProblem) }))
        #expect(desk.outbox.items().count == 1)
        desk.status.withLock { $0 = 201 }
        #expect(await wait(until: { desk.outbox.items().isEmpty }))
    }

    @Test func aRefusedFileStaysUntilThePersonDecides() async throws {
        let desk = try Desk()
        defer { desk.end() }
        desk.signIn()
        desk.status.withLock { $0 = 422 }
        try desk.share("a.docx", "x")
        desk.handover.start()
        #expect(await wait(until: { desk.notices.count == 1 }))
        #expect(desk.notices[0].needsPanel)
        let entry = try #require(desk.handover.entries.first)
        #expect(entry.state == .refused(.kind))
        try await Task.sleep(for: .milliseconds(200))
        #expect(desk.notices.count == 1)
        #expect(desk.outbox.items().count == 1)
        desk.status.withLock { $0 = 201 }
        desk.handover.retry(entry.id)
        #expect(await wait(until: { desk.outbox.items().isEmpty }))

        try desk.outbox.addUnreadable()
        #expect(await wait(until: { desk.handover.entries.last?.state == .refused(.unreadable) }))
        desk.handover.discard(desk.handover.entries.last!.id)
        #expect(desk.outbox.items().isEmpty)
    }

    @Test func aFileThatIsTooLargeIsNamedAndNotKept() async throws {
        let desk = try Desk()
        defer { desk.end() }
        try desk.share("Handbuch.pdf", "%PDF", size: 200 << 20 + 1)
        desk.handover.start()
        #expect(await wait(until: { desk.notices.count == 1 }))
        let entry = try #require(desk.handover.entries.first)
        #expect(entry.state == .refused(.size) && entry.name == "Handbuch.pdf" && !entry.hasFile)
        #expect(desk.handover.text(of: entry).contains("zu groß"))
        desk.handover.discard(entry.id)
        #expect(desk.outbox.items().isEmpty && desk.trashed.isEmpty)
    }

    @Test func withoutAnInstallationItWaits() async throws {
        let desk = try Desk()
        defer { desk.end() }
        desk.settings = AppSettings()
        // Development is never the standard by itself.
        desk.settings.append(Installation(name: "Test", address: Origin(desk.server.url)!.description, isDevelopment: true))
        desk.signIn()
        try desk.share("a.pdf", "%PDF-a")
        desk.handover.start()
        #expect(await wait(until: { desk.handover.entries.first?.state == .waits(.noInstallation) }))
        #expect(desk.taken.withLock { $0.isEmpty })
    }

    @Test func aScanGoesToItsInstallationAndToNoOther() async throws {
        let desk = try Desk()
        defer { desk.end() }
        desk.signIn()
        let test = Installation(name: "Test", address: Origin(desk.server.url)!.description, isDevelopment: true)
        desk.settings.append(test)
        try desk.outbox.add(Data("%PDF-s".utf8), name: "Scan.pdf", for: test.id)
        desk.handover.start()
        #expect(await wait(until: { desk.notices.count == 1 }))
        #expect(desk.handover.entries.first?.installation == test.id)
        #expect(desk.notices[0].text.contains("Test"))

        desk.settings[test.id] = nil
        try desk.outbox.add(Data("%PDF-t".utf8), name: "Scan 2.pdf", for: test.id)
        #expect(await wait(until: { desk.handover.entries.last?.state == .waits(.installationGone) }))
        #expect(desk.taken.withLock { $0.count } == 1)
        // Nothing else holds a scan: it is not deleted.
        desk.handover.discard(desk.handover.entries.last!.id)
        #expect(desk.trashed == ["Scan 2.pdf"])
        #expect(desk.outbox.items().isEmpty)
    }

    /// The session cookie of a page is there for the app, also before a page of that installation was opened.
    @Test func theSessionComesFromTheCookieStore() async throws {
        let stage = try Stage()
        let office = stage.settings.installations[0]
        let store = WKWebsiteDataStore(forIdentifier: office.storeID)
        await store.httpCookieStore.setCookie(HTTPCookie(properties: [
            .name: "marie_session", .value: "s", .domain: "127.0.0.1", .path: "/", .expires: Date().addingTimeInterval(600)])!)
        #expect(await stage.browser.cookies(of: office).map(\.name) == ["marie_session"])
        #expect(await stage.browser.cookies(of: stage.settings.installations[1]).isEmpty)
        stage.browser.open("/receipts/1", in: office.id)
        stage.browser.open("/receipts/2", in: office.id)
        #expect(await stage.loaded(stage.browser.tabs))
        #expect(stage.browser.tabs.map(\.page.title) == ["/receipts/1", "/receipts/2"])
        #expect(stage.browser.tabs[0].group.count == 2)
        await stage.end()
    }
}
