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

@Test func decodesGitDiffAndGithubStatus() throws {
    let diffJson = """
    {
      "isGit": true,
      "branch": "main",
      "dirtyCount": 1,
      "additions": 42,
      "deletions": 7,
      "recentCommits": [
        { "sha": "8109f5a", "subject": "feat(native): bind Command Palette", "relativeTime": "3 minutes ago", "author": "knoh" }
      ],
      "files": [
        { "status": "M", "path": "native/Sources/KliMac/WorkspaceView.swift", "additions": 42, "deletions": 7 }
      ],
      "diff": "diff --git a/a b/a\\n+hello"
    }
    """
    let diff = try JSONDecoder().decode(KliGitDiffResponse.self, from: #require(diffJson.data(using: .utf8)))
    #expect(diff.isGit == true)
    #expect(diff.additions == 42)
    #expect(diff.recentCommits?.first?.sha == "8109f5a")
    #expect(diff.files?.first?.path == "native/Sources/KliMac/WorkspaceView.swift")

    let ghJson = """
    {
      "config": { "enabled": true, "notifyOnCiFail": true, "notifyOnCiPass": false, "onlyWhenIdle": true },
      "ghAvailable": true,
      "workers": {
        "kli_kli_5c9f": {
          "git": { "isGit": true, "branch": "main", "headSha": "8109f5a", "ahead": 1, "behind": 0, "dirtyCount": 0 },
          "github": {
            "ciState": "passing",
            "totalChecks": 2,
            "passingCount": 2,
            "pr": { "number": 12, "title": "Native macOS app", "url": "https://github.com/example/kli/pull/12", "isDraft": false },
            "checks": [
              { "name": "build", "state": "passing", "url": "https://github.com/example/kli/actions/runs/1" }
            ]
          }
        }
      },
      "events": []
    }
    """
    let gh = try JSONDecoder().decode(KliGithubStatus.self, from: #require(ghJson.data(using: .utf8)))
    #expect(gh.ghAvailable == true)
    #expect(gh.workers?["kli_kli_5c9f"]?.github?.pr?.number == 12)
    #expect(gh.workers?["kli_kli_5c9f"]?.github?.ciState == "passing")
}

@Test func decodesDevMonitorTasksAndMessages() throws {
    let monitorJson = """
    {
      "config": { "enabled": true, "autoForward": false, "autoTriage": true, "onlyWhenIdle": true },
      "triageAvailable": true,
      "unreadCount": 1,
      "errors": [
        {
          "id": "err1",
          "ts": 1766270000000,
          "serverLabel": "kli dev",
          "headline": "TypeError: Cannot read properties of undefined",
          "snippet": "at App.jsx:42",
          "forwarded": false,
          "status": "new",
          "triage": { "severity": "high", "summary": "Missing null guard", "likelyFile": "src/App.jsx", "suggestedFix": "Add optional chaining" }
        }
      ]
    }
    """
    let monitor = try JSONDecoder().decode(KliDevMonitorState.self, from: #require(monitorJson.data(using: .utf8)))
    #expect(monitor.unreadCount == 1)
    #expect(monitor.errors.first?.triage?.likelyFile == "src/App.jsx")

    let tasksJson = """
    {
      "tasks": [
        { "id": "task_1", "title": "Fix Shift+Enter", "status": "in_progress", "priority": "high", "assignee": "kli_kli_5c9f" }
      ]
    }
    """
    let tasks = try JSONDecoder().decode(KliTasksResponse.self, from: #require(tasksJson.data(using: .utf8))).tasks
    #expect(tasks.count == 1)
    #expect(tasks[0].status == "in_progress")

    let msgsJson = """
    {
      "messages": [
        { "id": "m1", "ts": 1766270000000, "fromLabel": "codex worker", "toTmuxName": "kli_kli_5c9f", "toLabel": "build klimac core", "message": "API ready" }
      ]
    }
    """
    let msgs = try JSONDecoder().decode(KliWorkerMessagesResponse.self, from: #require(msgsJson.data(using: .utf8))).messages
    #expect(msgs.count == 1)
    #expect(msgs[0].message == "API ready")
}
