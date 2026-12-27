import Foundation
import MarieCore
import Testing

@Test func aShortcutNeedsTwoModifiersAndASign() throws {
    let scan = try #require(Shortcut(keyCode: 1, modifiers: [.command, .control, .option], characters: "s"))
    #expect(scan.label == "⌃⌥⌘S")
    #expect(Shortcut(keyCode: 1, modifiers: [.option, .shift], characters: "s") == nil)
    #expect(Shortcut(keyCode: 8, modifiers: .command, characters: "c") == nil)
    // Tab, Return, Delete, an arrow key, a dead key
    for characters in ["\t", "\r", "\u{7F}", "\u{F700}", ""] {
        #expect(Shortcut(keyCode: 1, modifiers: [.control, .command], characters: characters) == nil)
    }
}

@Test func theShortcutIsKeptAndNoneIsSetAtFirst() throws {
    let name = NSTemporaryDirectory() + "marie-shortcut-" + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer {
        defaults.removePersistentDomain(forName: name)
        try? FileManager.default.removeItem(atPath: name + ".plist")
    }
    var settings = AppSettings.load(from: defaults)
    #expect(settings.scanShortcut == nil)
    settings.scanShortcut = Shortcut(keyCode: 1, modifiers: [.command, .shift], characters: "ö")
    settings.save(to: defaults)
    #expect(AppSettings.load(from: defaults).scanShortcut?.label == "⇧⌘Ö")
    settings.scanShortcut = nil
    settings.save(to: defaults)
    #expect(AppSettings.load(from: defaults).scanShortcut == nil)
}
