import Foundation

/// A very small HTTP server on 127.0.0.1 for invented pages.
final class TestServer: Sendable {
    struct Response: Sendable {
        var status = 200
        var headers: [String: String] = ["Content-Type": "text/html; charset=utf-8"]
        var body = Data()

        static func html(_ text: String) -> Response { Response(body: Data(text.utf8)) }
    }

    struct Request: Sendable {
        let method: String
        let path: String
        let headers: [String: String]
        let body: Data
    }

    let port: Int
    let url: URL
    private let source: any DispatchSourceRead
    private let closed = DispatchSemaphore(value: 0)

    /// Port 0 takes a free one; a given one is for a server that comes back.
    init(port wanted: Int = 0, _ handler: @escaping @Sendable (Request) -> Response) throws {
        let handle = socket(AF_INET, SOCK_STREAM, 0)
        guard handle >= 0 else { throw POSIXError(.EIO) }
        var reuse: Int32 = 1
        setsockopt(handle, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = in_port_t(UInt16(wanted).bigEndian)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let bound = withUnsafeMutablePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(handle, $0, length) == 0 && listen(handle, 32) == 0 && getsockname(handle, $0, &length) == 0
            }
        }
        guard bound else {
            close(handle)
            throw POSIXError(.EADDRNOTAVAIL)
        }
        port = Int(UInt16(bigEndian: address.sin_port))
        url = URL(string: "http://127.0.0.1:\(port)/")!
        // Not a thread in a blocking `accept`: closing the socket under it can hang.
        _ = fcntl(handle, F_SETFL, O_NONBLOCK)
        source = DispatchSource.makeReadSource(fileDescriptor: handle, queue: .global())
        source.setEventHandler {
            let client = accept(handle, nil, nil)
            if client < 0 { return }
            _ = fcntl(client, F_SETFL, 0)
            DispatchQueue.global().async { Self.serve(client, handler) }
        }
        source.setCancelHandler { [closed] in
            close(handle)
            closed.signal()
        }
        source.resume()
    }

    /// Returns once the port is free again.
    func stop() {
        source.cancel()
        closed.wait()
    }

    private static func serve(_ client: Int32, _ handler: @Sendable (Request) -> Response) {
        defer { close(client) }
        var one: Int32 = 1
        setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        var wait = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
        var received = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while received.range(of: Data("\r\n\r\n".utf8)) == nil {
            let count = read(client, &buffer, buffer.count)
            if count <= 0 { return }
            received.append(contentsOf: buffer[0..<count])
        }
        let lines = String(decoding: received, as: UTF8.self).components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ")
        guard first.count >= 2 else { return }
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        var body = received[received.range(of: Data("\r\n\r\n".utf8))!.upperBound...]
        while body.count < Int(headers["content-length"] ?? "") ?? 0 {
            let count = read(client, &buffer, buffer.count)
            if count <= 0 { return }
            body.append(contentsOf: buffer[0..<count])
        }
        let response = handler(Request(method: String(first[0]), path: String(first[1]), headers: headers, body: Data(body)))
        var head = "HTTP/1.1 \(response.status) X\r\nContent-Length: \(response.body.count)\r\nConnection: close\r\n"
        for (name, value) in response.headers { head += "\(name): \(value)\r\n" }
        var out = Data((head + "\r\n").utf8)
        out.append(response.body)
        out.withUnsafeBytes { raw in
            var sent = 0
            while sent < raw.count {
                let count = write(client, raw.baseAddress! + sent, raw.count - sent)
                if count <= 0 { return }
                sent += count
            }
        }
    }
}
