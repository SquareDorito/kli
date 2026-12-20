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

public struct KliUsageSnapshot: Codable, Sendable, Equatable {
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
