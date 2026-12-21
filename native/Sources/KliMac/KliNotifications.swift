import AppKit
import Foundation
import KliCore
import UserNotifications

@MainActor
final class KliNotificationManager: NSObject, UNUserNotificationCenterDelegate {
    static let shared = KliNotificationManager()

    private var onSelectSession: ((String) -> Void)?
    private var lastNotifiedAt: [String: Date] = [:]

    /// `UNUserNotificationCenter.current()` asserts and crashes on bare SwiftPM executables
    /// without a bundle identifier, so we guard all UNUserNotificationCenter access.
    private var canUseUserNotifications: Bool {
        Bundle.main.bundleIdentifier != nil
    }

    func configure(onSelectSession: @escaping (String) -> Void) {
        self.onSelectSession = onSelectSession
        guard canUseUserNotifications else { return }
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    func handleEvent(_ ev: KliEventEnvelope) {
        let enabled = UserDefaults.standard.object(forKey: "kli-notifications-enabled") as? Bool ?? true
        guard enabled else { return }

        let key = "\(ev.type)-\(ev.tmuxName ?? "global")"
        if let prev = lastNotifiedAt[key], Date().timeIntervalSince(prev) < 20 {
            return
        }
        lastNotifiedAt[key] = Date()

        let title: String
        let body: String

        switch ev.type {
        case "session-attention":
            title = "Worker needs input: \(ev.label ?? ev.tmuxName ?? "Worker")"
            body = ev.snippet ?? "Waiting for your response"
        case "github-ci-event":
            title = ev.title ?? "GitHub CI Update"
            body = ev.summary ?? ev.message ?? ev.projectName ?? ""
        case "dev-server-error":
            title = "Dev Server Error\(ev.projectName.map { " — \($0)" } ?? "")"
            body = ev.summary ?? ev.message ?? "Check dev server logs"
        case "autocompact-fired":
            let pct = ev.contextPct.map { "\(Int($0))%" } ?? ""
            title = "Auto-Compact Triggered"
            body = "\(ev.label ?? ev.tmuxName ?? "Worker") compacted \(pct)"
        default:
            return
        }

        if canUseUserNotifications {
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            if let tmux = ev.tmuxName {
                content.userInfo = ["tmuxName": tmux]
            }
            let req = UNNotificationRequest(
                identifier: "\(key)-\(UUID().uuidString)",
                content: content,
                trigger: nil
            )
            UNUserNotificationCenter.current().add(req)
        } else {
            // Bare binary fallback: play subtle alert if app is not focused
            if !NSApplication.shared.isActive {
                NSSound(named: "Glass")?.play()
            }
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let tmuxName = response.notification.request.content.userInfo["tmuxName"] as? String
        Task { @MainActor in
            NSApplication.shared.activate(ignoringOtherApps: true)
            if let tmuxName {
                self.onSelectSession?(tmuxName)
            }
        }
        completionHandler()
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }
}
