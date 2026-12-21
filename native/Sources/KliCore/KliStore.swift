import Foundation
import Observation

@MainActor
@Observable
public final class KliStore {
    public private(set) var projects: [KliProject] = []
    public private(set) var sessions: [KliSession] = []
    public private(set) var usage: KliUsageSnapshot?
    public var activeSessionName: String?
    public var showNewWorkerSheet: Bool = false
    public var lastError: String?
    public var needsAuth: Bool = false

    private let api: KliAPIClient
    private var eventTask: Task<Void, Never>?
    private var pollTask: Task<Void, Never>?
    private let decoder = JSONDecoder()

    public init(config: KliServerConfig = .init()) {
        self.api = KliAPIClient(config: config)
    }

    public var visibleWorkers: [KliSession] {
        sessions.filter { $0.workerKind != "server" }
    }

    public var activeSession: KliSession? {
        guard let activeSessionName else { return nil }
        return sessions.first { $0.tmuxName == activeSessionName }
    }

    public func status(for tmuxName: String) -> String {
        usage?.sessions?[tmuxName]?.status ?? "grey"
    }

    public var aggregateStatus: String {
        let liveStatuses = visibleWorkers.filter { !$0.isSuspended }.map { status(for: $0.tmuxName) }
        if liveStatuses.contains("red") { return "red" }
        if liveStatuses.contains("blue") { return "blue" }
        if liveStatuses.contains("green") { return "green" }
        if liveStatuses.contains("bg") { return "bg" }
        return "grey"
    }

    public func configure(baseURL: URL, authToken: String?) {
        let next = KliServerConfig(baseURL: baseURL, authToken: authToken)
        Task {
            await api.updateConfig(next)
            await refresh(reconcile: true)
            startEventStream()
        }
    }

    public func start() {
        Task {
            await refresh(reconcile: true)
        }
        startEventStream()
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(12))
                guard !Task.isCancelled else { break }
                await self?.refresh(reconcile: false)
            }
        }
    }

    public func stop() {
        eventTask?.cancel()
        eventTask = nil
        pollTask?.cancel()
        pollTask = nil
    }

    public func refresh(reconcile: Bool = false) async {
        do {
            let res = try await api.fetchProjects(reconcile: reconcile)
            projects = res.projects
            sessions = res.sessions
            if let nextUsage = res.usage {
                usage = nextUsage
            }
            needsAuth = false
            lastError = nil

            if activeSessionName == nil || !sessions.contains(where: { $0.tmuxName == activeSessionName }) {
                activeSessionName = visibleWorkers.first(where: { !$0.isSuspended })?.tmuxName
                    ?? visibleWorkers.first?.tmuxName
            }
        } catch KliAPIError.unauthorized {
            needsAuth = true
            lastError = "Authentication required"
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func selectSession(_ tmuxName: String) {
        if let target = sessions.first(where: { $0.tmuxName == tmuxName }), target.isSuspended {
            Task {
                do {
                    try await api.wakeSession(tmuxName)
                    await refresh(reconcile: false)
                    activeSessionName = tmuxName
                } catch {
                    lastError = error.localizedDescription
                }
            }
            return
        }
        activeSessionName = tmuxName
        if status(for: tmuxName) == "blue" {
            Task { try? await api.acknowledgeSession(tmuxName) }
        }
    }

    public func stepWorker(delta: Int) {
        let workers = visibleWorkers.filter { !$0.isSuspended }
        guard workers.count > 1 else { return }
        let idx = workers.firstIndex(where: { $0.tmuxName == activeSessionName }) ?? 0
        let next = (idx + delta + workers.count) % workers.count
        selectSession(workers[next].tmuxName)
    }

    public func suspendSession(_ tmuxName: String) {
        Task {
            try? await api.suspendSession(tmuxName)
            await refresh(reconcile: false)
        }
    }

    public func restartSession(_ tmuxName: String) {
        Task {
            try? await api.restartSession(tmuxName)
            await refresh(reconcile: false)
        }
    }

    public func killSession(_ tmuxName: String) {
        Task {
            try? await api.killSession(tmuxName)
            if activeSessionName == tmuxName {
                activeSessionName = nil
            }
            await refresh(reconcile: false)
        }
    }

    public func createSession(_ payload: KliCreateSessionRequest) async throws -> KliSession {
        let created = try await api.createSession(payload)
        if !sessions.contains(where: { $0.tmuxName == created.tmuxName }) {
            sessions.append(created)
        }
        activeSessionName = created.tmuxName
        Task { await refresh(reconcile: false) }
        return created
    }

    public func setTheme(_ theme: String) {
        Task {
            try? await api.setTheme(theme)
        }
    }

    public func compactSession(_ tmuxName: String) {
        Task {
            try? await api.compactSession(tmuxName)
        }
    }

    public func updateUsageConfig(enabled: Bool? = nil, thresholdPct: Int? = nil) {
        Task {
            if let snap = try? await api.updateUsageConfig(enabled: enabled, thresholdPct: thresholdPct) {
                usage = snap
            }
        }
    }

    public func setCodexCompaction(_ tmuxName: String, pct: Int?) {
        Task {
            try? await api.setCodexCompaction(tmuxName, pct: pct)
            await refresh(reconcile: false)
        }
    }

    private func startEventStream() {
        eventTask?.cancel()
        eventTask = Task { [weak self] in
            var backoffSec: UInt64 = 1
            while !Task.isCancelled {
                guard let self else { return }
                guard let wsURL = await self.api.eventsWebSocketURL() else {
                    try? await Task.sleep(for: .seconds(3))
                    continue
                }
                let ws = URLSession.shared.webSocketTask(with: wsURL)
                ws.resume()
                backoffSec = 1
                do {
                    while !Task.isCancelled {
                        let message = try await ws.receive()
                        if case let .string(text) = message,
                           let data = text.data(using: .utf8),
                           let envelope = try? self.decoder.decode(KliEventEnvelope.self, from: data)
                        {
                            self.handleEvent(envelope)
                        }
                    }
                } catch {
                    ws.cancel(with: .goingAway, reason: nil)
                }
                try? await Task.sleep(for: .seconds(backoffSec))
                backoffSec = min(backoffSec * 2, 15)
            }
        }
    }

    private func handleEvent(_ ev: KliEventEnvelope) {
        switch ev.type {
        case "usage":
            if let snapshot = ev.snapshot {
                usage = snapshot
            }
        case "session-renamed":
            if let tmuxName = ev.tmuxName, let label = ev.label {
                sessions = sessions.map { s in
                    guard s.tmuxName == tmuxName else { return s }
                    return KliSession(
                        tmuxName: s.tmuxName,
                        label: label,
                        projectId: s.projectId,
                        projectPath: s.projectPath,
                        currentPath: s.currentPath,
                        kind: s.kind,
                        backend: s.backend,
                        model: s.model,
                        mode: s.mode,
                        effort: s.effort,
                        suspended: s.suspended,
                        paneCount: s.paneCount,
                        codexCompactPct: s.codexCompactPct,
                        codexCompactTokenLimit: s.codexCompactTokenLimit
                    )
                }
            }
        case "sessions-restored", "sessions-restarted":
            Task { await refresh(reconcile: false) }
        default:
            break
        }
    }
}
