import AVFoundation
import Speech

enum DictationReadiness: Equatable, Sendable {
    case ready
    /// The iPhone has to fetch the language from Apple once.
    case needsDownload
    case unavailable
}

enum DictationProblem: Error, Equatable, Sendable {
    case noMicrophone, unavailable, noDownload, failed
}

enum Heard: Equatable, Sendable {
    case listening
    /// Words that may still change, until they come once more as settled.
    case words(String, settled: Bool)
}

/// Speech becomes text. Another one takes its place in the tests.
protocol Dictation: Sendable {
    func readiness() async -> DictationReadiness
    func download() async throws(DictationProblem)
    /// Ends by itself once everything said before `stop` has come, or when something else takes the microphone.
    func hear() -> AsyncThrowingStream<Heard, any Error>
    func stop() async
}

/// The language of the person if MARIE reads numbers in it, which it does in German and English.
func spokenLocale(_ preferred: [String] = Locale.preferredLanguages) -> Locale {
    Locale(identifier: preferred.first { ["de", "en"].contains(Locale(identifier: $0).language.languageCode?.identifier) } ?? "en-GB")
}

/// Apple's speech recognition of iOS 26, which works on the device only: no sound leaves it, and none is stored.
/// Older versions can be told to stay on the device too, but MARIE has not tried them; there the keyboard dictates.
@available(iOS 26, *)
actor SpeechDictation: Dictation {
    private let wanted: Locale
    private let source: SoundSource
    private var analyzer: SpeechAnalyzer?
    private var sound: Sound?

    init(_ locale: Locale = spokenLocale(), source: SoundSource = .microphone) {
        wanted = locale
        self.source = source
    }

    /// What listens, and the words it hears.
    private struct Ear: Sendable {
        let module: any SpeechModule
        let locale: Locale
        let words: @Sendable (@Sendable (Heard) -> Void) async throws -> Void
    }

    /// The newer model writes full stops and settles sentence by sentence; not every device has it.
    private func ear() async -> Ear? {
        if SpeechTranscriber.isAvailable, let locale = await SpeechTranscriber.supportedLocale(equivalentTo: wanted) {
            let module = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
            return Ear(module: module, locale: locale) { tell in
                for try await result in module.results { tell(.words(String(result.text.characters), settled: result.isFinal)) }
            }
        }
        guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: wanted) else { return nil }
        let module = DictationTranscriber(
            locale: locale, contentHints: [], transcriptionOptions: [.punctuation], reportingOptions: [.volatileResults], attributeOptions: [])
        return Ear(module: module, locale: locale) { tell in
            for try await result in module.results { tell(.words(String(result.text.characters), settled: result.isFinal)) }
        }
    }

    func readiness() async -> DictationReadiness {
        guard let ear = await ear() else { return .unavailable }
        // A language another app fetched counts for this one once it is reserved.
        _ = try? await AssetInventory.reserve(locale: ear.locale)
        return switch await AssetInventory.status(forModules: [ear.module]) {
        // The simulator says it has the language and then takes no sound.
        case .installed: await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [ear.module]) == nil ? .unavailable : .ready
        case .supported, .downloading: .needsDownload
        default: .unavailable
        }
    }

    func download() async throws(DictationProblem) {
        guard let ear = await ear() else { throw .unavailable }
        do {
            try await AssetInventory.assetInstallationRequest(supporting: [ear.module])?.downloadAndInstall()
        } catch {
            throw .noDownload
        }
    }

    nonisolated func hear() -> AsyncThrowingStream<Heard, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    try await self.run { continuation.yield($0) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { if case .cancelled = $0 { task.cancel() } }
        }
    }

    private func run(_ tell: @escaping @Sendable (Heard) -> Void) async throws {
        guard await source.isAllowed() else { throw DictationProblem.noMicrophone }
        guard let ear = await ear(), let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [ear.module])
        else { throw DictationProblem.unavailable }
        let analyzer = SpeechAnalyzer(modules: [ear.module])
        try await analyzer.prepareToAnalyze(in: format)
        try Task.checkCancellation()
        let sound = try Sound(from: source, as: format) { [weak self] in Task { await self?.stop() } }
        self.analyzer = analyzer
        self.sound = sound
        defer {
            sound.close()
            // `stop` may have taken them already, and the next run may have set its own.
            if self.analyzer === analyzer {
                self.analyzer = nil
                self.sound = nil
            }
        }
        // The words may not come to an end by themselves when nobody listens any more, so the microphone is closed at once.
        try await withTaskCancellationHandler {
            do {
                try await analyzer.start(inputSequence: sound.pieces)
                tell(.listening)
                try await ear.words(tell)
                try Task.checkCancellation()
            } catch {
                sound.close()
                await analyzer.cancelAndFinishNow()
                throw error
            }
        } onCancel: {
            sound.close()
            Task { await analyzer.cancelAndFinishNow() }
        }
    }

    func stop() async {
        guard let analyzer, let sound else { return }
        self.analyzer = nil
        self.sound = nil
        sound.close()
        do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch { await analyzer.cancelAndFinishNow() }
    }
}

/// Where the sound comes from: the microphone, or a sound file in a test.
struct SoundSource: Sendable {
    var isAllowed: @Sendable () async -> Bool
    var category: AVAudioSession.Category
    var node: @Sendable (AVAudioEngine) -> AVAudioNode

    static let microphone = SoundSource(
        isAllowed: { await AVAudioApplication.requestRecordPermission() }, category: .record, node: { $0.inputNode })
}

/// The sound in the format the recognition wants. Nothing of it is kept.
@available(iOS 26, *)
private final class Sound: @unchecked Sendable {
    /// About a minute; if the recognition falls further behind, the oldest is dropped rather than the memory filled.
    private static let most = 700
    let pieces: AsyncStream<AnalyzerInput>
    private let input: AsyncStream<AnalyzerInput>.Continuation
    private let engine = AVAudioEngine()
    private let node: AVAudioNode
    private let lock = NSLock()
    private var observers: [any NSObjectProtocol] = []
    private var isClosed = false

    /// `lost`: a call came in, or the headset went away.
    init(from source: SoundSource, as format: AVAudioFormat, lost: @escaping @Sendable () -> Void) throws {
        (pieces, input) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(Self.most))
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(source.category)
        try session.setActive(true)
        node = source.node(engine)
        do {
            let natural = node.outputFormat(forBus: 0)
            guard natural.sampleRate > 0, natural.channelCount > 0, let resampler = Resampler(from: natural, to: format)
            else { throw DictationProblem.failed }
            // Called on a thread of the audio system, so it belongs to no actor.
            node.installTap(onBus: 0, bufferSize: 4096, format: natural) { @Sendable [input] buffer, _ in
                if let ready = resampler.convert(buffer) { input.yield(AnalyzerInput(buffer: ready)) }
            }
            engine.prepare()
            try engine.start()
        } catch {
            close()
            throw error
        }
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { note in
                let kind = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
                if kind == .began { lost() }
            },
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { _ in lost() },
        ]
    }

    func close() {
        lock.lock()
        defer { lock.unlock() }
        guard !isClosed else { return }
        isClosed = true
        observers.forEach(NotificationCenter.default.removeObserver)
        node.removeTap(onBus: 0)
        engine.stop()
        input.finish()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

/// Used by the audio thread alone.
final class Resampler: @unchecked Sendable {
    private let converter: AVAudioConverter

    init?(from: AVAudioFormat, to: AVAudioFormat) {
        guard let converter = AVAudioConverter(from: from, to: to) else { return nil }
        // Otherwise the first moments are padded and the time runs away from the sound.
        converter.primeMethod = .none
        self.converter = converter
    }

    func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        let ratio = converter.outputFormat.sampleRate / converter.inputFormat.sampleRate
        let room = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: room) else { return nil }
        nonisolated(unsafe) var waiting: AVAudioPCMBuffer? = buffer
        let status = converter.convert(to: out, error: nil) { _, state in
            defer { waiting = nil }
            state.pointee = waiting == nil ? .noDataNow : .haveData
            return waiting
        }
        return status == .error || out.frameLength == 0 ? nil : out
    }
}
