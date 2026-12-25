import AppKit
import MarieCore
import Testing
import WebKit

@testable import Marie

@MainActor
func wait(_ seconds: Double = 10, until condition: () -> Bool) async -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while !condition() {
        if Date() > end { return false }
        try? await Task.sleep(for: .milliseconds(20))
    }
    return true
}

@MainActor
func script(_ page: BrowserPage, _ body: String) async throws -> String {
    let value = try await page.webView.evaluateJavaScript("String((() => { \(body) })())")
    return value as? String ?? ""
}

/// Removes a test's cookie store. One that a web view still holds is noted and removed by the next run.
@MainActor
func removeStore(_ id: UUID) async {
    let key = "stores"
    let name = NSHomeDirectory() + "/Library/Preferences/marie-test-stores"
    let notes = UserDefaults(suiteName: name)!
    var left = (notes.stringArray(forKey: key) ?? []).compactMap(UUID.init)
    if !left.contains(id) { left.append(id) }
    defer {
        if notes.stringArray(forKey: key)?.isEmpty != false { removeDomain(name) }
    }
    for other in left {
        for _ in 0..<3 where await WKWebsiteDataStore.allDataStoreIdentifiers.contains(other) {
            try? await WKWebsiteDataStore.remove(forIdentifier: other)
            try? await Task.sleep(for: .milliseconds(100))
        }
        if await !WKWebsiteDataStore.allDataStoreIdentifiers.contains(other) {
            notes.set((notes.stringArray(forKey: key) ?? []).filter { $0 != other.uuidString }, forKey: key)
        } else if !(notes.stringArray(forKey: key) ?? []).contains(other.uuidString) {
            notes.set((notes.stringArray(forKey: key) ?? []) + [other.uuidString], forKey: key)
        }
    }
}

/// A page without a window that has loaded `url`; what it would open outside is only noted.
@MainActor
final class Loaded {
    let page: BrowserPage
    var tabs: [URL] = []
    var external: [URL] = []

    init(_ url: URL, store: WKWebsiteDataStore = .nonPersistent(), downloads: URL = FileManager.default.temporaryDirectory) async {
        page = BrowserPage(home: Origin(url)!, store: store, downloadFolder: downloads, texts: L10n(preferredLanguages: ["de"]))
        page.onNewTab = { [unowned self] in tabs.append($0) }
        page.openExternally = { [unowned self] in external.append($0) }
        page.load(url)
        #expect(await wait(until: { !self.page.webView.isLoading && self.page.webView.url != nil }))
    }
}

/// Preferences in the temporary folder, under a path as their name: by a mere name, macOS leaves a file in
/// Library/Preferences behind, also after the domain is removed.
func scratchDefaults() -> (UserDefaults, () -> Void) {
    let name = NSTemporaryDirectory() + "marie-test-" + UUID().uuidString
    return (UserDefaults(suiteName: name)!, { removeDomain(name) })
}

func removeDomain(_ name: String) {
    UserDefaults.standard.removePersistentDomain(forName: name)
    try? FileManager.default.removeItem(atPath: name + ".plist")
}

/// AppKit stops the main run loop now and then; `NSApplication.run` goes on, but the test runner's loop would end, and with it
/// the process, without a word and with status 0. When the outermost loop ends, another one takes its place.
@MainActor
let keepRunLoopGoing: Void = {
    var depth = 1
    let activities: CFRunLoopActivity = [.entry, .exit]
    let observer = CFRunLoopObserverCreateWithHandler(nil, activities.rawValue, true, 0) { _, activity in
        MainActor.assumeIsolated {
            depth += activity == .entry ? 1 : -1
            guard activity == .exit, depth == 0 else { return }
            depth = 1
            while true { CFRunLoopRun() }
        }
    }
    CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
}()
