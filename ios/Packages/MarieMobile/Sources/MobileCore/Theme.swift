import SwiftUI

/// MARIE's own colours (packages/shared-ui/tokens.css), light and dark, as in the app for the Mac.
public enum Theme {
    public static let bg = color(0xfbfaf8, 0x141311)
    public static let surface = color(0xffffff, 0x1c1b19)
    public static let sunken = color(0xf3f1ed, 0x100f0e)
    public static let line = color(0xdedbd4, 0x34322e)
    public static let text = color(0x1d1c1a, 0xecebe6)
    public static let muted = color(0x5a5853, 0xa8a59d)
    public static let accent = color(0x2563eb, 0x7ab4ff)
    public static let onAccent = color(0xffffff, 0x0b1a33)
    public static let accentSoft = color(0xeaf1ff, 0x16294a)
    public static let danger = color(0xa8281f, 0xff8a80)
    public static let ok = color(0x1f6b3a, 0x7fd39a)
    public static let warn = color(0x7a4b00, 0xf0b95a)
    public static let warnSoft = color(0xfbf1dc, 0x382a0e)

    private static func color(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
                blue: CGFloat(hex & 0xff) / 255, alpha: 1)
        })
    }
}

/// The one button of a screen that matters most, as wide as its place.
public struct ProminentButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(Theme.onAccent)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(Theme.accent, in: Capsule())
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.4)
    }
}

/// The other choice beside it.
public struct SecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(Theme.accent)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(Theme.accentSoft, in: Capsule())
            .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
    }
}
