import Foundation
import GhosttyTerminal
import KliCore

@MainActor
final class GhosttySessionPool: ObservableObject {
    struct Entry: Identifiable {
        let id: String
        let instanceId = UUID()
        let state: TerminalViewState
        var lastUsedAt: Date
    }

    @Published private(set) var entries: [Entry] = []
    private let maxWarmSurfaces = 3
    private let tmuxPath = KliTerminalTheme.resolveTmuxPath()

    func activate(session: KliSession, fontSize: Float = 12) {
        let now = Date()

        if let idx = entries.firstIndex(where: { $0.id == session.tmuxName }) {
            entries[idx].lastUsedAt = now
        } else {
            // Evict least-recently-used hidden surface if pool is full
            if entries.count >= maxWarmSurfaces,
               let lruIdx = entries.enumerated()
                .filter({ $0.element.id != session.tmuxName })
                .min(by: { $0.element.lastUsedAt < $1.element.lastUsedAt })?.offset
            {
                entries.remove(at: lruIdx)
            }

            let state = TerminalViewState(controller: TerminalController.shared)
            let cwd = session.currentPath ?? session.projectPath ?? NSHomeDirectory()
            state.configuration = TerminalSurfaceOptions(
                backend: .exec,
                fontSize: fontSize,
                workingDirectory: cwd,
                envVars: [
                    "TERM": "xterm-256color",
                    "COLORTERM": "truecolor",
                    "LANG": "en_US.UTF-8",
                    "LC_ALL": "en_US.UTF-8",
                ],
                command: "\(tmuxPath) attach-session -t \(session.tmuxName)",
                waitAfterCommand: false,
                context: .window,
                resizeThrottleMilliseconds: 16
            )
            entries.append(Entry(id: session.tmuxName, state: state, lastUsedAt: now))
        }

        // Pause GPU rendering / display links on hidden surfaces; focus the active one
        for entry in entries {
            let isActive = entry.id == session.tmuxName
            entry.state.isSurfaceVisible = isActive
            if isActive {
                entry.state.requestFocus()
            }
        }
    }

    func updateFontSize(_ fontSize: Float) {
        for entry in entries {
            var next = entry.state.configuration
            next.fontSize = fontSize
            entry.state.configuration = next
        }
    }

    func prune(liveSessionNames: Set<String>) {
        entries.removeAll { !liveSessionNames.contains($0.id) }
    }

    func evict(_ tmuxName: String) {
        entries.removeAll { $0.id == tmuxName }
    }

    @discardableResult
    func paste(text: String, to tmuxName: String) -> Bool {
        guard let entry = entries.first(where: { $0.id == tmuxName }) else { return false }
        return entry.state.paste(text: text)
    }

    @discardableResult
    func sendEnter(to tmuxName: String) -> Bool {
        guard let entry = entries.first(where: { $0.id == tmuxName }) else { return false }
        return entry.state.sendKey(.enter)
    }

    @discardableResult
    func sendShiftEnter(to tmuxName: String) -> Bool {
        guard let entry = entries.first(where: { $0.id == tmuxName }) else { return false }
        if entry.state.performBindingAction("text:\\x1b\\r") {
            return true
        }
        return entry.state.sendKey(.enter, modifiers: [.alt])
    }
}
