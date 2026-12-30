import Foundation
import MobileCore
import Observation

/// What the server says about its calculator (`calculation_settings.get`): whether a model is asked, which one, and what it sees.
struct CalculatorSetting: Decodable, Equatable, Sendable {
    var url: String?
    var model: String?
    var send: [String]
    var notAsked: String?
    var onThisMachine: Bool
    var publicHost: Bool
    var measured: String?

    var host: String { url.flatMap { URL(string: $0)?.host() } ?? "" }
}

/// Telling a project (ADR-0079, slice 4): speech becomes text on this device, the person corrects it, and only then it goes to the
/// server, which calculates. The calculation itself is a page of the web app.
@MainActor
@Observable
public final class TellFlow {
    enum Phase: Equatable { case quiet, preparing, downloading, listening, finishing }
    enum Alert: Equatable { case mayDownload, noMicrophone, noDownload, failed, nothingHeard }

    public let draft: ProjectDraft
    private(set) var phase = Phase.quiet
    /// Words that may still change.
    private(set) var hearing = ""
    var alert: Alert?
    /// Nil until it is known whether this device can listen.
    private(set) var canListen: Bool?

    private(set) var setting: CalculatorSetting?
    private(set) var problem: CommandProblem?
    private(set) var isSending = false

    @ObservationIgnored private let dictation: (any Dictation)?
    @ObservationIgnored private let server: () -> Server?
    @ObservationIgnored private let cookies: () async -> [HTTPCookie]
    @ObservationIgnored private let created: (String) -> Void
    @ObservationIgnored private var listening: Task<Void, Never>?
    @ObservationIgnored private var settingServer: Server?

    /// `created`: the calculation with this id is there.
    public convenience init(
        draft: ProjectDraft, server: @escaping () -> Server?, cookies: @escaping () async -> [HTTPCookie], created: @escaping (String) -> Void
    ) {
        let dictation: (any Dictation)? = if #available(iOS 26, *) { SpeechDictation() } else { nil }
        self.init(draft: draft, dictation: dictation, server: server, cookies: cookies, created: created)
    }

    init(
        draft: ProjectDraft, dictation: (any Dictation)?, server: @escaping () -> Server?, cookies: @escaping () async -> [HTTPCookie],
        created: @escaping (String) -> Void
    ) {
        self.draft = draft
        self.dictation = dictation
        self.server = server
        self.cookies = cookies
        self.created = created
    }

    var host: String { server()?.host ?? "" }

    // MARK: Listening

    /// Looks what this device can do and where a text would go.
    func appeared() async {
        async let setting: Void = loadSetting()
        if canListen == nil { canListen = await dictation?.readiness() ?? .unavailable != .unavailable }
        await setting
    }

    /// `mayDownload`: the person agreed to fetch the language.
    func listen(mayDownload: Bool = false) {
        guard phase == .quiet, !isSending, let dictation else { return }
        phase = .preparing
        listening = Task {
            await hear(dictation, mayDownload: mayDownload)
            // Said, but not settled when it ended: better kept and corrected than lost.
            draft.append(hearing)
            hearing = ""
            phase = .quiet
            listening = nil
        }
    }

    private func hear(_ dictation: any Dictation, mayDownload: Bool) async {
        let before = draft.text
        do {
            switch await dictation.readiness() {
            case .ready: break
            case .unavailable: throw DictationProblem.unavailable
            case .needsDownload:
                guard mayDownload else { return alert = .mayDownload }
                phase = .downloading
                try await dictation.download()
                phase = .preparing
            }
            guard !Task.isCancelled else { return }
            for try await heard in dictation.hear() {
                switch heard {
                case .listening: if phase == .preparing { phase = .listening }
                case .words(let words, settled: true):
                    draft.append(words)
                    hearing = ""
                case .words(let words, settled: false): hearing = words
                }
            }
            if !Task.isCancelled, hearing.isEmpty, draft.text == before { alert = .nothingHeard }
        } catch {
            guard !Task.isCancelled else { return }
            switch error as? DictationProblem {
            case .noMicrophone: alert = .noMicrophone
            case .noDownload: alert = .noDownload
            case .unavailable: canListen = false
            default: alert = .failed
            }
        }
    }

    /// The last words still come.
    func stop() async {
        switch phase {
        case .quiet, .finishing: break
        case .preparing, .downloading: listening?.cancel()
        case .listening:
            phase = .finishing
            await dictation?.stop()
        }
        await listening?.value
    }

    // MARK: The server

    func loadSetting() async {
        let server = server()
        if server != settingServer { setting = nil }
        settingServer = server
        guard let home = server?.home else { return }
        do throws(CommandProblem) {
            let found: CalculatorSetting = try await Command.call("calculation_settings.get", [String: String](), to: home, cookies: await cookies())
            guard server == settingServer else { return }
            setting = found
            problem = nil
        } catch {
            guard server == settingServer else { return }
            // Where the text would go is not known now, so it goes nowhere.
            setting = nil
            problem = error
        }
    }

    var canSend: Bool { phase == .quiet && !isSending && setting != nil && !draft.isEmpty && draft.excess == 0 && draft.title.utf16.count <= ProjectDraft.mostTitle }

    private struct NewCalculation: Encodable, Sendable { let text: String, title: String?, ask: Bool }
    private struct Created: Decodable, Sendable {
        struct Calculation: Decodable, Sendable { let id: String }
        let calculation: Calculation
    }

    /// The text leaves the device only here. It stays on it until the server has it.
    func send() async {
        guard canSend, let setting, let server = server(), server == settingServer, let home = server.home else { return }
        isSending = true
        defer { isSending = false }
        let title = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = NewCalculation(text: draft.text, title: title.isEmpty ? nil : title, ask: setting.notAsked == nil)
        do throws(CommandProblem) {
            let answer: Created = try await Command.call("calculation.create", input, to: home, cookies: await cookies())
            problem = nil
            draft.clear()
            created(answer.calculation.id)
        } catch {
            problem = error
        }
    }
}
