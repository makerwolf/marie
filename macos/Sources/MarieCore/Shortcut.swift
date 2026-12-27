/// A shortcut the person chose for the whole Mac.
public struct Shortcut: Codable, Equatable, Sendable {
    public struct Modifiers: OptionSet, Codable, Equatable, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }

        public static let control = Modifiers(rawValue: 1)
        public static let option = Modifiers(rawValue: 2)
        public static let shift = Modifiers(rawValue: 4)
        public static let command = Modifiers(rawValue: 8)
    }

    /// The place of the key, not its letter.
    public let keyCode: UInt32
    public let modifiers: Modifiers
    /// The key as it was labelled when it was pressed.
    public let key: String

    /// Nil without ⌃ or ⌘ (⌥ and ⇧ alone type characters), with one modifier only (⌘C would be lost to every program), and for a key without a letter, digit or sign.
    public init?(keyCode: UInt32, modifiers: Modifiers, characters: String) {
        guard !modifiers.isDisjoint(with: [.control, .command]), modifiers.rawValue.nonzeroBitCount > 1, characters.count == 1, let sign = characters.unicodeScalars.first,
              !sign.properties.isWhitespace, sign.value > 0x20, sign.value != 0x7F, !(0xE000...0xF8FF).contains(sign.value)
        else { return nil }
        self.keyCode = keyCode
        self.modifiers = modifiers
        key = characters.uppercased()
    }

    /// In the order of the menus of macOS.
    public var label: String {
        [(Modifiers.control, "⌃"), (.option, "⌥"), (.shift, "⇧"), (.command, "⌘")]
            .filter { modifiers.contains($0.0) }.map(\.1).joined() + key
    }
}
