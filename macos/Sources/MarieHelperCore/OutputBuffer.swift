import Foundation

/// The last lines of a command's output. Takes bytes as they arrive: colour codes are dropped, a carriage
/// return overwrites the line (progress displays), and a character split between two chunks is kept whole.
public struct OutputBuffer: Sendable {
    public static let defaultLimit = 5000

    private let limit: Int
    private var lines: [String] = []
    private var current = ""
    private var pending: [UInt8] = []

    public init(limit: Int = OutputBuffer.defaultLimit) { self.limit = limit }

    public var text: String {
        current.isEmpty ? lines.joined(separator: "\n") : (lines + [current]).joined(separator: "\n")
    }

    /// Only whole lines are decoded, so no character or escape sequence is ever cut.
    public mutating func append(_ data: Data) {
        pending.append(contentsOf: data)
        while let end = pending.firstIndex(of: UInt8(ascii: "\n")) {
            take(decode(pending[..<end]))
            pending.removeSubrange(...end)
        }
        // A very long line without an end is cut rather than held for ever.
        if pending.count > 65_536 {
            take(decode(pending[...]))
            pending.removeAll()
        }
        current = pending.isEmpty ? "" : decode(pending[...])
    }

    /// A line of the helper itself; an unfinished line of the command is closed first.
    public mutating func appendLine(_ line: String) {
        if !pending.isEmpty {
            take(decode(pending[...]))
            pending.removeAll()
            current = ""
        }
        take(line)
    }

    private mutating func take(_ line: String) {
        lines.append(line)
        if lines.count > limit { lines.removeFirst(lines.count - limit) }
    }

    private func decode(_ bytes: ArraySlice<UInt8>) -> String {
        var text = String(decoding: bytes, as: UTF8.self)
            .replacing(/\u{1B}\[[0-9;?]*[ -\/]*[@-~]/, with: "")
        // "\r\n" is one Character in Swift, so work on the scalars.
        while text.unicodeScalars.last == "\r" { text.unicodeScalars.removeLast() }
        if let last = text.unicodeScalars.lastIndex(of: "\r") {
            text = String(text.unicodeScalars[text.unicodeScalars.index(after: last)...])
        }
        return text
    }
}
