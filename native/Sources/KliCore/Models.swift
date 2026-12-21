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
    public let weekly: Double?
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

    public init(autocompactEnabled: Bool = true, autocompactThresholdPct: Int = 80, autocompactCooldownSec: Int? = 120) {
        self.autocompactEnabled = autocompactEnabled
        self.autocompactThresholdPct = autocompactThresholdPct
        self.autocompactCooldownSec = autocompactCooldownSec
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
