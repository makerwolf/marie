import Foundation
import Network
import Testing

@testable import MobileCore
@testable import ScanFeature

/// A server on this device that gives every request the same invented answer and keeps what it was sent.
private final class Answering: @unchecked Sendable {
    let listener: NWListener
    private let lock = NSLock()
    private var seen: [Data] = []
    var requests: [Data] { lock.withLock { seen } }
    var origin: Origin { Origin(URL(string: "http://127.0.0.1:\(listener.port!.rawValue)")!)! }

    init(_ status: Int, _ body: String) async throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        let answer = Data("HTTP/1.1 \(status) X\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)".utf8)
        listener.newConnectionHandler = { [self] connection in
            connection.start(queue: .global())
            read(connection, Data(), answer)
        }
        await withCheckedContinuation { ready in
            listener.stateUpdateHandler = { if case .ready = $0 { ready.resume() } }
            listener.start(queue: .global())
        }
    }

    private func read(_ connection: NWConnection, _ before: Data, _ answer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [self] data, _, ended, _ in
            let all = before + (data ?? Data())
            if let head = all.range(of: Data("\r\n\r\n".utf8)) {
                let text = String(decoding: all[..<head.lowerBound], as: UTF8.self).lowercased()
                let length = text.components(separatedBy: "content-length: ").dropFirst().first.flatMap { Int($0.prefix { $0.isNumber }) } ?? 0
                if all.count - head.upperBound >= length {
                    lock.withLock { seen.append(all) }
                    return connection.send(content: answer, completion: .contentProcessed { _ in connection.cancel() })
                }
            }
            if !ended { read(connection, all, answer) }
        }
    }
}

private func session() -> [HTTPCookie] {
    [HTTPCookie(properties: [.name: "marie_session", .value: "invented", .domain: "127.0.0.1", .path: "/"])!]
}

@MainActor private func until(_ condition: () -> Bool) async throws {
    for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
    try #require(condition())
}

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

    @Test func whoIsSignedIn() {
        #expect(Connection.account(status: 200, body: Data(#"{"organization":{"name":"Muster"},"user":{}}"#.utf8)) == .signedIn(organization: "Muster"))
        #expect(Connection.account(status: 401, body: Data()) == .signedOut)
        #expect(Connection.account(status: 200, body: Data("<html>".utf8)) == .unreachable)
    }
}
