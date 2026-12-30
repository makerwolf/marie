import Foundation
import ImageIO
import UniformTypeIdentifiers

/// What became of one file.
public enum UploadOutcome: Equatable, Sendable {
    /// In the inbox as a new receipt, or `known`: the same file was there already.
    case stored(receipt: String, known: Bool)
    case waits(WaitReason)
    case refused(UploadRefusal)
}

/// Why a file waits; it is tried again by itself.
public enum WaitReason: Equatable, Sendable {
    case noInstallation, installationGone, signedOut, unreachable, certificate, serverProblem
}

/// Why a file was not taken; only the person can try again.
public enum UploadRefusal: Equatable, Sendable {
    case unreadable, kind, size, severalPages, notAllowed
    case other(String)
}

/// A file as it is sent: the server takes PDF, JPEG, PNG and XML.
public struct UploadFile: Equatable, Sendable {
    public let name: String
    public let data: Data

    /// No server takes more, so it is not even read. The server's own limit is 20 MB unless it is set otherwise.
    static let most = Outbox.most

    init(name: String, data: Data) {
        self.name = name
        self.data = data
    }

    public static func read(_ url: URL) throws(UploadRefusalError) -> UploadFile {
        guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize else { throw .init(.unreadable) }
        guard size <= most else { throw .init(.size) }
        guard let data = try? Data(contentsOf: url) else { throw .init(.unreadable) }
        return try prepare(name: url.lastPathComponent, data: data)
    }

    /// Any other picture (HEIC, TIFF, …) becomes a JPEG. What is no picture goes as it is: the server judges by the content.
    static func prepare(name: String, data: Data) throws(UploadRefusalError) -> UploadFile {
        let asIs = UploadFile(name: name, data: data)
        for start in [Data("%PDF".utf8), Data([0x89, 0x50, 0x4E, 0x47]), Data([0xFF, 0xD8, 0xFF])] where data.starts(with: start) {
            return asIs
        }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), let type = CGImageSourceGetType(source),
              CGImageSourceGetCount(source) > 0
        else { return asIs }
        // Its further pages would be lost.
        if type as String == UTType.tiff.identifier, CGImageSourceGetCount(source) > 1 { throw .init(.severalPages) }
        let out = NSMutableData()
        guard let target = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return asIs }
        // Keeps the note on how the picture is turned.
        CGImageDestinationAddImageFromSource(
            target, source, CGImageSourceGetPrimaryImageIndex(source), [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        guard CGImageDestinationFinalize(target) else { throw .init(.unreadable) }
        return UploadFile(name: (name as NSString).deletingPathExtension + ".jpg", data: out as Data)
    }
}

public struct UploadRefusalError: Error, Equatable {
    public let refusal: UploadRefusal
    init(_ refusal: UploadRefusal) { self.refusal = refusal }
}

/// A request to a MARIE server in the name of the person: with the session their web view signed in to, taken from its
/// cookie store, and the headers the server asks of a browser (`packages/server/src/web/security.ts`).
public enum SessionRequest {
    static let sessionCookies = ["__Host-marie_session", "marie_session"]

    /// Nil without a session: nothing is sent then. `path` starts with "/api/".
    public static func make(
        _ method: String, _ path: String, to origin: Origin, cookies: [HTTPCookie], now: Date = Date()
    ) -> URLRequest? {
        guard let url = URL(string: origin.description + path) else { return nil }
        let own = cookies.filter { matches($0, origin: origin, path: url.path(), now: now) }
        guard own.contains(where: { sessionCookies.contains($0.name) && !$0.value.isEmpty }) else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 60)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        for (field, value) in HTTPCookie.requestHeaderFields(with: own) { request.setValue(value, forHTTPHeaderField: field) }
        request.setValue(origin.description, forHTTPHeaderField: "Origin")
        request.setValue("1", forHTTPHeaderField: "X-Marie-Request")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    /// The session at that server among the cookies of its store, which also holds those of a bank's sign-in; nil without one.
    public static func session(in cookies: [HTTPCookie], at origin: Origin, now: Date = Date()) -> String? {
        cookies.first {
            sessionCookies.contains($0.name) && !$0.value.isEmpty && matches($0, origin: origin, path: "/api/", now: now)
        }?.value
    }

    static func matches(_ cookie: HTTPCookie, origin: Origin, path: String, now: Date) -> Bool {
        let domain = cookie.domain.lowercased()
        let host = origin.host
        guard domain.hasPrefix(".") ? ("." + host).hasSuffix(domain) : Host.canonical(domain) == host else { return false }
        let base = cookie.path.hasSuffix("/") ? cookie.path : cookie.path + "/"
        guard path == cookie.path || path.hasPrefix(base) else { return false }
        return (!cookie.isSecure || origin.scheme == "https") && (cookie.expiresDate.map { $0 > now } ?? true)
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest
        ) async -> URLRequest? { nil }
    }

    /// Keeps no cookies and no answers, and follows no redirect.
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = 600
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    public static func send(_ request: URLRequest, body: Data? = nil) async throws -> (status: Int, body: Data) {
        let (data, response) = if let body { try await session.upload(for: request, from: body) } else { try await session.data(for: request) }
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }
}

/// `POST /api/files/receipts` with the session of the person: what the web app sends when a file is dropped on "Belege".
public enum ReceiptUpload {
    /// Nil without a session: nothing is sent then.
    public static func request(name: String, to origin: Origin, cookies: [HTTPCookie], now: Date = Date()) -> URLRequest? {
        guard var request = SessionRequest.make("POST", "/api/files/receipts", to: origin, cookies: cookies, now: now) else { return nil }
        request.setValue(encoded(name), forHTTPHeaderField: "X-Marie-File-Name")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        return request
    }

    /// Like `encodeURIComponent`: everything but letters, digits and "-_.~" as UTF-8 in percent signs.
    static func encoded(_ name: String) -> String {
        let plain = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~")
        // The file system may give letters and their accents apart.
        let whole = String(name.precomposedStringWithCanonicalMapping.prefix(500))
        return whole.addingPercentEncoding(withAllowedCharacters: plain) ?? "upload"
    }

    public static func judge(status: Int, body: Data) -> UploadOutcome {
        let answer = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        let error = answer?["error"] as? [String: Any]
        let codes = [error?["code"], error?["reason"]].compactMap { $0 as? String }
        switch status {
        case 200, 201:
            guard let receipt = answer?["receipt"] as? [String: Any], let id = receipt["id"] as? String else {
                // Something that is not MARIE, such as the sign-in page of a proxy.
                return .waits(.serverProblem)
            }
            let first = answer?["duplicateOf"] as? String
            return .stored(receipt: first ?? id, known: first != nil || answer?["created"] as? Bool == false)
        case 401: return .waits(.signedOut)
        case 413: return .refused(.size)
        case 403 where !codes.isEmpty: return .refused(.notAllowed)
        case 400..<500 where status != 408 && status != 429 && !codes.isEmpty:
            if codes.contains("file_too_large") { return .refused(.size) }
            if codes.contains("unsupported_file_type") { return .refused(.kind) }
            return .refused(.other(error?["message"] as? String ?? codes[0]))
        default: return .waits(.serverProblem)
        }
    }

    public static func judge(_ error: any Error, size: Int) -> UploadOutcome {
        if LoadProblem.of(error) == .certificate { return .waits(.certificate) }
        // A server that refuses the size may hang up before its answer is read.
        if (error as? URLError)?.code == .networkConnectionLost, size > 20 * 1024 * 1024 { return .refused(.size) }
        return .waits(.unreachable)
    }

    public static func send(_ file: UploadFile, to origin: Origin, cookies: [HTTPCookie]) async -> UploadOutcome {
        guard let request = request(name: file.name, to: origin, cookies: cookies) else { return .waits(.signedOut) }
        do {
            let answer = try await SessionRequest.send(request, body: file.data)
            return judge(status: answer.status, body: answer.body)
        } catch {
            return judge(error, size: file.data.count)
        }
    }

    /// Reads and sends one file of the outbox. It stays there: only the caller removes it, once the server has it.
    public static func deliver(_ item: Outbox.Item, to origin: Origin, cookies: [HTTPCookie]) async -> UploadOutcome {
        if item.isTooLarge { return .refused(.size) }
        guard let file = item.file else { return .refused(.unreadable) }
        // Without a session the file need not be read again and again.
        guard request(name: item.name, to: origin, cookies: cookies) != nil else { return .waits(.signedOut) }
        let read = await Task.detached { () -> Result<UploadFile, UploadRefusalError> in
            do throws(UploadRefusalError) { return .success(try UploadFile.read(file)) } catch { return .failure(error) }
        }.value
        switch read {
        case .success(let ready): return await send(ready, to: origin, cookies: cookies)
        case .failure(let error): return .refused(error.refusal)
        }
    }
}
