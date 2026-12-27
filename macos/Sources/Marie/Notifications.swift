import AppKit
import MarieCore
import UserNotifications

/// The notifications of macOS. The first one asks for the permission; without it the panel says the same.
@MainActor
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    var opened: (_ installation: UUID?, _ receipt: String?, _ needsPanel: Bool) -> Void = { _, _, _ in }

    /// Before the app has started: a click may be what started it.
    func start() { UNUserNotificationCenter.current().delegate = self }

    func show(_ notice: Handover.Notice) {
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.text
        var info: [String: Any] = ["panel": notice.needsPanel]
        info["installation"] = notice.installation?.uuidString
        info["receipt"] = notice.receipt
        content.userInfo = info
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        Task {
            let center = UNUserNotificationCenter.current()
            guard (try? await center.requestAuthorization(options: [.alert])) == true else { return }
            try? await center.add(request)
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions { [.banner, .list] }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let info = response.notification.request.content.userInfo
        let installation = (info["installation"] as? String).flatMap(UUID.init)
        let receipt = info["receipt"] as? String
        let panel = info["panel"] as? Bool ?? false
        await MainActor.run { opened(installation, receipt, panel) }
    }
}
