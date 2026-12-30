import Foundation
import Network
import Testing

@testable import MobileCore

/// A server on this device that gives every request the same invented answer and keeps what it was sent.
final class Answering: @unchecked Sendable {
    let listener: NWListener
    private let lock = NSLock()
    private var seen: [Data] = []
    var requests: [Data] { lock.withLock { seen } }
    var origin: Origin { Origin(URL(string: "http://127.0.0.1:\(listener.port!.rawValue)")!)! }

    init(_ status: Int, _ body: String, _ headers: String...) async throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        let more = headers.map { $0 + "\r\n" }.joined()
        let answer = Data("HTTP/1.1 \(status) X\r\n\(more)Content-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)".utf8)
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

func session() -> [HTTPCookie] {
    [HTTPCookie(properties: [.name: "marie_session", .value: "invented", .domain: "127.0.0.1", .path: "/"])!]
}

@MainActor func until(_ condition: () -> Bool, at place: SourceLocation = #_sourceLocation) async throws {
    // A minute: the CI's simulator needed more than 15 seconds for a download (2026-12-31).
    let end = ContinuousClock.now + .seconds(60)
    while !condition(), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
    try #require(condition(), sourceLocation: place)
}
