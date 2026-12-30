import Foundation
import Testing

@testable import MobileCore
@testable import ScanFeature

@MainActor @Suite struct Sending {
    private func outbox() -> Outbox { Outbox(folder: .temporaryDirectory.appending(path: "marie-outbox-\(UUID().uuidString)")) }

    @Test func aReceiptLeavesTheOutboxOnlyOnceTheServerHasIt() async throws {
        let answering = try await Answering(201, #"{"receipt":{"id":"r1"},"created":true}"#)
        defer { answering.listener.cancel() }
        let outbox = outbox(), server = Server(answering.origin)
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        var cookies: [HTTPCookie] = []
        let sender = Sender(outbox: outbox, server: { server }, cookies: { cookies })
        try sender.add(Data("%PDF-invented".utf8), name: "Scan 1.pdf")
        try await until { sender.entries.first?.state == .waits(.signedOut) }
        #expect(outbox.items().count == 1 && answering.requests.isEmpty)
        // The person signs in.
        cookies = session()
        sender.send()
        try await until { sender.entries.first?.state == .stored(receipt: "r1", known: false) }
        #expect(outbox.items().isEmpty)
        let sent = String(decoding: try #require(answering.requests.first), as: UTF8.self)
        #expect(sent.hasPrefix("POST /api/files/receipts HTTP/1.1") && sent.hasSuffix("%PDF-invented"))
    }

    @Test func aRefusedOneStaysUntilThePersonDecides() async throws {
        let answering = try await Answering(413, "{}")
        defer { answering.listener.cancel() }
        let outbox = outbox(), server = Server(answering.origin)
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let sender = Sender(outbox: outbox, server: { server }, cookies: { session() })
        try sender.add(Data("%PDF".utf8), name: "a.pdf")
        try await until { sender.entries.first?.state == .refused(.size) }
        #expect(outbox.items().count == 1)
        sender.discard(sender.entries[0].id)
        #expect(outbox.items().isEmpty && sender.entries.isEmpty)
    }

    @Test func aScanGoesToAnotherServerOnlyIfThePersonSaysSo() async throws {
        let answering = try await Answering(201, #"{"receipt":{"id":"r2"},"created":true}"#)
        defer { answering.listener.cancel() }
        let outbox = outbox(), server = Server(answering.origin)
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        try outbox.add(Data("%PDF".utf8), name: "a.pdf", for: UUID())
        let sender = Sender(outbox: outbox, server: { server }, cookies: { session() })
        sender.send()
        try await until { sender.entries.first?.state == .waits(.installationGone) }
        #expect(answering.requests.isEmpty)
        sender.sendHere(sender.entries[0].id)
        try await until { sender.entries.first?.state == .stored(receipt: "r2", known: false) }
    }
}

@MainActor @Suite struct Connecting {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "marie-test-\(UUID().uuidString)")! }

    @Test func onlyAMarieIsTakenAndAnotherAddressIsAnotherServer() async throws {
        let marie = try await Answering(200, #"{"status":"ok"}"#), other = try await Answering(200, "<html>")
        defer { [marie, other].forEach { $0.listener.cancel() } }
        let defaults = defaults(), connection = Connection(defaults: defaults)
        await #expect(throws: Connection.Problem.address(.insecure)) { try await connection.connect("http://marie.example") }
        await #expect(throws: Connection.Problem.notMarie) { try await connection.connect(other.origin.description) }
        #expect(connection.server == nil)
        try await connection.connect(marie.origin.description + "/receipts")
        let first = try #require(connection.server)
        #expect(first.home == marie.origin)
        // The same one again keeps the sign-in.
        try await connection.connect(marie.origin.description)
        #expect(connection.server == first)
        #expect(Connection(defaults: defaults).server == first)
        try await connection.connect("http://127.0.0.1:1", anyway: true)
        #expect(connection.server?.id != first.id)
    }

    @Test func onlyTheSessionOfTheServerCounts() async throws {
        let marie = try await Answering(200, #"{"status":"ok"}"#)
        defer { marie.listener.cancel() }
        let connection = Connection(defaults: defaults())
        try await connection.connect(marie.origin.description)
        var changes = 0
        connection.onSessionChange = { changes += 1 }
        let store = try #require(connection.dataStore).httpCookieStore
        func cookie(_ name: String, _ domain: String) -> HTTPCookie {
            HTTPCookie(properties: [.name: name, .value: "invented", .domain: domain, .path: "/", .expires: Date().addingTimeInterval(600)])!
        }
        await store.setCookie(cookie("marie_session", "bank.example"))
        await store.setCookie(cookie("other_marie_session", "127.0.0.1"))
        try await Task.sleep(for: .milliseconds(500))
        #expect(changes == 0)
        await store.setCookie(cookie("marie_session", "127.0.0.1"))
        try await until { changes == 1 }
    }

    @Test func whoIsSignedIn() {
        #expect(Connection.account(status: 200, body: Data(#"{"organization":{"name":"Muster"},"user":{},"scopes":["a:read"]}"#.utf8)) == .signedIn(organization: "Muster", scopes: ["a:read"]))
        #expect(Connection.Account.signedIn(organization: "Muster", scopes: ["a:read"]).may("a:write") == false)
        // Not known yet: nothing is hidden for it.
        #expect(Connection.Account.signedOut.may("a:write"))
        #expect(Connection.account(status: 401, body: Data()) == .signedOut)
        #expect(Connection.account(status: 200, body: Data("<html>".utf8)) == .unreachable)
    }
}
