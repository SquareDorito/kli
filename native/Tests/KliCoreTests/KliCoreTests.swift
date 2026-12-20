import Foundation
import Testing
@testable import KliCore

@Test func decodesProjectsSessionsAndUsageSnapshot() throws {
    let json = """
    {
      "projects": [
        {
          "id": "proj_kli",
          "name": "kli",
          "path": "/Users/knoh/data/kli",
          "branch": "main",
          "dirtyCount": 2
        }
      ],
      "sessions": [
        {
          "tmuxName": "kli_kli_5c9f",
          "label": "audit kli perf",
          "projectId": "proj_kli",
          "kind": "agy",
          "backend": "tmux",
          "suspended": false
        },
        {
          "tmuxName": "kli_project_4a72",
          "label": "~ atlas",
          "projectId": null,
          "kind": "codex",
          "backend": "tmux",
          "suspended": false
        }
      ],
      "usage": {
        "fiveHour": { "pct": 12.5, "resetText": "2h 10m", "source": "usage" },
        "weekly": { "pct": 44.0, "resetText": "3d 4h", "source": "usage" },
        "sessions": {
          "kli_kli_5c9f": { "status": "green", "contextPct": 31.2 },
          "kli_project_4a72": { "status": "blue", "contextPct": 18.0 }
        }
      }
    }
    """

    let data = try #require(json.data(using: .utf8))
    let decoded = try JSONDecoder().decode(KliProjectsResponse.self, from: data)
    #expect(decoded.projects.count == 1)
    #expect(decoded.projects[0].displayName == "kli")
    #expect(decoded.sessions.count == 2)
    #expect(decoded.sessions[0].providerTag == "agy")
    #expect(decoded.sessions[1].providerTag == "codex")
    #expect(decoded.usage?.sessions?["kli_kli_5c9f"]?.status == "green")
    #expect(decoded.usage?.fiveHour?.pct == 12.5)
}
