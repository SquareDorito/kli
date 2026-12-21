import Foundation

public enum KliAPIError: Error, LocalizedError, Sendable {
    case invalidURL
    case unauthorized
    case serverError(Int, String)

    public var errorDescription: String? {
        switch self {
        case .invalidURL:
            "Invalid KLI server URL"
        case .unauthorized:
            "KLI authentication required — configure your Bearer token"
        case let .serverError(code, msg):
            "KLI API error (\(code)): \(msg)"
        }
    }
}

public actor KliAPIClient {
    private var config: KliServerConfig
    private let session: URLSession
    private let decoder: JSONDecoder

    public init(config: KliServerConfig = .init(), session: URLSession = .shared) {
        self.config = config
        self.session = session
        self.decoder = JSONDecoder()
    }

    public func updateConfig(_ config: KliServerConfig) {
        self.config = config
    }

    public func currentConfig() -> KliServerConfig {
        config
    }

    private func makeRequest(
        path: String,
        method: String = "GET",
        body: Data? = nil,
        timeout: TimeInterval = 15
    ) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: config.baseURL) else {
            throw KliAPIError.invalidURL
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeout
        if let token = config.authToken, !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return req
    }

    private func send(_ req: URLRequest) async throws -> Data {
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw KliAPIError.serverError(0, "Invalid HTTP response")
        }
        if http.statusCode == 401 {
            throw KliAPIError.unauthorized
        }
        guard (200 ..< 300).contains(http.statusCode) else {
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let errMsg = obj["error"] as? String
            {
                throw KliAPIError.serverError(http.statusCode, errMsg)
            }
            let msg = String(data: data, encoding: .utf8) ?? "Unknown error"
            throw KliAPIError.serverError(http.statusCode, msg)
        }
        return data
    }

    // MARK: - Projects & Sessions

    public func fetchProjects(reconcile: Bool = false) async throws -> KliProjectsResponse {
        let path = reconcile ? "/api/projects" : "/api/projects?reconcile=0"
        let req = try makeRequest(path: path)
        let data = try await send(req)
        return try decoder.decode(KliProjectsResponse.self, from: data)
    }

    public func addProject(path: String, name: String? = nil) async throws {
        var payload: [String: Any] = ["path": path]
        if let name, !name.isEmpty { payload["name"] = name }
        let body = try JSONSerialization.data(withJSONObject: payload)
        let req = try makeRequest(path: "/api/projects", method: "POST", body: body)
        _ = try await send(req)
    }

    public func removeProject(id: String) async throws {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let req = try makeRequest(path: "/api/projects/\(encoded)", method: "DELETE")
        _ = try await send(req)
    }

    public func updateProjectAlias(id: String, alias: String) async throws {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let body = try JSONSerialization.data(withJSONObject: ["alias": alias])
        let req = try makeRequest(path: "/api/projects/\(encoded)", method: "PATCH", body: body)
        _ = try await send(req)
    }

    public func reorderProjects(ids: [String]) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["ids": ids])
        let req = try makeRequest(path: "/api/projects/reorder", method: "PUT", body: body)
        _ = try await send(req)
    }

    public func openInRex(_ tmuxName: String) async throws {
        let encoded = tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? tmuxName
        let req = try makeRequest(path: "/api/sessions/\(encoded)/open-in-rex", method: "POST", body: Data("{}".utf8))
        _ = try await send(req)
    }

    public func createSession(_ payload: KliCreateSessionRequest) async throws -> KliSession {
        let body = try JSONEncoder().encode(payload)
        let req = try makeRequest(path: "/api/sessions", method: "POST", body: body)
        let data = try await send(req)
        return try decoder.decode(KliCreateSessionResponse.self, from: data).session
    }

    public func renameSession(_ tmuxName: String, label: String) async throws {
        let encoded = tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? tmuxName
        let body = try JSONSerialization.data(withJSONObject: ["label": label])
        let req = try makeRequest(path: "/api/sessions/\(encoded)", method: "PATCH", body: body)
        _ = try await send(req)
    }

    public func wakeSession(_ tmuxName: String) async throws {
        let encoded = tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? tmuxName
        let req = try makeRequest(path: "/api/sessions/\(encoded)/wake", method: "POST")
        _ = try await send(req)
    }

    public func suspendSession(_ tmuxName: String) async throws {
        let encoded = tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? tmuxName
        let req = try makeRequest(path: "/api/sessions/\(encoded)/suspend", method: "POST")
        _ = try await send(req)
    }

    public func suspendIdleSessions() async throws {
        let req = try makeRequest(path: "/api/sessions/suspend-idle", method: "POST")
        _ = try await send(req)
    }

    public func restartSession(_ tmuxName: String) async throws {
        let encoded = tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? tmuxName
        let req = try makeRequest(path: "/api/sessions/\(encoded)/restart", method: "POST")
        _ = try await send(req)
    }

    public func killSession(_ tmuxName: String) async throws {
        let encoded = tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? tmuxName
        let req = try makeRequest(path: "/api/sessions/\(encoded)", method: "DELETE")
        _ = try await send(req)
    }

    public func acknowledgeSession(_ tmuxName: String) async throws {
        let encoded = tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? tmuxName
        let req = try makeRequest(path: "/api/sessions/\(encoded)/ack", method: "POST")
        _ = try await send(req)
    }

    public func setTheme(_ theme: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["theme": theme])
        let req = try makeRequest(path: "/api/theme", method: "POST", body: body)
        _ = try await send(req)
    }

    public func compactSession(_ tmuxName: String) async throws {
        let encoded = tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? tmuxName
        let req = try makeRequest(path: "/api/sessions/\(encoded)/compact", method: "POST")
        _ = try await send(req)
    }

    public func updateUsageConfig(
        enabled: Bool? = nil,
        thresholdPct: Int? = nil,
        codexEnabled: Bool? = nil,
        codexThresholdPct: Int? = nil
    ) async throws -> KliUsageSnapshot? {
        var payload: [String: Any] = [:]
        if let enabled { payload["autocompactEnabled"] = enabled }
        if let thresholdPct { payload["autocompactThresholdPct"] = thresholdPct }
        if let codexEnabled { payload["codexAutocompactEnabled"] = codexEnabled }
        if let codexThresholdPct { payload["codexAutocompactThresholdPct"] = codexThresholdPct }
        let body = try JSONSerialization.data(withJSONObject: payload)
        let req = try makeRequest(path: "/api/usage/config", method: "PATCH", body: body)
        let data = try await send(req)
        struct Resp: Codable { let snapshot: KliUsageSnapshot? }
        return try? decoder.decode(Resp.self, from: data).snapshot
    }

    public func setCodexCompaction(_ tmuxName: String, pct: Int?) async throws {
        let encoded = tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? tmuxName
        let payload: [String: Any] = ["pct": pct as Any]
        let body = try JSONSerialization.data(withJSONObject: payload)
        let req = try makeRequest(path: "/api/sessions/\(encoded)/codex-compaction", method: "PATCH", body: body)
        _ = try await send(req)
    }

    // MARK: - Ports & Dev Servers

    public func fetchPorts() async throws -> [String: [KliPortEntry]] {
        let req = try makeRequest(path: "/api/ports")
        let data = try await send(req)
        return try decoder.decode(KliPortsResponse.self, from: data).ports
    }

    public func fetchDevServers() async throws -> KliDevServersResponse {
        let req = try makeRequest(path: "/api/dev-servers")
        let data = try await send(req)
        return try decoder.decode(KliDevServersResponse.self, from: data)
    }

    public func devServerAction(projectId: String, action: String) async throws {
        let encoded = projectId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? projectId
        let req = try makeRequest(path: "/api/dev-servers/\(encoded)/\(action)", method: "POST", body: Data("{}".utf8), timeout: 25)
        _ = try await send(req)
    }

    public func killLocalServer(pid: Int) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["pid": pid])
        let req = try makeRequest(path: "/api/servers/kill", method: "POST", body: body)
        _ = try await send(req)
    }

    // MARK: - Docker, GCP, Vercel, Tone

    public func fetchDockerStatus() async throws -> KliDockerStatus {
        let req = try makeRequest(path: "/api/tools/docker", timeout: 12)
        let data = try await send(req)
        return try decoder.decode(KliDockerStatus.self, from: data)
    }

    public func startDockerDaemon() async throws {
        let req = try makeRequest(path: "/api/tools/docker/start-daemon", method: "POST", body: Data("{}".utf8))
        _ = try await send(req)
    }

    public func dockerContainerAction(id: String, action: String) async throws {
        let encodedId = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let req = try makeRequest(
            path: "/api/tools/docker/containers/\(encodedId)/\(action)",
            method: "POST",
            body: Data("{}".utf8),
            timeout: 25
        )
        _ = try await send(req)
    }

    public func fetchGcpProjects() async throws -> KliGcpProjectsResponse {
        let req = try makeRequest(path: "/api/tools/gcp/projects", timeout: 35)
        let data = try await send(req)
        return try decoder.decode(KliGcpProjectsResponse.self, from: data)
    }

    public func fetchVercelStatus(projectPath: String) async throws -> KliVercelStatus {
        var comps = URLComponents()
        comps.path = "/api/tools/vercel/status"
        comps.queryItems = [URLQueryItem(name: "projectPath", value: projectPath)]
        let req = try makeRequest(path: comps.string ?? "/api/tools/vercel/status", timeout: 30)
        let data = try await send(req)
        return try decoder.decode(KliVercelStatus.self, from: data)
    }

    public func redeployVercel(projectPath: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["projectPath": projectPath])
        let req = try makeRequest(path: "/api/tools/vercel/redeploy", method: "POST", body: body, timeout: 60)
        _ = try await send(req)
    }

    public func provisionGeminiToVercel(
        gcpProjectId: String,
        projectPath: String,
        redeploy: Bool = true
    ) async throws {
        let payload: [String: Any] = [
            "gcpProjectId": gcpProjectId,
            "projectPath": projectPath,
            "environments": ["production", "preview"],
            "redeploy": redeploy,
        ]
        let body = try JSONSerialization.data(withJSONObject: payload)
        let req = try makeRequest(path: "/api/tools/vercel/provision-gemini", method: "POST", body: body, timeout: 90)
        _ = try await send(req)
    }

    public func fetchToneStatus(projectPath: String) async throws -> KliToneStatus {
        var comps = URLComponents()
        comps.path = "/api/tools/tone/status"
        comps.queryItems = [URLQueryItem(name: "projectPath", value: projectPath)]
        let req = try makeRequest(path: comps.string ?? "/api/tools/tone/status", timeout: 15)
        let data = try await send(req)
        return try decoder.decode(KliToneStatus.self, from: data)
    }

    public func applyTone(projectPath: String, archetype: String? = nil, useGlobalDefault: Bool = false) async throws {
        var payload: [String: Any] = [
            "projectPath": projectPath,
            "useGlobalDefault": useGlobalDefault,
        ]
        if let archetype, !archetype.isEmpty { payload["archetype"] = archetype }
        let body = try JSONSerialization.data(withJSONObject: payload)
        let req = try makeRequest(path: "/api/tools/tone/apply", method: "POST", body: body, timeout: 20)
        _ = try await send(req)
    }

    // MARK: - Git Diff & GitHub PR / CI Status

    public func fetchGitDiff(projectId: String, cwd: String? = nil) async throws -> KliGitDiffResponse {
        let encoded = projectId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? projectId
        var comps = URLComponents()
        comps.path = "/api/projects/\(encoded)/git-diff"
        if let cwd, !cwd.isEmpty {
            comps.queryItems = [URLQueryItem(name: "cwd", value: cwd)]
        }
        let req = try makeRequest(path: comps.string ?? "/api/projects/\(encoded)/git-diff", timeout: 15)
        let data = try await send(req)
        return try decoder.decode(KliGitDiffResponse.self, from: data)
    }

    public func fetchGithubStatus() async throws -> KliGithubStatus {
        let req = try makeRequest(path: "/api/github/status", timeout: 15)
        let data = try await send(req)
        return try decoder.decode(KliGithubStatus.self, from: data)
    }

    public func refreshGithubStatus() async throws -> KliGithubStatus? {
        let req = try makeRequest(path: "/api/github/refresh", method: "POST", body: Data("{}".utf8), timeout: 30)
        let data = try await send(req)
        return try? decoder.decode(KliGithubStatusEnvelope.self, from: data).state
    }

    public func patchGithubConfig(
        notifyOnCiFail: Bool? = nil,
        notifyOnCiPass: Bool? = nil,
        onlyWhenIdle: Bool? = nil
    ) async throws -> KliGithubStatus? {
        var payload: [String: Any] = [:]
        if let notifyOnCiFail { payload["notifyOnCiFail"] = notifyOnCiFail }
        if let notifyOnCiPass { payload["notifyOnCiPass"] = notifyOnCiPass }
        if let onlyWhenIdle { payload["onlyWhenIdle"] = onlyWhenIdle }
        let body = try JSONSerialization.data(withJSONObject: payload)
        let req = try makeRequest(path: "/api/github/config", method: "PATCH", body: body)
        let data = try await send(req)
        return try? decoder.decode(KliGithubStatusEnvelope.self, from: data).state
    }

    public func notifyGithubEvent(id: String) async throws -> KliGithubStatus? {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let req = try makeRequest(path: "/api/github/events/\(encoded)/notify", method: "POST", body: Data("{}".utf8))
        let data = try await send(req)
        return try? decoder.decode(KliGithubStatusEnvelope.self, from: data).state
    }

    // MARK: - Events WebSocket

    public func eventsWebSocketURL() -> URL? {
        guard var comps = URLComponents(url: config.baseURL, resolvingAgainstBaseURL: true) else {
            return nil
        }
        comps.scheme = (comps.scheme == "https") ? "wss" : "ws"
        comps.path = "/ws/events"
        if let token = config.authToken, !token.isEmpty {
            comps.queryItems = [URLQueryItem(name: "token", value: token)]
        }
        return comps.url
    }
}
