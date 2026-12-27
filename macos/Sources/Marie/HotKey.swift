import AppKit
import Carbon.HIToolbox
import MarieCore

/// A shortcut that works in every program. Carbon's hot keys need no permission to watch the keyboard.
@MainActor
enum HotKey {
    private static var action: () -> Void = {}
    private static var key: EventHotKeyRef?
    private static var listens = false

    /// False if macOS does not give the shortcut.
    static func register(_ shortcut: Shortcut, _ action: @escaping () -> Void) -> Bool {
        unregister()
        self.action = action
        if !listens {
            var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            listens = InstallEventHandler(
                GetApplicationEventTarget(),
                { _, _, _ in
                    // Called on the main thread. The action opens a menu, which would hold this handler.
                    MainActor.assumeIsolated { HotKey.soon { HotKey.action() } }
                    return noErr
                }, 1, &event, nil, nil) == noErr
        }
        let id = EventHotKeyID(signature: OSType(0x4D52_4945), id: 1)
        let modifiers = [(Shortcut.Modifiers.control, controlKey), (.option, optionKey), (.shift, shiftKey), (.command, cmdKey)]
            .filter { shortcut.modifiers.contains($0.0) }.reduce(0) { $0 | $1.1 }
        return listens && RegisterEventHotKey(shortcut.keyCode, UInt32(modifiers), id, GetApplicationEventTarget(), 0, &key) == noErr
    }

    static func unregister() {
        if let key { UnregisterEventHotKey(key) }
        key = nil
    }

    /// From a timer: an open menu would hold a block of the main queue, and with it everything else that waits there.
    static func soon(_ action: @escaping @MainActor () -> Void) {
        Timer.scheduledTimer(withTimeInterval: 0, repeats: false) { _ in MainActor.assumeIsolated { action() } }
    }
}
