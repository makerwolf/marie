import Foundation

public enum HealthState: Equatable, Sendable {
    case running
    case stopped
    case unknown
}

/// What answered at an address the person typed.
public enum ServerProbe: Equatable, Sendable {
    case marie, notMarie, noAnswer, untrusted

    /// `{"status":"ok"}` is what MARIE answers; 502 to 504 is a proxy whose server does not.
    public static func judge(status: Int, body: Data) -> ServerProbe {
        if (502...504).contains(status) { return .noAnswer }
        let answer = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
        return status == 200 && answer?["status"] as? String == "ok" ? .marie : .notMarie
    }
}

/// `GET <url>/api/health`, and nothing else is ever sent.
public enum HealthCheck {
    private final class NoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest
        ) async -> URLRequest? { nil }
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 4
        configuration.timeoutIntervalForResource = 4
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    public static func probe(_ origin: Origin) async -> ServerProbe {
        guard let url = WebAddress.health(origin.description) else { return .noAnswer }
        do {
            let (body, response) = try await session.data(from: url)
            return ServerProbe.judge(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: body)
        } catch {
            return LoadProblem.of(error) == .certificate ? .untrusted : .noAnswer
        }
    }

    public static func check(_ baseURL: String) async -> HealthState {
        guard let url = WebAddress.health(baseURL) else { return .unknown }
        do {
            let (_, response) = try await session.data(from: url)
            return (response as? HTTPURLResponse)?.statusCode == 200 ? .running : .stopped
        } catch {
            return .stopped
        }
    }
}
