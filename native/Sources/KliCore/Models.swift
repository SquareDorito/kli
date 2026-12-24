import Foundation

public struct KliServerConfig: Sendable, Equatable {
    public var baseURL: URL
    public var authToken: String?

    public init(baseURL: URL = URL(string: "http://127.0.0.1:3001")!, authToken: String? = nil) {
        self.baseURL = baseURL
        self.authToken = authToken
    }
}

public struct KliProject: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let alias: String?
    public let path: String
    public let displayPath: String?
    public let color: String?
    public let branch: String?
    public let dirtyCount: Int?

    public var displayName: String {
        if let alias, !alias.isEmpty { return alias }
        return name
    }
}

public struct KliSession: Codable, Identifiable, Sendable, Equatable {
    public var id: String { tmuxName }
    public let tmuxName: String
    public let label: String
    public let projectId: String?
    public let projectPath: String?
    public let currentPath: String?
    public let kind: String?
    public let backend: String?
    public let model: String?
    public let mode: String?
    public let effort: String?
    public let suspended: Bool?
    public let paneCount: Int?
    public let codexCompactPct: Int?
    public let codexCompactTokenLimit: Int?

    public var workerKind: String { kind ?? "agy" }
    public var isSuspended: Bool { suspended ?? false }
    public var providerTag: String {
        switch workerKind {
        case "codex": "codex"
        case "shell": "sh"
        default: "agy"
        }
    }
}

public struct KliQuotaWindow: Codable, Sendable, Equatable {
    public let pct: Double?
    public let resetText: String?
    public let resetInMs: Double?
    public let source: String?
}

public struct KliCodexUsage: Codable, Sendable, Equatable {
    public let context: Double?
    public let contextTokens: Int?
    public let contextWindowTokens: Int?
    public let fiveHour: Double?
    public let fiveHourResetInMs: Double?
    public let weekly: Double?
    public let weeklyResetInMs: Double?
}

public struct KliSessionUsage: Codable, Sendable, Equatable {
    public let status: String?
    public let contextPct: Double?
    public let contextTokens: Int?
    public let contextWindowTokens: Int?
    public let model: String?
    public let hasBg: Bool?
    public let codexUsage: KliCodexUsage?
}

public struct KliUsageConfig: Codable, Sendable, Equatable {
    public var autocompactEnabled: Bool
    public var autocompactThresholdPct: Int
    public var autocompactCooldownSec: Int?
    public var codexAutocompactEnabled: Bool?
    public var codexAutocompactThresholdPct: Int?

    public init(
        autocompactEnabled: Bool = true,
        autocompactThresholdPct: Int = 80,
        autocompactCooldownSec: Int? = 120,
        codexAutocompactEnabled: Bool? = true,
        codexAutocompactThresholdPct: Int? = 80
    ) {
        self.autocompactEnabled = autocompactEnabled
        self.autocompactThresholdPct = autocompactThresholdPct
        self.autocompactCooldownSec = autocompactCooldownSec
        self.codexAutocompactEnabled = codexAutocompactEnabled
        self.codexAutocompactThresholdPct = codexAutocompactThresholdPct
    }
}

public struct KliUsageSnapshot: Codable, Sendable, Equatable {
    public let config: KliUsageConfig?
    public let fiveHour: KliQuotaWindow?
    public let daily: KliQuotaWindow?
    public let weekly: KliQuotaWindow?
    public let sessions: [String: KliSessionUsage]?
}

public struct KliProjectsResponse: Codable, Sendable, Equatable {
    public let projects: [KliProject]
    public let sessions: [KliSession]
    public let usage: KliUsageSnapshot?
}

public struct KliEventEnvelope: Codable, Sendable {
    public let type: String
    public let snapshot: KliUsageSnapshot?
    public let tmuxName: String?
    public let label: String?
    public let snippet: String?
    public let kind: String?
    public let projectName: String?
    public let title: String?
    public let message: String?
    public let summary: String?
    public let contextPct: Double?
    public let thresholdPct: Int?
    public let event: KliGithubCiEvent?
}

public struct KliCreateSessionRequest: Codable, Sendable {
    public var projectId: String?
    public var useHomeDir: Bool?
    public var label: String?
    public var kind: String
    public var backend: String
    public var mode: String
    public var effort: String
    public var model: String?
    public var sandbox: Bool
    public var continueLast: Bool
    public var initialPrompt: String?
    public var worktreeBranch: String?

    public init(
        projectId: String? = nil,
        useHomeDir: Bool? = nil,
        label: String? = nil,
        kind: String = "agy",
        backend: String = "tmux",
        mode: String = "auto",
        effort: String = "medium",
        model: String? = nil,
        sandbox: Bool = false,
        continueLast: Bool = false,
        initialPrompt: String? = nil,
        worktreeBranch: String? = nil
    ) {
        self.projectId = projectId
        self.useHomeDir = useHomeDir
        self.label = label
        self.kind = kind
        self.backend = backend
        self.mode = mode
        self.effort = effort
        self.model = model
        self.sandbox = sandbox
        self.continueLast = continueLast
        self.initialPrompt = initialPrompt
        self.worktreeBranch = worktreeBranch
    }
}

public struct KliCreateSessionResponse: Codable, Sendable {
    public let session: KliSession
}

// MARK: - Ports & Dev Servers

public struct KliPortEntry: Codable, Sendable, Equatable, Hashable {
    public let port: Int
    public let command: String?
}

public struct KliPortsResponse: Codable, Sendable {
    public let ports: [String: [KliPortEntry]]
}

public struct KliRunningLocalServer: Codable, Identifiable, Sendable, Equatable {
    public var id: String { "\(pid ?? 0)-\(port ?? 0)" }
    public let pid: Int?
    public let port: Int?
    public let command: String?
    public let cmdline: String?
    public let cwd: String?
    public let tmuxName: String?
}

public struct KliProjectDevServer: Codable, Identifiable, Sendable, Equatable {
    public var id: String { projectId }
    public let projectId: String
    public let projectName: String
    public let projectPath: String
    public let framework: String?
    public let defaultCommand: String?
    public let preferredPort: Int?
    public let savedCommand: String?
    public let runningServers: [KliRunningLocalServer]
}

public struct KliDevServersResponse: Codable, Sendable, Equatable {
    public let projects: [KliProjectDevServer]
    public let unassignedServers: [KliRunningLocalServer]
}

// MARK: - Docker

public struct KliDockerContainer: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let image: String
    public let state: String
    public let status: String
    public let ports: String
    public let running: Bool
}

public struct KliDockerStatus: Codable, Sendable, Equatable {
    public let installed: Bool
    public let running: Bool
    public let desktopApp: String?
    public let containers: [KliDockerContainer]
    public let error: String?
}

// MARK: - GCP

public struct KliGcpProject: Codable, Identifiable, Sendable, Equatable {
    public var id: String { projectId }
    public let projectId: String
    public let name: String?
    public let lifecycleState: String?
    public let billingEnabled: Bool?
    public let billingAccountName: String?
    public let freeTierEligible: Bool?
    public let billingCheckError: String?
}

public struct KliGcpProjectsResponse: Codable, Sendable, Equatable {
    public let activeAccount: String?
    public let count: Int?
    public let unbilledCount: Int?
    public let projects: [KliGcpProject]
}

// MARK: - Vercel

public struct KliVercelLinkedMeta: Codable, Sendable, Equatable {
    public let projectId: String?
    public let orgId: String?
    public let projectName: String?
}

public struct KliVercelDeployment: Codable, Identifiable, Sendable, Equatable {
    public var id: String { uid ?? url ?? UUID().uuidString }
    public let uid: String?
    public let url: String?
    public let name: String?
    public let state: String?
    public let target: String?
    public let gitBranch: String?
    public let gitCommitSha: String?
    public let gitCommitMessage: String?

    enum CodingKeys: String, CodingKey {
        case uid = "id"
        case url, name, state, target, gitBranch, gitCommitSha, gitCommitMessage
    }
}

public struct KliVercelStatus: Codable, Sendable, Equatable {
    public let contextName: String?
    public let project: String?
    public let linkedProject: KliVercelLinkedMeta?
    public let envCount: Int?
    public let envVarNames: [String]?
    public let deployments: [KliVercelDeployment]?
    public let deploymentsError: String?
}

// MARK: - Tone

public struct KliToneArchetype: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let tagline: String?
    public let defaultColorMode: String?
    public let custom: Bool?
}

public struct KliToneProjectStatus: Codable, Sendable, Equatable {
    public let projectName: String?
    public let projectPath: String?
    public let hasDesignMd: Bool
    public let hasTokensCss: Bool
    public let hasToneJson: Bool
}

public struct KliToneStatus: Codable, Sendable, Equatable {
    public let ok: Bool?
    public let project: KliToneProjectStatus?
    public let hasGlobalDefault: Bool?
    public let archetypes: [KliToneArchetype]?
    public let pickerUrl: String?
}

// MARK: - Git Diff & GitHub PR / CI Status

public struct KliGitCommit: Codable, Identifiable, Sendable, Equatable {
    public var id: String { sha }
    public let sha: String
    public let subject: String
    public let relativeTime: String?
    public let author: String?
}

public struct KliGitDiffFile: Codable, Identifiable, Sendable, Equatable {
    public var id: String { "\(status)-\(path)" }
    public let status: String
    public let path: String
    public let additions: Int?
    public let deletions: Int?
}

public struct KliGitDiffResponse: Codable, Sendable, Equatable {
    public let isGit: Bool
    public let branch: String?
    public let dirtyCount: Int?
    public let additions: Int?
    public let deletions: Int?
    public let recentCommits: [KliGitCommit]?
    public let files: [KliGitDiffFile]?
    public let diff: String?
}

public struct KliGithubConfig: Codable, Sendable, Equatable {
    public var enabled: Bool?
    public var notifyOnCiFail: Bool?
    public var notifyOnCiPass: Bool?
    public var onlyWhenIdle: Bool?
}

public struct KliWorkerGitInfo: Codable, Sendable, Equatable {
    public let isGit: Bool?
    public let cwd: String?
    public let branch: String?
    public let headSha: String?
    public let isWorktree: Bool?
    public let ahead: Int?
    public let behind: Int?
    public let compareRef: String?
    public let dirtyCount: Int?
    public let stagedCount: Int?
    public let unstagedCount: Int?
    public let untrackedCount: Int?
}

public struct KliGithubPR: Codable, Sendable, Equatable {
    public let number: Int
    public let title: String
    public let url: String
    public let isDraft: Bool?
    public let reviewDecision: String?
    public let mergeable: String?
}

public struct KliGithubRun: Codable, Sendable, Equatable {
    public let name: String
    public let url: String?
}

public struct KliGithubCheck: Codable, Identifiable, Sendable, Equatable {
    public var id: String { "\(name)-\(state ?? "")-\(url ?? "")" }
    public let name: String
    public let state: String?
    public let url: String?
}

public struct KliWorkerGithubInfo: Codable, Sendable, Equatable {
    public let pr: KliGithubPR?
    public let latestRun: KliGithubRun?
    public let ciState: String?
    public let totalChecks: Int?
    public let passingCount: Int?
    public let checks: [KliGithubCheck]?
}

public struct KliGithubWorkerEntry: Codable, Sendable, Equatable {
    public let git: KliWorkerGitInfo?
    public let github: KliWorkerGithubInfo?
}

public struct KliGithubCiEvent: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let tmuxName: String?
    public let workerLabel: String?
    public let prNumber: Int?
    public let branch: String?
    public let ciState: String?
    public let status: String?
}

public struct KliGithubStatus: Codable, Sendable, Equatable {
    public let config: KliGithubConfig?
    public let ghAvailable: Bool?
    public let workers: [String: KliGithubWorkerEntry]?
    public let events: [KliGithubCiEvent]?
}

public struct KliGithubStatusEnvelope: Codable, Sendable {
    public let state: KliGithubStatus?
}

// MARK: - Dev Log Monitor

public struct KliDevMonitorConfig: Codable, Sendable, Equatable {
    public var enabled: Bool?
    public var autoForward: Bool?
    public var autoTriage: Bool?
    public var onlyWhenIdle: Bool?
}

public struct KliDevErrorTriage: Codable, Sendable, Equatable {
    public let severity: String?
    public let summary: String?
    public let likelyFile: String?
    public let suggestedFix: String?
    public let model: String?
}

public struct KliDevMonitorError: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let ts: Double?
    public let projectId: String?
    public let projectPath: String?
    public let serverTmuxName: String?
    public let serverLabel: String?
    public let headline: String
    public let snippet: String?
    public let forwarded: Bool?
    public let forwardedToTmuxName: String?
    public let forwardedToLabel: String?
    public let status: String?
    public let triageStatus: String?
    public let triage: KliDevErrorTriage?
}

public struct KliDevMonitorState: Codable, Sendable, Equatable {
    public let config: KliDevMonitorConfig?
    public let triageAvailable: Bool?
    public let unreadCount: Int?
    public let errors: [KliDevMonitorError]
}

public struct KliDevMonitorEnvelope: Codable, Sendable {
    public let state: KliDevMonitorState?
}

// MARK: - Shared Tasks & Worker Messages

public struct KliTask: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let projectId: String?
    public let title: String
    public let description: String?
    public let status: String
    public let assignee: String?
    public let priority: String?
    public let planNotes: String?
    public let createdAt: String?
    public let updatedAt: String?
}

public struct KliTasksResponse: Codable, Sendable {
    public let tasks: [KliTask]
}

public struct KliTaskResponse: Codable, Sendable {
    public let task: KliTask
}

public struct KliWorkerMessage: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let ts: Double?
    public let fromTmuxName: String?
    public let fromLabel: String?
    public let toTmuxName: String?
    public let toLabel: String?
    public let message: String
}

public struct KliWorkerMessagesResponse: Codable, Sendable {
    public let messages: [KliWorkerMessage]
}

public struct KliWorkerMessageEnvelope: Codable, Sendable {
    public let entry: KliWorkerMessage?
}
