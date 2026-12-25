import AppKit
import MarieCore
import SwiftUI

/// The symbol in the menu bar and the panel below it.
///
/// Not SwiftUI's `MenuBarExtra`: its button has no action a press through the accessibility interface could start, and that is how
/// menu bar managers such as Thaw open a hidden symbol (VoiceOver presses the same way).
@MainActor
final class StatusItemController: NSObject {
    private let model: AppModel
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private var panel: MenuPanel?
    private var outsideClicks: Any?
    private var openedAt = Date.distantPast

    init(model: AppModel) {
        self.model = model
        super.init()
        if let button = item.button {
            button.target = self
            button.action = #selector(pressed)
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
            button.setAccessibilityLabel("MARIE")
            // Menu bar managers know the symbol by this identifier, the name of the app's predecessor: a change drops it out
            // of the person's groups.
            button.setAccessibilityIdentifier("MARIE Helper")
        }
        showState()
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(otherAppActivated), name: NSWorkspace.didActivateApplicationNotification, object: nil)
    }

    /// Draws the symbol for the present state, and again whenever that changes.
    private func showState() {
        withObservationTracking {
            item.button?.image = MenuBarIcon.image(busy: model.anyBusy)
        } onChange: { [weak self] in
            Task { @MainActor in self?.showState() }
        }
    }

    // MARK: Presses

    @objc private func pressed() {
        // A press through the accessibility interface comes without a mouse event of its own and means the panel.
        if let event = NSApp.currentEvent, event.type == .rightMouseUp {
            closePanel()
            showMenu()
        } else if panel == nil {
            openPanel()
        } else {
            closePanel()
        }
    }

    private func showMenu() {
        let menu = NSMenu()
        for (title, action) in [
            (model.texts.openMarie, #selector(openMarie)), (model.texts.settingsMenu, #selector(openSettings)), (nil, nil),
            (model.texts.quit, #selector(quit)),
        ] as [(String?, Selector?)] {
            guard let title else {
                menu.addItem(.separator())
                continue
            }
            menu.addItem(withTitle: title, action: action, keyEquivalent: "").target = self
        }
        menu.popUp(positioning: nil, at: anchor().point, in: nil)
    }

    @objc private func openMarie() { model.showStart() }
    @objc private func openSettings() { model.showSettings() }
    @objc private func quit() { NSApp.terminate(nil) }

    // MARK: Panel

    private func openPanel() {
        guard panel == nil else { return }
        model.refreshHealth()
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        let content = PanelView(model: model).clipShape(shape).overlay(shape.strokeBorder(Theme.line))
        let panel = MenuPanel(content: AnyView(content), anchor: anchor())
        panel.onCancel = { [weak self] in self?.closePanel() }
        self.panel = panel
        openedAt = Date()
        item.button?.highlight(true)
        panel.makeKeyAndOrderFront(nil)
        panel.orderFrontRegardless()
        // Clicks in this app do not come here, so the symbol itself still toggles.
        outsideClicks = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            MainActor.assumeIsolated { self?.closePanel() }
        }
    }

    func closePanel() {
        if let outsideClicks { NSEvent.removeMonitor(outsideClicks) }
        outsideClicks = nil
        item.button?.highlight(false)
        panel?.orderOut(nil)
        panel = nil
    }

    @objc private func otherAppActivated(_ note: Notification) {
        let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        // A menu bar manager may hand the focus back right after its press.
        guard app != .current, Date().timeIntervalSince(openedAt) > 0.7 else { return }
        closePanel()
    }

    /// Below the symbol; at the pointer when the symbol is not drawn, as while a menu bar manager hides it.
    private func anchor() -> PanelAnchor {
        if let window = item.button?.window, window.frame.height > 0,
           let screen = NSScreen.screens.first(where: { $0.frame.contains(CGPoint(x: window.frame.midX, y: window.frame.midY)) }),
           window.frame.minY >= screen.visibleFrame.maxY - 2
        {
            return PanelAnchor(point: CGPoint(x: window.frame.minX, y: window.frame.minY - 5), visible: screen.visibleFrame)
        }
        let pointer = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { NSMouseInRect(pointer, $0.frame, false) } ?? NSScreen.main
        let visible = screen?.visibleFrame ?? .zero
        return PanelAnchor(point: CGPoint(x: pointer.x, y: min(pointer.y - 14, visible.maxY - 5)), visible: visible)
    }
}

/// The upper left corner a panel wants, and the area it has to stay in.
struct PanelAnchor {
    let point: CGPoint
    let visible: CGRect

    func origin(for size: CGSize) -> CGPoint {
        CGPoint(
            x: max(visible.minX + 8, min(point.x, visible.maxX - size.width - 8)),
            y: max(visible.minY + 8, point.y - size.height))
    }
}

/// A borderless window at the level of menus that takes the keyboard without bringing the app to the front.
private final class MenuPanel: NSPanel {
    var onCancel: (() -> Void)?
    private let host: NSHostingView<AnyView>
    private let anchor: PanelAnchor

    init(content: AnyView, anchor: PanelAnchor) {
        host = NSHostingView(rootView: content)
        self.anchor = anchor
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        level = .popUpMenu
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        title = "MARIE"
        contentView = host
        fit()
        // The panel grows and shrinks with a running or failed command; its upper edge stays.
        host.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(fit), name: NSView.frameDidChangeNotification, object: host)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { onCancel?() }

    @objc private func fit() {
        let size = host.fittingSize
        let wanted = NSRect(origin: anchor.origin(for: size), size: size)
        guard frame != wanted else { return }
        setFrame(wanted, display: true)
        invalidateShadow()
    }
}
