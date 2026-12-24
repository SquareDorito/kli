import Foundation
import Observation

@MainActor
@Observable
public final class KliStore {
    public private(set) var projects: [KliProject] = []
    public private(set) var sessions: [KliSession] = []
    public private(set) var usage: KliUsageSnapshot?
    public private(set) var githubStatus: KliGithubStatus?
    public private(set) var devMonitor: KliDevMonitorState?
    public private(set) var tasks: [KliTask] = []
    public private(set) var workerMessages: [KliWorkerMessage] = []
    public private(set) var portsBySession: [String: [KliPortEntry]] = [:]
    public private(set) var serverURL: URL
    public private(set) var serverUnreachable: Bool = false
    private static let activeSessionDefaultsKey = "kli-active-session"
    private static let lastActiveByGroupDefaultsKey = "kli-last-active-by-group"

    public var activeSessionName: String? {
        didSet {
            if let activeSessionName, !activeSessionName.isEmpty {
                UserDefaults.standard.set(activeSessionName, forKey: Self.activeSessionDefaultsKey)
            } else {
                UserDefaults.standard.removeObject(forKey: Self.activeSessionDefaultsKey)
            }
        }
    }
    public private(set) var sessionReloadGeneration: Int = 0
    public var showNewWorkerSheet: Bool = false
    public var newWorkerProjectId: String?
    public var showCommandPalette: Bool = false
    public var showDevToolsSheet: Bool = false
    public var showGitInspector: Bool = false
    public var showPromptComposer: Bool = false
    public var showTasksDrawer: Bool = false
    public var lastError: String?
    public var needsAuth: Bool = false

    public var onNotificationEvent: ((KliEventEnvelope) -> Void)?

    public let api: KliAPIClient
    private var eventTask: Task<Void, Never>?
    private var pollTask: Task<Void, Never>?
    private var lastActiveByGroup: [String: String] = [:]
    private let decoder = JSONDecoder()

    public init(config: KliServerConfig = .init()) {
        self.serverURL = config.baseURL
        self.api = KliAPIClient(config: config)
        self.activeSessionName = UserDefaults.standard.string(forKey: Self.activeSessionDefaultsKey)
        if let saved = UserDefaults.standard.dictionary(forKey: Self.lastActiveByGroupDefaultsKey) as? [String: String] {
            self.lastActiveByGroup = saved
        }
    }

    public var visibleWorkers: [KliSession] {
        sessions.filter { $0.workerKind != "server" }
    }

    public var activeSession: KliSession? {
        guard let activeSessionName else { return nil }
        return sessions.first { $0.tmuxName == activeSessionName }
    }

    public var activeProject: KliProject? {
        guard let active = activeSession else { return projects.first }
        if let pid = active.projectId, let match = projects.first(where: { $0.id == pid }) {
            return match
        }
        if let ppath = active.projectPath, let match = projects.first(where: { $0.path == ppath }) {
            return match
        }
        return projects.first
    }

    public func status(for tmuxName: String) -> String {
        usage?.sessions?[tmuxName]?.status ?? "grey"
    }

    public func ports(for tmuxName: String) -> [KliPortEntry] {
        portsBySession[tmuxName] ?? []
    }

    public func ports(forProject project: KliProject) -> [Int] {
        let matchingSessions = sessions.filter {
            $0.projectId == project.id || ($0.projectId == nil && $0.projectPath == project.path)
        }
        var unique: [Int] = []
        for s in matchingSessions {
            for entry in portsBySession[s.tmuxName] ?? [] {
                if !unique.contains(entry.port) {
                    unique.append(entry.port)
                }
            }
        }
        return unique.sorted()
    }

    public var aggregateStatus: String {
        let liveStatuses = visibleWorkers.filter { !$0.isSuspended }.map { status(for: $0.tmuxName) }
        if liveStatuses.contains("red") { return "red" }
        if liveStatuses.contains("blue") { return "blue" }
        if liveStatuses.contains("green") { return "green" }
        if liveStatuses.contains("bg") { return "bg" }
        return "grey"
    }

    public func aggregateStatus(forProject project: KliProject) -> String {
        let liveStatuses = visibleWorkers
            .filter {
                !$0.isSuspended
                    && ($0.projectId == project.id || ($0.projectId == nil && $0.projectPath == project.path))
            }
            .map { status(for: $0.tmuxName) }
        if liveStatuses.contains("red") { return "red" }
        if liveStatuses.contains("blue") { return "blue" }
        if liveStatuses.contains("green") { return "green" }
        if liveStatuses.contains("bg") { return "bg" }
        return "grey"
    }

    /// Account-level Codex 5h/weekly quota from whichever Codex session reported usage most recently.
    public var latestCodexUsage: KliCodexUsage? {
        guard let sessionsMap = usage?.sessions else { return nil }
        return sessionsMap.values
            .compactMap(\.codexUsage)
            .first(where: { $0.fiveHour != nil || $0.weekly != nil })
    }

    public func configure(baseURL: URL, authToken: String?) {
        serverURL = baseURL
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
            await refreshPorts()
            await refreshGithubStatus(force: false)
            await refreshDevMonitor()
            await refreshTasksAndMessages()
        }
        startEventStream()
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            var tick = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(12))
                guard !Task.isCancelled else { break }
                tick += 1
                await self?.refresh(reconcile: false)
                if tick % 2 == 0 {
                    await self?.refreshPorts()
                }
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
            serverUnreachable = false
            lastError = nil

            if activeSessionName == nil || !sessions.contains(where: { $0.tmuxName == activeSessionName }) {
                activeSessionName = visibleWorkers.first(where: { !$0.isSuspended })?.tmuxName
                    ?? visibleWorkers.first?.tmuxName
            }
        } catch KliAPIError.unauthorized {
            needsAuth = true
            serverUnreachable = false
            lastError = "Authentication required"
        } catch {
            if let urlErr = error as? URLError,
               [.cannotConnectToHost, .cannotFindHost, .networkConnectionLost, .timedOut, .notConnectedToInternet].contains(urlErr.code)
            {
                serverUnreachable = true
            }
            lastError = error.localizedDescription
        }
    }

    public func refreshPorts() async {
        if let fetched = try? await api.fetchPorts() {
            portsBySession = fetched
        }
    }

    public func refreshGithubStatus(force: Bool = false) async {
        if force {
            if let updated = try? await api.refreshGithubStatus() {
                githubStatus = updated
            }
        } else if let fetched = try? await api.fetchGithubStatus() {
            githubStatus = fetched
        }
    }

    public func patchGithubConfig(
        notifyOnCiFail: Bool? = nil,
        notifyOnCiPass: Bool? = nil,
        onlyWhenIdle: Bool? = nil
    ) {
        Task {
            if let updated = try? await api.patchGithubConfig(
                notifyOnCiFail: notifyOnCiFail,
                notifyOnCiPass: notifyOnCiPass,
                onlyWhenIdle: onlyWhenIdle
            ) {
                githubStatus = updated
            }
        }
    }

    public func notifyGithubEvent(id: String) {
        Task {
            if let updated = try? await api.notifyGithubEvent(id: id) {
                githubStatus = updated
            }
        }
    }

    public func refreshDevMonitor() async {
        if let fetched = try? await api.fetchDevMonitor() {
            devMonitor = fetched
        }
    }

    public func patchDevMonitorConfig(
        enabled: Bool? = nil,
        autoForward: Bool? = nil,
        autoTriage: Bool? = nil,
        onlyWhenIdle: Bool? = nil
    ) {
        Task {
            if let updated = try? await api.patchDevMonitorConfig(
                enabled: enabled,
                autoForward: autoForward,
                autoTriage: autoTriage,
                onlyWhenIdle: onlyWhenIdle
            ) {
                devMonitor = updated
            }
        }
    }

    public func forwardDevError(id: String, targetTmuxName: String?) async throws {
        if let updated = try await api.forwardDevError(id: id, targetTmuxName: targetTmuxName) {
            devMonitor = updated
        } else {
            await refreshDevMonitor()
        }
    }

    public func triageDevError(id: String) async throws {
        if let updated = try await api.triageDevError(id: id) {
            devMonitor = updated
        } else {
            await refreshDevMonitor()
        }
    }

    public func dismissDevError(id: String) {
        Task {
            if let updated = try? await api.dismissDevError(id: id) {
                devMonitor = updated
            }
        }
    }

    public func clearDevErrors() {
        Task {
            if let updated = try? await api.clearDevErrors() {
                devMonitor = updated
            }
        }
    }

    public func refreshTasksAndMessages() async {
        async let fetchedTasks = try? api.fetchTasks()
        async let fetchedMessages = try? api.fetchWorkerMessages()
        if let t = await fetchedTasks {
            tasks = t
        }
        if let m = await fetchedMessages {
            workerMessages = m
        }
    }

    public func createTask(
        title: String,
        description: String = "",
        projectId: String? = nil,
        assignee: String = "",
        priority: String = "medium"
    ) async throws {
        _ = try await api.createTask(
            title: title,
            description: description,
            projectId: projectId,
            assignee: assignee,
            priority: priority
        )
        await refreshTasksAndMessages()
    }

    public func updateTask(
        id: String,
        status: String? = nil,
        assignee: String? = nil,
        priority: String? = nil
    ) {
        Task {
            _ = try? await api.updateTask(id: id, status: status, assignee: assignee, priority: priority)
            await refreshTasksAndMessages()
        }
    }

    public func deleteTask(id: String) {
        Task {
            try? await api.deleteTask(id: id)
            await refreshTasksAndMessages()
        }
    }

    public func sendWorkerMessage(fromTmuxName: String? = "ui", toTmuxName: String, message: String) async throws {
        _ = try await api.sendWorkerMessage(fromTmuxName: fromTmuxName, toTmuxName: toTmuxName, message: message)
        await refreshTasksAndMessages()
    }

    public func sendKeysToActive(_ keys: String, enter: Bool = true) async throws {
        guard let active = activeSessionName else { return }
        try await api.sendKeys(active, keys: keys, enter: enter, preferAgy: true)
    }

    public func acknowledgeActiveIfBlue() {
        guard let active = activeSessionName, status(for: active) == "blue" else { return }
        Task { try? await api.acknowledgeSession(active) }
    }

    public func openNewWorker(projectId: String? = nil) {
        newWorkerProjectId = projectId
        showNewWorkerSheet = true
    }

    public func updateProjectAlias(id: String, alias: String) {
        Task {
            do {
                try await api.updateProjectAlias(id: id, alias: alias)
                await refresh(reconcile: false)
            } catch {
                lastError = error.localizedDescription
            }
        }
    }

    public func openInRex(_ tmuxName: String) {
        Task {
            do {
                try await api.openInRex(tmuxName)
            } catch {
                lastError = error.localizedDescription
            }
        }
    }

    public func moveProject(id draggedId: String, onto targetId: String) {
        guard draggedId != targetId,
              let fromIdx = projects.firstIndex(where: { $0.id == draggedId }),
              let toIdx = projects.firstIndex(where: { $0.id == targetId })
        else { return }
        var reordered = projects
        let item = reordered.remove(at: fromIdx)
        reordered.insert(item, at: toIdx)
        projects = reordered
        let ids = reordered.map(\.id)
        Task {
            do {
                try await api.reorderProjects(ids: ids)
            } catch {
                lastError = error.localizedDescription
                await refresh(reconcile: false)
            }
        }
    }

    public func moveSession(tmuxName draggedName: String, onto targetName: String) {
        guard draggedName != targetName,
              let fromIdx = sessions.firstIndex(where: { $0.tmuxName == draggedName }),
              let toIdx = sessions.firstIndex(where: { $0.tmuxName == targetName })
        else { return }
        var reordered = sessions
        let item = reordered.remove(at: fromIdx)
        reordered.insert(item, at: toIdx)
        sessions = reordered
        let names = reordered.map(\.tmuxName)
        Task {
            do {
                try await api.reorderSessions(tmuxNames: names)
            } catch {
                lastError = error.localizedDescription
                await refresh(reconcile: false)
            }
        }
    }

    public func stepProject(delta: Int) {
        let groups = liveWorkerGroups()
        guard groups.count > 1 else { return }
        let currentGroupIdx = groups.firstIndex { group in
            group.workers.contains { $0.tmuxName == activeSessionName }
        } ?? 0
        let nextIdx = (currentGroupIdx + delta + groups.count) % groups.count
        let targetGroup = groups[nextIdx]
        if let remembered = lastActiveByGroup[targetGroup.key],
           targetGroup.workers.contains(where: { $0.tmuxName == remembered })
        {
            selectSession(remembered)
        } else if let first = targetGroup.workers.first {
            selectSession(first.tmuxName)
        }
    }

    public func selectSession(_ tmuxName: String) {
        activeSessionName = tmuxName
        let selected = sessions.first(where: { $0.tmuxName == tmuxName })
        if let selected {
            lastActiveByGroup[groupKey(for: selected)] = tmuxName
            UserDefaults.standard.set(lastActiveByGroup, forKey: Self.lastActiveByGroupDefaultsKey)
        }
        if selected?.isSuspended != true, status(for: tmuxName) == "blue" {
            Task { try? await api.acknowledgeSession(tmuxName) }
        }
    }

    private func groupKey(for session: KliSession) -> String {
        if let match = projects.first(where: {
            $0.id == session.projectId || (session.projectId == nil && $0.path == session.projectPath)
        }) {
            return match.id
        }
        return "__standalone__"
    }

    private func liveWorkerGroups() -> [(key: String, workers: [KliSession])] {
        var groups: [(key: String, workers: [KliSession])] = []
        for proj in projects {
            let list = visibleWorkers.filter {
                !$0.isSuspended && ($0.projectId == proj.id || ($0.projectId == nil && $0.projectPath == proj.path))
            }
            if !list.isEmpty {
                groups.append((key: proj.id, workers: list))
            }
        }
        let orphans = visibleWorkers.filter { sess in
            !sess.isSuspended && !projects.contains { p in
                p.id == sess.projectId || (sess.projectId == nil && p.path == sess.projectPath)
            }
        }
        if !orphans.isEmpty {
            groups.append((key: "__standalone__", workers: orphans))
        }
        return groups
    }

    public func stepWorkerInProject(delta: Int) {
        let groups = liveWorkerGroups()
        guard let currentGroup = groups.first(where: { group in
            group.workers.contains { $0.tmuxName == activeSessionName }
        }) ?? groups.first else { return }
        let workers = currentGroup.workers
        guard workers.count > 1 else { return }
        let idx = workers.firstIndex(where: { $0.tmuxName == activeSessionName }) ?? 0
        let next = (idx + delta + workers.count) % workers.count
        selectSession(workers[next].tmuxName)
    }

    public func stepWorker(delta: Int) {
        let workers = visibleWorkers.filter { !$0.isSuspended }
        guard workers.count > 1 else { return }
        let idx = workers.firstIndex(where: { $0.tmuxName == activeSessionName }) ?? 0
        let next = (idx + delta + workers.count) % workers.count
        selectSession(workers[next].tmuxName)
    }

    public func addProject(path: String, name: String? = nil) {
        Task {
            do {
                try await api.addProject(path: path, name: name)
                await refresh(reconcile: true)
            } catch {
                lastError = error.localizedDescription
            }
        }
    }

    public func removeProject(id: String) {
        let projPath = projects.first(where: { $0.id == id })?.path
        let closingSessions = sessions.filter {
            $0.projectId == id || ($0.projectId == nil && projPath != nil && $0.projectPath == projPath)
        }
        let closingNames = Set(closingSessions.map(\.tmuxName))
        if let active = activeSessionName, closingNames.contains(active) {
            activeSessionName = nil
        }
        projects.removeAll { $0.id == id }
        sessions.removeAll { closingNames.contains($0.tmuxName) }
        Task {
            do {
                try await api.removeProject(id: id)
                await refresh(reconcile: false)
            } catch {
                lastError = error.localizedDescription
                await refresh(reconcile: false)
            }
        }
    }

    public func renameSession(_ tmuxName: String, label: String) {
        let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        Task {
            do {
                try await api.renameSession(tmuxName, label: trimmed)
                await refresh(reconcile: false)
            } catch {
                lastError = error.localizedDescription
            }
        }
    }

    public func suspendSession(_ tmuxName: String) {
        Task {
            try? await api.suspendSession(tmuxName)
            await refresh(reconcile: false)
        }
    }

    public func suspendIdleSessions() {
        Task {
            try? await api.suspendIdleSessions()
            await refresh(reconcile: false)
        }
    }

    public func restartSession(_ tmuxName: String) {
        Task {
            await restartSessionAsync(tmuxName)
        }
    }

    public func restartSessionAsync(_ tmuxName: String) async {
        let isSuspended = sessions.first(where: { $0.tmuxName == tmuxName })?.isSuspended ?? false
        do {
            if isSuspended {
                try await api.wakeSession(tmuxName)
            } else {
                try await api.restartSession(tmuxName)
            }
            await refresh(reconcile: false)
            sessionReloadGeneration &+= 1
        } catch {
            lastError = error.localizedDescription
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

    public func updateUsageConfig(
        enabled: Bool? = nil,
        thresholdPct: Int? = nil,
        codexEnabled: Bool? = nil,
        codexThresholdPct: Int? = nil
    ) {
        Task {
            if let snap = try? await api.updateUsageConfig(
                enabled: enabled,
                thresholdPct: thresholdPct,
                codexEnabled: codexEnabled,
                codexThresholdPct: codexThresholdPct
            ) {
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
                            self.handleEvent(envelope, rawData: data)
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

    private func handleEvent(_ ev: KliEventEnvelope, rawData: Data) {
        switch ev.type {
        case "usage":
            if let snapshot = ev.snapshot {
                usage = snapshot
            }
        case "github-status-updated":
            if let parsed = try? decoder.decode(KliGithubStatusEnvelope.self, from: rawData),
               let st = parsed.state
            {
                githubStatus = st
            }
        case "dev-monitor-updated":
            if let parsed = try? decoder.decode(KliDevMonitorEnvelope.self, from: rawData),
               let st = parsed.state
            {
                devMonitor = st
            }
        case "tasks-updated":
            Task { await refreshTasksAndMessages() }
        case "worker-message":
            if let parsed = try? decoder.decode(KliWorkerMessageEnvelope.self, from: rawData),
               let entry = parsed.entry
            {
                if !workerMessages.contains(where: { $0.id == entry.id }) {
                    workerMessages.append(entry)
                }
            } else {
                Task { await refreshTasksAndMessages() }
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
            Task {
                await refresh(reconcile: false)
                sessionReloadGeneration &+= 1
            }
        case "session-attention", "github-ci-event", "dev-server-error", "autocompact-fired":
            onNotificationEvent?(ev)
        default:
            break
        }
    }
}
