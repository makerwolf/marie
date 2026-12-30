import AVFoundation
import Foundation
import Testing

@testable import CalculatorFeature
@testable import MobileCore

private func scratch() -> URL { .temporaryDirectory.appending(path: "marie-project-\(UUID().uuidString)/draft.json") }

private let spokenFile = ProcessInfo.processInfo.environment["MARIE_SPOKEN_FILE"]

/// Says what a test wants said.
private final class Saying: Dictation, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncThrowingStream<Heard, any Error>.Continuation?
    private var isReady: DictationReadiness
    /// What still comes after the person has said "done".
    let last: [Heard]
    let downloadFails: Bool
    private(set) var downloads = 0

    init(_ readiness: DictationReadiness = .ready, last: [Heard] = [], downloadFails: Bool = false) {
        isReady = readiness
        self.last = last
        self.downloadFails = downloadFails
    }

    func readiness() async -> DictationReadiness { lock.withLock { isReady } }
    func download() async throws(DictationProblem) {
        lock.withLock { downloads += 1 }
        if downloadFails { throw .noDownload }
        lock.withLock { isReady = .ready }
    }
    func hear() -> AsyncThrowingStream<Heard, any Error> {
        AsyncThrowingStream { continuation in
            lock.withLock { self.continuation = continuation }
            continuation.yield(.listening)
        }
    }
    func say(_ heard: Heard) { _ = lock.withLock { continuation }?.yield(heard) }
    func end(_ error: (any Error)? = nil) { lock.withLock { continuation }?.finish(throwing: error) }
    func stop() async {
        last.forEach(say)
        end()
    }
}

private let local = #"{"state":"on","url":"http://127.0.0.1:11434","model":"m","send":["item_names"],"notAsked":null,"onThisMachine":true,"publicHost":false,"measured":"passed"}"#

@MainActor @Suite struct Telling {
    private func flow(_ dictation: Saying?, _ draft: ProjectDraft, server: Server? = nil, cookies: [HTTPCookie] = [], created: @escaping (String) -> Void = { _ in }) -> TellFlow {
        TellFlow(draft: draft, dictation: dictation, server: { server }, cookies: { cookies }, created: created)
    }

    @Test func whatIsSaidGoesBehindTheTextAndTheLastWordsStillCome() async throws {
        let file = scratch(), draft = ProjectDraft(file: file), saying = Saying(last: [.words(" Zwei Tage.", settled: true)])
        draft.text = "Sechs Türen."
        let flow = flow(saying, draft)
        flow.listen()
        try await until { flow.phase == .listening }
        saying.say(.words(" Den Lack kaufe", settled: false))
        try await until { flow.hearing == " Den Lack kaufe" }
        #expect(draft.text == "Sechs Türen.")
        saying.say(.words(" Den Lack kaufe ich.", settled: true))
        try await until { flow.hearing.isEmpty }
        await flow.stop()
        #expect(draft.text == "Sechs Türen. Den Lack kaufe ich. Zwei Tage." && flow.phase == .quiet && flow.alert == nil)
        #expect(ProjectDraft(file: file).text == draft.text)
        draft.clear()
        #expect(!FileManager.default.fileExists(atPath: file.path))
    }

    @Test func aProjectThatCannotBeReadYetIsNotWrittenOver() throws {
        let file = scratch(), folder = file.deletingLastPathComponent()
        defer { try? FileManager.default.removeItem(at: folder) }
        ProjectDraft(file: file).text = "Sechs Türen."
        #expect(try URL(filePath: folder.path).resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
        let draft = ProjectDraft(file: file)
        #expect(draft.isEmpty)
        draft.readAgain()
        draft.text = "Zwei Tage."
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        draft.readAgain()
        #expect(draft.text == "Sechs Türen. Zwei Tage." && ProjectDraft(file: file).text == draft.text)
    }

    @Test func wordsThatWereNotSettledWhenItBrokeOffAreKept() async throws {
        let draft = ProjectDraft(file: scratch()), saying = Saying(), flow = flow(saying, draft)
        flow.listen()
        try await until { flow.phase == .listening }
        saying.say(.words("Drei Stunden", settled: false))
        saying.end(DictationProblem.failed)
        try await until { flow.phase == .quiet }
        #expect(draft.text == "Drei Stunden" && flow.alert == .failed)
    }

    @Test func theLanguageIsFetchedOnlyIfThePersonAgrees() async throws {
        let saying = Saying(.needsDownload), flow = flow(saying, ProjectDraft(file: scratch()))
        await flow.appeared()
        #expect(flow.canListen == true)
        flow.listen()
        try await until { flow.phase == .quiet }
        #expect(flow.alert == .mayDownload && saying.downloads == 0)
        flow.listen(mayDownload: true)
        try await until { flow.phase == .listening }
        #expect(saying.downloads == 1)
        await flow.stop()
        #expect(flow.alert == .nothingHeard)
        let failing = self.flow(Saying(.needsDownload, downloadFails: true), ProjectDraft(file: scratch()))
        failing.listen(mayDownload: true)
        try await until { failing.phase == .quiet }
        #expect(failing.alert == .noDownload)
    }

    @Test func withoutTheRecognitionThereIsNoButton() async {
        let old = flow(nil, ProjectDraft(file: scratch())), other = flow(Saying(.unavailable), ProjectDraft(file: scratch()))
        await old.appeared()
        await other.appeared()
        #expect(old.canListen == false && other.canListen == false)
    }

    @Test func theTextGoesOnceThePersonSendsItAndStaysUntilTheServerHasIt() async throws {
        let answering = try await Answering(200, local.dropLast() + #","calculation":{"id":"c1"}}"#)
        defer { answering.listener.cancel() }
        var ids: [String] = []
        let draft = ProjectDraft(file: scratch())
        draft.text = "Sechs Türen"
        draft.title = " Moser "
        let flow = flow(nil, draft, server: Server(answering.origin), cookies: session()) { ids.append($0) }
        // Where it would go is not known yet.
        #expect(!flow.canSend)
        await flow.send()
        #expect(answering.requests.isEmpty)
        await flow.loadSetting()
        #expect(flow.setting?.host == "127.0.0.1" && flow.canSend)
        await flow.send()
        #expect(ids == ["c1"] && draft.isEmpty && draft.title.isEmpty)
        let sent = String(decoding: try #require(answering.requests.last), as: UTF8.self)
        #expect(sent.hasPrefix("POST /api/commands/calculation.create HTTP/1.1"))
        let body = try JSONSerialization.jsonObject(with: Data(try #require(sent.components(separatedBy: "\r\n\r\n").last).utf8)) as? [String: AnyHashable]
        #expect(body == ["text": "Sechs Türen", "title": "Moser", "ask": true])
    }

    @Test func noModelIsAskedThatWasNotNamedOnTheScreen() async throws {
        let off = local.replacingOccurrences(of: #""notAsked":null"#, with: #""notAsked":"calculator_off""#)
        let answering = try await Answering(200, off.dropLast() + #","calculation":{"id":"c1"}}"#)
        defer { answering.listener.cancel() }
        let draft = ProjectDraft(file: scratch())
        draft.text = "Ein Tag"
        let flow = flow(nil, draft, server: Server(answering.origin), cookies: session())
        await flow.loadSetting()
        await flow.send()
        #expect(String(decoding: try #require(answering.requests.last), as: UTF8.self).contains(#""ask":false"#))
    }

    @Test func aTextThatIsTooLongOrWithoutASessionStaysHere() async throws {
        let answering = try await Answering(404, #"{"error":{"reason":"unknown_command","message":"calculation_settings.get"}}"#)
        defer { answering.listener.cancel() }
        let draft = ProjectDraft(file: scratch())
        draft.text = String(repeating: "a", count: 8003)
        #expect(draft.excess == 3)
        let signedOut = flow(nil, draft, server: Server(answering.origin))
        await signedOut.loadSetting()
        #expect(signedOut.problem == .signedOut && answering.requests.isEmpty)
        let old = flow(nil, draft, server: Server(answering.origin), cookies: session())
        await old.loadSetting()
        #expect(old.problem == .unknownCommand && old.setting == nil && !old.canSend)
    }

    @Test func whatTheServerAnswers() {
        func problem(_ status: Int, _ body: String) -> CommandProblem? {
            do throws(CommandProblem) {
                let _: [String: Int] = try Command.judge(status: status, body: Data(body.utf8))
                return nil
            } catch { return error }
        }
        #expect(problem(200, #"{"a":1}"#) == nil && problem(200, "<html>") == .serverProblem)
        #expect(problem(401, "") == .signedOut && problem(502, "") == .serverProblem && problem(403, "<html>") == .serverProblem)
        #expect(problem(403, #"{"error":{"reason":"forbidden","message":"m"}}"#) == .notAllowed)
        #expect(problem(422, #"{"error":{"reason":"domain_error","code":"x","message":"m"}}"#) == .refused("m"))
        #expect(problem(500, #"{"error":{"reason":"internal","message":"m"}}"#) == .serverProblem)
    }

    @Test func theLanguageSpokenIsOneMarieReadsNumbersIn() {
        #expect(spokenLocale(["de-AT", "en-US"]).identifier == "de-AT")
        #expect(spokenLocale(["fr-FR", "de-DE"]).identifier == "de-DE")
        #expect(spokenLocale(["fr-FR"]).identifier == "en-GB")
    }

    /// The sound file in place of the microphone, and how long it is.
    private func spoken() throws -> (SoundSource, Double) {
        let file = try AVAudioFile(forReading: URL(filePath: try #require(spokenFile)))
        let source = SoundSource(isAllowed: { true }, category: .playback) { engine in
            let player = AVAudioPlayerNode()
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: file.processingFormat)
            engine.mainMixerNode.outputVolume = 0
            player.scheduleFile(file, at: nil)
            nonisolated(unsafe) let running = engine
            // It can only play once the engine runs.
            Task {
                while !running.isRunning { try? await Task.sleep(for: .milliseconds(20)) }
                player.play()
            }
            return player
        }
        return (source, Double(file.length) / file.processingFormat.sampleRate)
    }

    /// The real recognition, with a sound file in place of the microphone. The simulator has none, so this runs only by hand (ios/README.md).
    @available(iOS 26, *)
    @Test(.enabled(if: spokenFile != nil)) func aSpokenProjectBecomesText() async throws {
        let (source, seconds) = try spoken()
        let draft = ProjectDraft(file: scratch())
        let flow = TellFlow(draft: draft, dictation: SpeechDictation(Locale(identifier: "de-AT"), source: source), server: { nil }, cookies: { [] }, created: { _ in })
        flow.listen()
        try await until { flow.phase == .listening }
        try await Task.sleep(for: .seconds(seconds))
        await flow.stop()
        print("Heard: \(draft.text)")
        #expect(draft.text.contains("Türen") && draft.text.contains("Euro") && flow.alert == nil)
    }

    /// Whoever leaves in the middle lets go of the microphone, and the next one can listen.
    @available(iOS 26, *)
    @Test(.enabled(if: spokenFile != nil)) func listeningCanBeBrokenOffAndBegunAgain() async throws {
        let dictation = SpeechDictation(Locale(identifier: "de-AT"), source: try spoken().0)
        for _ in 0..<3 {
            var heard: [Heard] = []
            let listening = Task { for try await one in dictation.hear() { heard.append(one) } }
            try await until { heard.contains(.listening) }
            listening.cancel()
            _ = await listening.result
        }
        // Nothing is left to stop.
        await dictation.stop()
    }

    /// The time in the sound has to stay the time that was spoken.
    @Test func soundIsBroughtToTheFormatOfTheRecognition() throws {
        let from = try #require(AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1))
        let to = try #require(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true))
        let resampler = try #require(Resampler(from: from, to: to))
        var frames = 0
        for _ in 0..<20 {
            let buffer = try #require(AVAudioPCMBuffer(pcmFormat: from, frameCapacity: 4800))
            buffer.frameLength = 4800
            for frame in 0..<4800 { buffer.floatChannelData![0][frame] = sin(Float(frame) / 10) }
            frames += Int(resampler.convert(buffer)?.frameLength ?? 0)
        }
        #expect(abs(frames - 32_000) < 200)
    }
}
