import Foundation

/// Asking pages for unsaved input before they go.
@MainActor
public enum Closing {
    /// All pages are asked at once, so that silent ones cost one wait and not one each. Then one question per page that holds
    /// something; the first "no" ends it.
    public static func mayClose<Page: Sendable>(
        _ pages: [Page], holdsInput: @escaping @MainActor (Page) async -> Bool, confirm: @MainActor (Page) async -> Bool
    ) async -> Bool {
        let asked = pages.map { page in (page, Task { await holdsInput(page) }) }
        for (page, holds) in asked where await holds.value {
            if !(await confirm(page)) { return false }
        }
        return true
    }

    /// The answer of `ask`, or `otherwise` when none comes in time.
    public static func answer(
        within limit: Duration, otherwise: Bool, _ ask: (@escaping @MainActor (Bool) -> Void) -> Void
    ) async -> Bool {
        await withCheckedContinuation { continuation in
            var waiting: CheckedContinuation<Bool, Never>? = continuation
            let reply: @MainActor (Bool) -> Void = { value in
                waiting?.resume(returning: value)
                waiting = nil
            }
            ask(reply)
            Task {
                try? await Task.sleep(for: limit)
                reply(otherwise)
            }
        }
    }
}
