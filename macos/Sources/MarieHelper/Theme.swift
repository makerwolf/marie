import AppKit
import SwiftUI

/// MARIE's own colours (packages/shared-ui/tokens.css), light and dark, so the helper looks like the web app.
enum Theme {
    static let bg = color(0xfbfaf8, 0x141311)
    static let surface = color(0xffffff, 0x1c1b19)
    static let sunken = color(0xf3f1ed, 0x100f0e)
    static let hover = color(0xf3f1ed, 0x282623)
    static let pressed = color(0xe8e5df, 0x34322e)
    static let line = color(0xdedbd4, 0x34322e)
    static let text = color(0x1d1c1a, 0xecebe6)
    static let muted = color(0x5a5853, 0xa8a59d)
    static let accent = color(0x2563eb, 0x7ab4ff)
    static let accentHover = color(0x1d4ed8, 0x9cc6ff)
    static let onAccent = color(0xffffff, 0x0b1a33)
    static let accentSoft = color(0xeaf1ff, 0x16294a)
    static let danger = color(0xa8281f, 0xff8a80)
    static let dangerSoft = color(0xfbeceb, 0x3a1d1b)
    static let ok = color(0x1f6b3a, 0x7fd39a)
    static let okSoft = color(0xe8f3ec, 0x17301f)
    static let warn = color(0x7a4b00, 0xf0b95a)
    static let warnSoft = color(0xfbf1dc, 0x382a0e)

    static let radius: CGFloat = 6
    static let radiusLarge: CGFloat = 12

    private static func color(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            let hex = isDark ? dark : light
            return NSColor(
                srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
                blue: CGFloat(hex & 0xff) / 255, alpha: 1)
        })
    }
}

/// The buttons of the panel: quiet until the pointer is on them; one per section may be prominent.
struct PanelButtonStyle: ButtonStyle {
    enum Kind { case quiet, tinted, prominent }
    var kind: Kind = .quiet
    /// A square button that holds a symbol only.
    var square = false

    func makeBody(configuration: Configuration) -> some View {
        Content(configuration: configuration, kind: kind, square: square)
    }

    private struct Content: View {
        let configuration: Configuration
        let kind: Kind
        let square: Bool
        @Environment(\.isEnabled) private var isEnabled
        @State private var hovering = false

        var body: some View {
            configuration.label
                .font(.system(size: 12, weight: .medium))
                .lineLimit(1)
                .foregroundStyle(foreground)
                .padding(.horizontal, square ? 0 : 9)
                .frame(width: square ? 28 : nil, height: 26)
                .background(background, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                .opacity(isEnabled ? 1 : 0.4)
                .onHover { hovering = $0 }
                .animation(.easeOut(duration: 0.12), value: hovering)
        }

        private var foreground: Color {
            switch kind {
            case .quiet: Theme.text
            case .tinted: Theme.accent
            case .prominent: Theme.onAccent
            }
        }

        private var background: Color {
            let active = hovering && isEnabled
            switch kind {
            case .quiet: return configuration.isPressed ? Theme.pressed : active ? Theme.hover : .clear
            case .tinted: return configuration.isPressed || active ? Theme.accentSoft : .clear
            case .prominent: return configuration.isPressed || active ? Theme.accentHover : Theme.accent
            }
        }
    }
}

/// A status as MARIE shows it: never colour alone, always a shape and a word.
struct StatusPill: View {
    enum Kind { case running, stopped, working, idle }
    let kind: Kind
    let word: String

    var body: some View {
        HStack(spacing: 5) {
            shape.frame(width: 7, height: 7)
            Text(word).font(.system(size: 11, weight: .medium))
        }
        .foregroundStyle(foreground)
        .padding(.horizontal, 8)
        .frame(height: 20)
        .background(background, in: Capsule())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var shape: some View {
        switch kind {
        case .running: Circle()
        case .stopped: Circle().strokeBorder(lineWidth: 1.5)
        case .working: Circle().trim(from: 0, to: 0.5).rotation(.degrees(-90))
        case .idle: Capsule().frame(height: 1.5)
        }
    }

    private var foreground: Color {
        switch kind {
        case .running: Theme.ok
        case .working: Theme.warn
        case .stopped, .idle: Theme.muted
        }
    }

    private var background: Color {
        switch kind {
        case .running: Theme.okSoft
        case .working: Theme.warnSoft
        case .stopped, .idle: Theme.sunken
        }
    }
}

/// MARIE's mark (packages/web/public/mark.svg): the M over a line, white on the accent colour.
struct MarieMark: View {
    var body: some View {
        GeometryReader { proxy in
            let unit = min(proxy.size.width, proxy.size.height) / 64
            ZStack {
                RoundedRectangle(cornerRadius: 14 * unit, style: .continuous).fill(Theme.accent)
                MarkShape.letter(unit: unit)
                    .stroke(Theme.onAccent, style: StrokeStyle(lineWidth: 6 * unit, lineCap: .round, lineJoin: .round))
                MarkShape.line(unit: unit)
                    .stroke(Theme.onAccent.opacity(0.7), style: StrokeStyle(lineWidth: 3 * unit, lineCap: .round))
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

/// The two strokes of the mark, in its 64-unit square.
enum MarkShape {
    static let letterPoints: [CGPoint] = [
        CGPoint(x: 17, y: 42), CGPoint(x: 17, y: 17), CGPoint(x: 32, y: 34), CGPoint(x: 47, y: 17), CGPoint(x: 47, y: 42),
    ]
    static let linePoints: [CGPoint] = [CGPoint(x: 17, y: 51), CGPoint(x: 47, y: 51)]

    static func letter(unit: CGFloat) -> Path { path(letterPoints, unit: unit) }
    static func line(unit: CGFloat) -> Path { path(linePoints, unit: unit) }

    private static func path(_ points: [CGPoint], unit: CGFloat) -> Path {
        var path = Path()
        path.addLines(points.map { CGPoint(x: $0.x * unit, y: $0.y * unit) })
        return path
    }
}
