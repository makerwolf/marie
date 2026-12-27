import AppKit
import os
import UniformTypeIdentifiers

/// Kinds of files and numbers of errors only: nothing about the document. `NSLog` would be blacked out.
private let log = Logger(subsystem: "io.github.makerwolf.marie.share", category: "share")

/// "MARIE" in the share menu: copies each file into the outbox it has in common with the app, and starts the app if it does
/// not run. It shows nothing and asks nothing; what becomes of a file, the app says. Built by build-app.sh, not by SwiftPM,
/// together with the files of Sources/MarieCore named there.
@objc(ShareViewController)
final class ShareViewController: NSViewController {
    override func loadView() {
        view = NSView(frame: NSRect(x: 0, y: 0, width: 1, height: 1))
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        guard let outbox = Outbox.shared() else {
            extensionContext?.cancelRequest(withError: CocoaError(.fileNoSuchFile))
            return
        }
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        let all = DispatchGroup()
        for provider in providers {
            all.enter()
            Self.take(provider, into: outbox) { all.leave() }
        }
        all.notify(queue: .main) { [weak self] in
            MainActor.assumeIsolated { self?.finish() }
        }
    }

    /// A file by its address, which has its true name; else its content, in the kind a receipt can have.
    nonisolated private static func take(_ provider: NSItemProvider, into outbox: Outbox, done: @escaping @Sendable () -> Void) {
        // Documented as safe to use from any thread, but not marked so.
        nonisolated(unsafe) let provider = provider
        let kinds = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        let content = [UTType.pdf, .image, .xml].lazy.compactMap { wanted in kinds.first { $0.conforms(to: wanted) } }.first
        let giveUp: @Sendable () -> Void = {
            log.error("nothing readable, offered: \(kinds.map(\.identifier).joined(separator: ", "), privacy: .public)")
            try? outbox.addUnreadable()
            done()
        }
        let suggested = provider.suggestedName
        // What an app hands over from its memory: an address, the bytes or a picture.
        let add: @Sendable (Any?, UTType) -> Bool = { item, kind in
            if let url = item as? URL { return (try? outbox.add(copyOf: url)) != nil }
            let (data, type) = (item as? NSImage).map { ($0.tiffRepresentation, UTType.tiff) } ?? (item as? Data, kind)
            guard let data else { return false }
            let name = "\(suggested ?? "MARIE").\(type.preferredFilenameExtension ?? "dat")"
            return (try? outbox.add(data, name: name)) != nil
        }
        let takeContent: @Sendable () -> Void = {
            guard let content else { return giveUp() }
            let takeItem: @Sendable () -> Void = {
                provider.loadItem(forTypeIdentifier: content.identifier) { item, _ in
                    if add(item, content) { done() } else { giveUp() }
                }
            }
            // "A picture" without a format is an object in memory; as a file it would be an archive nobody can read.
            if content == .image {
                _ = provider.loadObject(ofClass: NSImage.self) { image, _ in
                    if add(image, content) { done() } else { takeItem() }
                }
                return
            }
            _ = provider.loadFileRepresentation(forTypeIdentifier: content.identifier) { url, _ in
                // The file is gone when this block returns.
                if let url, (try? outbox.add(copyOf: url)) != nil { done() } else { takeItem() }
            }
        }
        guard provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) else { return takeContent() }
        _ = provider.loadObject(ofClass: URL.self) { url, _ in
            guard let url, url.isFileURL else { return takeContent() }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if (try? outbox.add(copyOf: url)) != nil { done() } else { takeContent() }
        }
    }

    private func finish() {
        let complete: @Sendable () -> Void = {
            Task { @MainActor in self.extensionContext?.completeRequest(returningItems: nil) }
        }
        // MARIE.app/Contents/PlugIns/MarieShare.appex
        let app = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        // Not from the app's bundle: the sandbox does not let the extension read it.
        let id = String((Bundle.main.bundleIdentifier ?? "").dropLast(".share".count))
        guard NSRunningApplication.runningApplications(withBundleIdentifier: id).isEmpty else { return complete() }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        NSWorkspace.shared.openApplication(at: app, configuration: configuration) { _, error in
            // The file waits in the outbox until the person starts the app.
            if let error { log.error("the app was not started: \((error as NSError).code)") }
            complete()
        }
    }
}
