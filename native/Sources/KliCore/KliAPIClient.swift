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

    private func makeRequest(path: String, method: String = "GET", body: Data? = nil) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: config.baseURL) else {
            throw KliAPIError.invalidURL
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 12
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
            let msg = String(data: data, encoding: .utf8) ?? "Unknown error"
            throw KliAPIError.serverError(http.statusCode, msg)
        }
        return data
    }

    public func fetchProjects(reconcile: Bool = false) async throws -> KliProjectsResponse {
        let path = reconcile ? "/api/projects" : "/api/projects?reconcile=0"
        let req = try makeRequest(path: path)
        let data = try await send(req)
        return try decoder.decode(KliProjectsResponse.self, from: data)
    }

    public func createSession(_ payload: KliCreateSessionRequest) async throws -> KliSession {
        let body = try JSONEncoder().encode(payload)
        let req = try makeRequest(path: "/api/sessions", method: "POST", body: body)
        let data = try await send(req)
        return try decoder.decode(KliCreateSessionResponse.self, from: data).session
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

    public func updateUsageConfig(enabled: Bool? = nil, thresholdPct: Int? = nil) async throws -> KliUsageSnapshot? {
        var payload: [String: Any] = [:]
        if let enabled { payload["autocompactEnabled"] = enabled }
        if let thresholdPct { payload["autocompactThresholdPct"] = thresholdPct }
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
