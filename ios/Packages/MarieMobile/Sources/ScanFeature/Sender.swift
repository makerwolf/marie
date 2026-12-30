import Foundation
import MobileCore
import Observation
import UIKit

/// Sends what lies in the outbox to the server each receipt was meant for, one after the other. A receipt leaves this iPhone
/// only once the server has it.
@MainActor
@Observable
public final class Sender {
    public enum State: Equatable, Sendable {
        case sending
        case waits(WaitReason)
        case refused(UploadRefusal)
        case stored(receipt: String, known: Bool)
    }

    public struct Entry: Identifiable, Equatable, Sendable {
        public let id: String
        public let name: String
        public var state: State
        /// Still on this iPhone.
        public var file: URL?
    }

    public private(set) var entries: [Entry] = []

    @ObservationIgnored private let outbox: Outbox
    @ObservationIgnored private let server: () -> Server?
    @ObservationIgnored private let cookies: () async -> [HTTPCookie]
    @ObservationIgnored private let retry: Duration
    @ObservationIgnored private var working = false
    @ObservationIgnored private var again = false
    @ObservationIgnored private var retrying: Task<Void, Never>?

    public init(
        outbox: Outbox = .own(), server: @escaping () -> Server?, cookies: @escaping () async -> [HTTPCookie],
        retry: Duration = .seconds(15)
    ) {
        self.outbox = outbox
        self.server = server
        self.cookies = cookies
        self.retry = retry
        // Also what an older version of the app left there stays out of the backup.
        try? outbox.prepare()
    }

    public func add(_ document: Data, name: String) throws {
        try outbox.add(document, name: name, for: server()?.id)
        send()
    }

    /// Sends what is not refused. Called again while it works, it goes round once more.
    public func send() {
        guard !working else { return again = true }
        working = true
        retrying?.cancel()
        // Some time to finish when the person leaves the app right after saving.
        var background = UIBackgroundTaskIdentifier.invalid
        background = UIApplication.shared.beginBackgroundTask(withName: "receipts") {
            UIApplication.shared.endBackgroundTask(background)
            background = .invalid
        }
        Task {
            repeat {
                again = false
                await round()
            } while again
            working = false
            if entries.contains(where: { if case .waits = $0.state { true } else { false } }) { retryLater() }
            if background != .invalid { UIApplication.shared.endBackgroundTask(background) }
        }
    }

    private func retryLater() {
        retrying = Task { [weak self, retry] in
            guard (try? await Task.sleep(for: retry)) != nil else { return }
            self?.send()
        }
    }

    private func round() async {
        var done: Set<String> = []
        while let item = outbox.items().first(where: { !done.contains($0.id) && !isSettled($0.id) }) {
            done.insert(item.id)
            // What waits keeps its reason in sight while it is tried again.
            if !entries.contains(where: { $0.id == item.id }) {
                put(Entry(id: item.id, name: item.name, state: .sending, file: item.file))
            }
            let outcome = await deliver(item)
            var entry = Entry(id: item.id, name: item.name, state: .sending, file: item.file)
            switch outcome {
            case .stored(let receipt, let known):
                outbox.remove(item.id)
                entry.state = .stored(receipt: receipt, known: known)
                entry.file = nil
            case .waits(let reason): entry.state = .waits(reason)
            case .refused(let refusal): entry.state = .refused(refusal)
            }
            // Discarded meanwhile.
            if entries.contains(where: { $0.id == item.id }) { put(entry) }
        }
        let left = Set(outbox.items().map(\.id))
        entries.removeAll { entry in
            if case .stored = entry.state { false } else { !left.contains(entry.id) }
        }
    }

    private func deliver(_ item: Outbox.Item) async -> UploadOutcome {
        guard let server = server(), let home = server.home else { return .waits(.noInstallation) }
        // Never to another server than the one it was meant for.
        guard item.target == nil || item.target == server.id else { return .waits(.installationGone) }
        return await ReceiptUpload.deliver(item, to: home, cookies: await cookies())
    }

    private func isSettled(_ id: String) -> Bool {
        switch entries.first(where: { $0.id == id })?.state {
        case .refused, .stored: true
        default: false
        }
    }

    private func put(_ entry: Entry) {
        if let index = entries.firstIndex(where: { $0.id == entry.id }) { entries[index] = entry } else { entries.append(entry) }
        // The last few that arrived are enough.
        let old = Set(entries.filter { if case .stored = $0.state { true } else { false } }.dropLast(3).map(\.id))
        entries.removeAll { old.contains($0.id) }
    }

    // MARK: The person's choices

    public func tryAgain(_ id: String) {
        entries.removeAll { $0.id == id }
        send()
    }

    /// The person gives a scan for an old server to the present one.
    public func sendHere(_ id: String) {
        guard let server = server() else { return }
        outbox.retarget(id, to: server.id)
        tryAgain(id)
    }

    /// For good: iOS has no Trash. The screen asks before.
    public func discard(_ id: String) {
        entries.removeAll { $0.id == id }
        outbox.remove(id)
    }
}
