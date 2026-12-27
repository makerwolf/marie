import AppKit
import MarieCore
import UniformTypeIdentifiers
import WebKit

/// Scanning with the iPhone, by Apple's Continuity Camera: a menu entry of AppKit lists the devices, and what they send is
/// handed to whoever says it takes pictures or PDF.
///
/// AppKit fills and enables only the entry in the app's menu "Ablage"; any other one with the same identifier stays grey
/// (measured, ADR-0072, slice 0). The other places therefore borrow that entry while their menu is open.
@MainActor
final class PhoneScan: NSObject {
    /// Takes what a device sends for one installation; nil is the standard at the time it is sent on.
    @MainActor
    final class Receiver: NSObject, @preconcurrency NSServicesMenuRequestor {
        let installation: UUID?
        private unowned let scan: PhoneScan

        init(_ installation: UUID?, scan: PhoneScan) {
            self.installation = installation
            self.scan = scan
        }

        func writeSelection(to pboard: NSPasteboard, types: [NSPasteboard.PasteboardType]) -> Bool { false }
        func readSelection(from pboard: NSPasteboard) -> Bool { scan.take(pboard, for: installation) }
    }

    private let texts: L10n
    private let title: (UUID?) -> String?
    private let store: (Data, String, UUID?) throws -> Void
    private let lost: () -> Void
    /// Kept: nobody promises that AppKit does until the device is done.
    private var receivers: [UUID?: Receiver] = [:]
    /// Where the menu that is open, or the last one something was chosen in, sends to. It goes before the window in front, which
    /// AppKit asks: the panel and the shortcut mean the standard also over a window.
    private var chosen: (installation: UUID?, isOpen: Bool)?

    init(
        texts: L10n, title: @escaping (UUID?) -> String?, store: @escaping (Data, String, UUID?) throws -> Void,
        lost: @escaping () -> Void
    ) {
        self.texts = texts
        self.title = title
        self.store = store
        self.lost = lost
        super.init()
        NotificationCenter.default.addObserver(
            self, selector: #selector(menuOpened), name: NSMenu.didBeginTrackingNotification, object: nil)
    }

    static func menuItem(_ texts: L10n) -> NSMenuItem {
        let item = NSMenuItem(title: texts.importFromPhone, action: nil, keyEquivalent: "")
        item.identifier = NSMenuItem.importFromDeviceIdentifier
        return item
    }

    /// The menu bar's own entry goes to the window in front again.
    @objc private func menuOpened(_ note: Notification) {
        if note.object as? NSMenu === NSApp.mainMenu, chosen?.isOpen != true { chosen = nil }
    }

    // MARK: Who takes it

    static func takes(_ type: NSPasteboard.PasteboardType) -> Bool {
        type == .pdf || NSImage.imageTypes.contains(type.rawValue)
    }

    /// What AppKit gets when it asks along the responders; nil for everything but an import.
    func receiver(
        send: NSPasteboard.PasteboardType?, returning: NSPasteboard.PasteboardType?, for installation: UUID?
    ) -> Receiver? {
        guard send?.rawValue.isEmpty ?? true, let returning, Self.takes(returning) else { return nil }
        let target = chosen.map(\.installation) ?? installation
        if let known = receivers[target] { return known }
        let made = Receiver(target, scan: self)
        receivers[target] = made
        return made
    }

    // MARK: The menu

    func popUpSoon(at point: NSPoint) { HotKey.soon { self.popUp(for: nil, at: point) } }

    /// `view` nil: `point` is a place on the screen, by default the pointer's.
    func popUp(for installation: UUID?, at point: NSPoint? = nil, in view: NSView? = nil) {
        let id = NSMenuItem.importFromDeviceIdentifier
        guard let home = NSApp.mainMenu?.items.compactMap(\.submenu).first(where: { $0.items.contains { $0.identifier == id } }),
              let index = home.items.firstIndex(where: { $0.identifier == id })
        else { return }
        let item = home.items[index]
        let menu = NSMenu()
        home.removeItem(item)
        menu.addItem(item)
        menu.addItem(.separator())
        for line in [title(installation).map(texts.scanGoesTo), texts.scanConditions].compactMap({ $0 }) {
            menu.addItem(withTitle: line, action: nil, keyEquivalent: "").isEnabled = false
        }
        chosen = (installation, true)
        let picked = menu.popUp(positioning: nil, at: point ?? NSEvent.mouseLocation, in: view)
        chosen = picked ? (installation, false) : nil
        menu.removeItem(item)
        home.insertItem(item, at: index)
    }

    // MARK: What arrives

    func take(_ pasteboard: NSPasteboard, for installation: UUID?, now: Date = Date()) -> Bool {
        chosen = nil
        var files = (pasteboard.pasteboardItems ?? []).compactMap(Self.content)
        // Not every source fills the items.
        if files.isEmpty, let data = NSImage(pasteboard: pasteboard)?.tiffRepresentation { files = [(data, "tiff")] }
        let name = Self.name(now)
        var stored = 0
        for (number, file) in files.enumerated() {
            let whole = files.count == 1 ? name : "\(name) (\(number + 1))"
            if (try? store(file.0, "\(whole).\(file.1)", installation)) != nil { stored += 1 }
        }
        // Nothing else holds the scan, so a failure must not pass in silence.
        if files.isEmpty || stored < files.count { HotKey.soon { self.lost() } }
        return stored > 0
    }

    /// The bytes as they came; `UploadFile` turns what the server does not take into a JPEG.
    private static func content(_ item: NSPasteboardItem) -> (Data, String)? {
        let best = [UTType.pdf, .jpeg, .heic, .png].map { NSPasteboard.PasteboardType($0.identifier) }
        for type in best + item.types where takes(type) {
            if let data = item.data(forType: type), !data.isEmpty {
                return (data, UTType(type.rawValue)?.preferredFilenameExtension ?? "tiff")
            }
        }
        return nil
    }

    static func name(_ date: Date, in zone: TimeZone = .current) -> String {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = zone
        format.dateFormat = "yyyy-MM-dd HH.mm.ss"
        return "Scan \(format.string(from: date))"
    }
}

/// Asks the window before the page: a field of the page that takes pictures would put the scan into the page.
final class MarieWebView: WKWebView {
    override func validRequestor(
        forSendType sendType: NSPasteboard.PasteboardType?, returnType: NSPasteboard.PasteboardType?
    ) -> Any? {
        if sendType?.rawValue.isEmpty ?? true, let returnType, PhoneScan.takes(returnType),
           let receiver = window?.validRequestor(forSendType: sendType, returnType: returnType)
        {
            return receiver
        }
        return super.validRequestor(forSendType: sendType, returnType: returnType)
    }
}
