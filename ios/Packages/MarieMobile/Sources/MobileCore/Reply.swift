import Foundation

/// The answer to a question on the screen, given exactly once: the first counts, and if the question goes away without one, or
/// never came up, the last to let go of the reply answers with `otherwise`. So only what the person can press may hold it.
@MainActor
public final class Reply<Value: Sendable> {
    private var waiting: CheckedContinuation<Value, Never>?
    private let otherwise: Value

    private init(_ waiting: CheckedContinuation<Value, Never>, otherwise: Value) {
        self.waiting = waiting
        self.otherwise = otherwise
    }

    public static func wait(otherwise: Value, _ ask: (Reply) -> Void) async -> Value {
        await withCheckedContinuation { ask(Reply($0, otherwise: otherwise)) }
    }

    public func give(_ value: Value) {
        waiting?.resume(returning: value)
        waiting = nil
    }

    deinit { waiting?.resume(returning: otherwise) }
}
