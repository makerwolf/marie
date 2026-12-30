import AVFoundation
import MobileCore
import Observation
import PhotosUI
import SwiftUI

/// The way of one receipt: scan, look at it, add pages or save.
@MainActor
@Observable
public final class ScanFlow {
    enum Step: Equatable { case scanner, review }
    enum Alert: Equatable { case notRead, notStored, noCamera }

    public let draft: ScanDraft
    public let sender: Sender
    var step: Step?
    var alert: Alert?
    var choosesPhotos = false
    var isWorking = false

    public init(draft: ScanDraft, sender: Sender) {
        self.draft = draft
        self.sender = sender
        // A receipt that was not saved when the app ended.
        if !draft.pages.isEmpty { step = .review }
    }

    /// The device is unlocked now, so a receipt it kept back can be read.
    public func becameActive() {
        guard draft.pages.isEmpty else { return }
        draft.readAgain()
        if step == nil, !draft.pages.isEmpty { step = .review }
    }

    /// The first page or a further one.
    public func scan() {
        guard DocumentScanner.isAvailable else { return choosesPhotos = true }
        if [.denied, .restricted].contains(AVCaptureDevice.authorizationStatus(for: .video)) { return alert = .noCamera }
        step = .scanner
    }

    func scanned(_ result: DocumentScanner.Result) {
        switch result {
        case .pages(let images): Task { await take(images) }
        case .cancelled: showPages()
        case .failed:
            showPages()
            alert = .notRead
        }
    }

    func picked(_ items: [PhotosPickerItem]) {
        guard !items.isEmpty else { return }
        Task {
            isWorking = true
            var images: [UIImage] = []
            for item in items {
                if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) { images.append(image) }
            }
            isWorking = false
            // None rather than some: a missing page would not be noticed.
            guard images.count == items.count else { return alert = .notRead }
            await take(images)
        }
    }

    func take(_ images: [UIImage]) async {
        isWorking = true
        defer { isWorking = false }
        do { try await draft.add(images) } catch { alert = .notStored }
        showPages()
    }

    private func showPages() { step = draft.pages.isEmpty ? nil : .review }

    func remove(_ page: UUID) {
        draft.remove(page)
        showPages()
    }

    func discard() {
        draft.clear()
        step = nil
    }

    func save(now: Date = Date()) async {
        guard !isWorking, !draft.pages.isEmpty else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try sender.add(try await draft.document(), name: ScanDraft.name(now))
            draft.clear()
            step = nil
        } catch {
            alert = .notStored
        }
    }
}
