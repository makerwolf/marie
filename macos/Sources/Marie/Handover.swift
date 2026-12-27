import AppKit
import MarieCore
import Observation

/// Sends the files of the outbox to the installation each was meant for, else to the standard one, one after the other, and knows what became of them. A file
/// leaves the Mac's outbox only once the server has it; sent twice, it is one receipt, because the server knows its bytes.
@MainActor
@Observable
final class Handover {
    enum State: Equatable {
        case sending
        case waits(WaitReason)
        case refused(UploadRefusal)
        case stored(receipt: String, known: Bool)
    }

    struct Entry: Identifiable, Equatable {
        let id: String
        let name: String
        var state: State
        var installation: UUID?
    }

    /// What the person is told; nothing about the files but how many.
    struct Notice: Equatable {
        var title: String
        var text: String
        var installation: UUID?
        /// The receipt to open, if it is one.
        var receipt: String?
        var needsPanel = false
    }

    struct Environment {
        var texts: L10n
        var settings: () -> AppSettings
        var title: (Installation) -> String
        var cookies: (Installation) async -> [HTTPCookie]
        var notify: (Notice) -> Void
        /// False if the file is still there.
        var trash: (URL) -> Bool = { (try? FileManager.default.trashItem(at: $0, resultingItemURL: nil)) != nil }
        /// Tests do not wait that long.
        var retry: Duration = .seconds(15)
    }

    private(set) var entries: [Entry] = []

    @ObservationIgnored private let outbox: Outbox
    @ObservationIgnored private let environment: Environment
    @ObservationIgnored private var watch: (any DispatchSourceFileSystemObject)?
    @ObservationIgnored private var working = false
    @ObservationIgnored private var again = false
    @ObservationIgnored private var retrying: Task<Void, Never>?

    init(outbox: Outbox, environment: Environment) {
        self.outbox = outbox
        self.environment = environment
    }

    /// For the pictures of `--snapshot`.
    init(sample: [Entry], texts: L10n, settings: AppSettings) {
        outbox = Outbox(folder: URL(filePath: "/dev/null"))
        environment = Environment(texts: texts, settings: { settings }, title: { $0.name }, cookies: { _ in [] }, notify: { _ in })
        entries = sample
    }

    func start() {
        guard watch == nil, (try? outbox.prepare()) != nil else { return }
        let handle = open(outbox.folder.path, O_EVTONLY)
        guard handle >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: handle, eventMask: .write, queue: .main)
        source.setEventHandler { [weak self] in MainActor.assumeIsolated { self?.send() } }
        source.setCancelHandler { close(handle) }
        source.resume()
        watch = source
        send()
    }

    func stop() {
        watch?.cancel()
        watch = nil
        retrying?.cancel()
    }

    /// Looks for files and sends what is not refused. Called again while it works, it goes round once more.
    func send() {
        guard !working else { return again = true }
        working = true
        retrying?.cancel()
        Task {
            repeat {
                again = false
                await round()
            } while again
            working = false
            guard entries.contains(where: { if case .waits = $0.state { true } else { false } }) else { return }
            retryLater()
        }
    }

    private func retryLater() {
        retrying = Task { [weak self, retry = environment.retry] in
            guard (try? await Task.sleep(for: retry)) != nil else { return }
            self?.send()
        }
    }

    private func round() async {
        var changed: [Entry] = []
        var done: Set<String> = []
        // Files that arrive meanwhile are taken along, so several shared at once are one notice.
        while let item = outbox.items().first(where: { !done.contains($0.id) && !isSettled($0.id) }) {
            done.insert(item.id)
            let before = entries.first { $0.id == item.id }?.state
            let settings = environment.settings()
            let target = item.target.map { settings[$0] } ?? settings.standard
            let entry = await send(item, to: target)
            if entry.state != before { changed.append(entry) }
        }
        let left = Set(outbox.items().map(\.id))
        entries.removeAll { entry in
            if case .stored = entry.state { return false }
            return !left.contains(entry.id)
        }
        tell(changed)
    }

    /// Refused, or stored but still lying there because it could not be deleted.
    private func isSettled(_ id: String) -> Bool {
        switch entries.first(where: { $0.id == id })?.state {
        case .refused, .stored: true
        default: false
        }
    }

    private func send(_ item: Outbox.Item, to target: Installation?) async -> Entry {
        var entry = Entry(id: item.id, name: item.name, state: .sending, installation: target?.id)
        // A file that waits keeps its reason in sight while it is tried again.
        if !entries.contains(where: { $0.id == item.id }) { put(entry) }
        let outcome = await outcome(of: item, to: target)
        switch outcome {
        case .stored(let receipt, let known):
            outbox.remove(item.id)
            entry.state = .stored(receipt: receipt, known: known)
        case .waits(let reason): entry.state = .waits(reason)
        case .refused(let refusal): entry.state = .refused(refusal)
        }
        // Discarded meanwhile.
        if entries.contains(where: { $0.id == item.id }) { put(entry) }
        return entry
    }

    private func outcome(of item: Outbox.Item, to target: Installation?) async -> UploadOutcome {
        guard let file = item.file else { return .refused(.unreadable) }
        // Never to another installation than the one it was meant for.
        guard let target, let home = target.home else { return .waits(item.target == nil ? .noInstallation : .installationGone) }
        let cookies = await environment.cookies(target)
        // Without a session the file need not be read again and again.
        guard ReceiptUpload.request(name: item.name, to: home, cookies: cookies) != nil else { return .waits(.signedOut) }
        let read = await Task.detached { () -> Result<UploadFile, UploadRefusalError> in
            do throws(UploadRefusalError) { return .success(try UploadFile.read(file)) } catch { return .failure(error) }
        }.value
        switch read {
        case .success(let ready): return await ReceiptUpload.send(ready, to: home, cookies: cookies)
        case .failure(let error): return .refused(error.refusal)
        }
    }

    private func put(_ entry: Entry) {
        if let index = entries.firstIndex(where: { $0.id == entry.id }) {
            entries[index] = entry
        } else {
            entries.append(entry)
        }
        // The last few that arrived are enough.
        let arrived = entries.filter { if case .stored = $0.state { true } else { false } }
        let old = Set(arrived.dropLast(3).map(\.id))
        entries.removeAll { old.contains($0.id) }
    }

    // MARK: The person's choices

    func retry(_ id: String) {
        entries.removeAll { $0.id == id }
        send()
    }

    /// Takes it off the list; what has not arrived goes to the Trash, because nothing else holds a scan.
    func discard(_ id: String) {
        entries.removeAll { $0.id == id }
        if let file = outbox.items().first(where: { $0.id == id })?.file, !environment.trash(file) { return send() }
        outbox.remove(id)
    }

    func showInFinder(_ id: String) {
        guard let file = outbox.items().first(where: { $0.id == id })?.file else { return }
        NSWorkspace.shared.activateFileViewerSelecting([file])
    }

    // MARK: Notices

    func title(of entry: Entry) -> String {
        entry.installation.flatMap { environment.settings()[$0] }.map(environment.title) ?? ""
    }

    func text(of entry: Entry) -> String {
        let texts = environment.texts
        return switch entry.state {
        case .sending: texts.sending
        case .waits(let reason): texts.text(reason, title(of: entry))
        case .refused(let refusal): texts.text(refusal)
        case .stored(_, let known): known ? texts.knownIn(title(of: entry)) : texts.storedIn(title(of: entry))
        }
    }

    private func tell(_ changed: [Entry]) {
        let texts = environment.texts
        func tell(_ some: [Entry], _ title: (Int) -> String, text: ((Entry) -> String)? = nil, panel: Bool = false) {
            guard let first = some.first else { return }
            var notice = Notice(title: title(some.count), text: (text ?? self.text)(first), installation: first.installation, needsPanel: panel)
            if some.count == 1, case .stored(let receipt, _) = first.state { notice.receipt = receipt }
            environment.notify(notice)
        }
        func arrived(_ known: Bool) -> [Entry] {
            changed.filter { if case .stored(_, known) = $0.state { true } else { false } }
        }
        tell(arrived(false), texts.storedNotice)
        tell(arrived(true), texts.knownNotice, text: { texts.storedIn(self.title(of: $0)) })
        tell(changed.filter { if case .waits = $0.state { true } else { false } }, texts.waitingNotice)
        tell(changed.filter { if case .refused = $0.state { true } else { false } }, texts.refusedNotice, panel: true)
    }
}
