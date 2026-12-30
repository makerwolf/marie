import Foundation

/// Why a command did not do what was asked.
public enum CommandProblem: Error, Equatable, Sendable {
    case signedOut, unreachable, certificate, serverProblem, notAllowed
    /// The server is older than the app and does not have it.
    case unknownCommand
    /// The server's own words.
    case refused(String)
}

/// `POST /api/commands/<name>` in the name of the person: what the web app calls too (ADR-0011).
public enum Command {
    public static func call<Input: Encodable & Sendable, Output: Decodable & Sendable>(
        _ name: String, _ input: Input, as output: Output.Type = Output.self, to origin: Origin, cookies: [HTTPCookie]
    ) async throws(CommandProblem) -> Output {
        guard var request = SessionRequest.make("POST", "/api/commands/\(name)", to: origin, cookies: cookies) else { throw .signedOut }
        guard let body = try? JSONEncoder().encode(input) else { throw .serverProblem }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let answer: (status: Int, body: Data)
        do {
            answer = try await SessionRequest.send(request, body: body)
        } catch {
            throw LoadProblem.of(error) == .certificate ? .certificate : .unreachable
        }
        return try judge(status: answer.status, body: answer.body)
    }

    static func judge<Output: Decodable>(status: Int, body: Data) throws(CommandProblem) -> Output {
        if status == 200 {
            // Anything else is not MARIE, such as the sign-in page of a proxy.
            guard let output = try? JSONDecoder().decode(Output.self, from: body) else { throw .serverProblem }
            return output
        }
        if status == 401 { throw .signedOut }
        guard let error = try? JSONDecoder().decode(Refusal.self, from: body).error, (400..<500).contains(status), status != 408, status != 429
        else { throw .serverProblem }
        switch error.reason {
        case "forbidden": throw .notAllowed
        case "unknown_command": throw .unknownCommand
        default: throw .refused(error.message)
        }
    }

    private struct Refusal: Decodable {
        struct Reason: Decodable { let reason: String, message: String }
        let error: Reason
    }
}
