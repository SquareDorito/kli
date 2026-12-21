import AppKit
import KliCore
import SwiftUI

struct GitInspectorView: View {
    @Bindable var store: KliStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.kliTypography) private var typo

    @State private var selectedProjectId: String = ""
    @State private var diffData: KliGitDiffResponse?
    @State private var selectedFilePath: String?
    @State private var isLoading: Bool = false
    @State private var isRefreshingGh: Bool = false
    @State private var errorMessage: String?
    @State private var showHooksSection: Bool = false

    private var selectedProject: KliProject? {
        store.projects.first { $0.id == selectedProjectId } ?? store.activeProject
    }

    private var workerEntry: KliGithubWorkerEntry? {
        guard let active = store.activeSession else { return nil }
        return store.githubStatus?.workers?[active.tmuxName]
    }

    private var activeWorkerGit: KliWorkerGitInfo? {
        guard let git = workerEntry?.git, git.isGit == true else { return nil }
        // Only apply active worker's worktree cwd when viewing the active worker's project
        if let activeProj = store.activeProject, selectedProject?.id == activeProj.id {
            return git
        }
        return nil
    }

    private var activeWorkerGh: KliWorkerGithubInfo? {
        guard activeWorkerGit != nil else { return nil }
        return workerEntry?.github
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()

            if let errorMessage {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                    Text(errorMessage)
                        .font(typo.caption)
                        .lineLimit(2)
                    Spacer()
                    Button("Dismiss") { self.errorMessage = nil }
                        .buttonStyle(.borderless)
                        .font(typo.caption)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
                .background(Color.orange.opacity(0.12))
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let wGit = activeWorkerGit {
                        workerGitCard(wGit: wGit, wGh: activeWorkerGh)
                    }

                    ciHooksCard

                    if let data = diffData {
                        if !data.isGit {
                            Text("Selected project is not a git repository.")
                                .font(typo.subheadline)
                                .foregroundStyle(.secondary)
                                .padding(.vertical, 12)
                        } else {
                            if let commits = data.recentCommits, !commits.isEmpty {
                                recentCommitsCard(commits)
                            }
                            modifiedFilesCard(data)
                            if let rawDiff = data.diff, !rawDiff.isEmpty {
                                unifiedDiffCard(rawDiff)
                            }
                        }
                    } else if isLoading {
                        ProgressView("Loading git diff & PR status…")
                            .frame(maxWidth: .infinity, minHeight: 160)
                    }
                }
                .padding(14)
            }
        }
        .frame(width: 780, height: 600)
        .onAppear {
            if selectedProjectId.isEmpty {
                selectedProjectId = store.activeProject?.id ?? store.projects.first?.id ?? ""
            }
            Task {
                await loadDiff()
                if store.githubStatus == nil {
                    await store.refreshGithubStatus(force: false)
                }
            }
        }
        .onChange(of: selectedProjectId) { _, _ in
            selectedFilePath = nil
            Task { await loadDiff() }
        }
    }

    // MARK: - Header

    private var header: some View {
        HStack(spacing: 10) {
            Image(systemName: "point.topleft.down.curvedto.point.bottomright.up")
                .foregroundStyle(Color.accentColor)
            Text("Git & GitHub")
                .font(typo.headline)

            if let branch = activeWorkerGit?.branch ?? diffData?.branch, !branch.isEmpty {
                pill(branch, color: .accentColor)
            }

            if let adds = diffData?.additions, let dels = diffData?.deletions, (adds > 0 || dels > 0) {
                HStack(spacing: 4) {
                    Text("+\(adds)")
                        .foregroundStyle(Color(red: 0.37, green: 0.84, blue: 0.53))
                    Text("-\(dels)")
                        .foregroundStyle(Color(red: 1.0, green: 0.37, blue: 0.37))
                }
                .font(typo.badge)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(Color.secondary.opacity(0.12))
                .clipShape(RoundedRectangle(cornerRadius: 4))
            }

            Spacer()

            if !store.projects.isEmpty {
                Picker("Project", selection: $selectedProjectId) {
                    ForEach(store.projects) { proj in
                        Text(proj.displayName).tag(proj.id)
                    }
                }
                .labelsHidden()
                .frame(width: 150)
            }

            Button {
                Task { await refreshAll() }
            } label: {
                if isLoading || isRefreshingGh {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "arrow.clockwise")
                }
            }
            .buttonStyle(.borderless)
            .help("Refresh git diff, worktrees & GitHub PR/CI status")

            Button("Done") { dismiss() }
                .keyboardShortcut(.escape, modifiers: [])
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    // MARK: - Active Worker Git & PR Card

    private func workerGitCard(wGit: KliWorkerGitInfo, wGh: KliWorkerGithubInfo?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(wGit.isWorktree == true ? "Active Worker Worktree" : "Active Worker Branch")
                    .font(typo.sectionHeader)
                    .foregroundStyle(.secondary)
                if let sha = wGit.headSha, !sha.isEmpty {
                    pill(sha, color: .secondary)
                }
                if (wGit.ahead ?? 0) > 0 {
                    pill("↑\(wGit.ahead ?? 0)", color: .green)
                }
                if (wGit.behind ?? 0) > 0 {
                    pill("↓\(wGit.behind ?? 0)", color: .orange)
                }
                if let compare = wGit.compareRef, !compare.isEmpty, ((wGit.ahead ?? 0) > 0 || (wGit.behind ?? 0) > 0) {
                    Text("vs \(compare)")
                        .font(typo.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                let dirty = wGit.dirtyCount ?? 0
                Text(
                    dirty == 0
                        ? "Working tree clean"
                        : "\(dirty) dirty (\(wGit.stagedCount ?? 0) staged · \(wGit.unstagedCount ?? 0) mod · \(wGit.untrackedCount ?? 0) new)"
                )
                .font(typo.caption)
                .foregroundStyle(.secondary)
            }

            if let pr = wGh?.pr {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Button {
                            if let url = URL(string: pr.url) {
                                NSWorkspace.shared.open(url)
                            }
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "arrow.triangle.pull")
                                Text("#\(pr.number) \(pr.title)")
                                    .lineLimit(1)
                                Image(systemName: "arrow.up.right.square")
                            }
                            .font(typo.bodyMedium)
                            .foregroundStyle(Color.accentColor)
                        }
                        .buttonStyle(.borderless)

                        Spacer()

                        if pr.isDraft == true { pill("draft", color: .secondary) }
                        if let rev = pr.reviewDecision, !rev.isEmpty {
                            pill(rev.lowercased(), color: rev == "APPROVED" ? .green : .orange)
                        }
                        if let ci = wGh?.ciState, !ci.isEmpty {
                            let counts = (wGh?.totalChecks ?? 0) > 0
                                ? " (\(wGh?.passingCount ?? 0)/\(wGh?.totalChecks ?? 0))"
                                : ""
                            pill("CI: \(ci)\(counts)", color: ciColor(ci))
                        }
                    }

                    if let checks = wGh?.checks, !checks.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(checks) { chk in
                                HStack(spacing: 6) {
                                    Image(systemName: ciSymbol(chk.state))
                                        .foregroundStyle(ciColor(chk.state))
                                    Text(chk.name)
                                        .font(typo.caption)
                                        .lineLimit(1)
                                    Spacer()
                                    if let urlStr = chk.url, let url = URL(string: urlStr) {
                                        Button("Logs") { NSWorkspace.shared.open(url) }
                                            .buttonStyle(.borderless)
                                            .font(typo.caption)
                                            .foregroundStyle(Color.accentColor)
                                    }
                                }
                            }
                        }
                        .padding(.top, 4)
                    }
                }
                .padding(10)
                .background(Color.secondary.opacity(0.06))
                .clipShape(RoundedRectangle(cornerRadius: 6))
            } else if let run = wGh?.latestRun {
                HStack(spacing: 8) {
                    if let urlStr = run.url, let url = URL(string: urlStr) {
                        Button(run.name) { NSWorkspace.shared.open(url) }
                            .buttonStyle(.borderless)
                            .font(typo.bodyMedium)
                            .foregroundStyle(Color.accentColor)
                    } else {
                        Text(run.name)
                            .font(typo.bodyMedium)
                    }
                    Spacer()
                    if let ci = wGh?.ciState {
                        pill("CI: \(ci)", color: ciColor(ci))
                    }
                }
                .padding(8)
                .background(Color.secondary.opacity(0.06))
                .clipShape(RoundedRectangle(cornerRadius: 6))
            }
        }
        .padding(10)
        .background(Color.secondary.opacity(0.07))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    // MARK: - CI Worker Hooks

    private var ciHooksCard: some View {
        let cfg = store.githubStatus?.config
        let events = store.githubStatus?.events ?? []
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) {
                    showHooksSection.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: showHooksSection ? "chevron.down" : "chevron.right")
                        .foregroundStyle(.secondary)
                    Text("CI Worker Auto-Notify Hooks")
                        .font(typo.sectionHeader)
                        .foregroundStyle(.secondary)
                    if store.githubStatus?.ghAvailable == false {
                        pill("gh cli offline", color: .orange)
                    }
                    if !events.isEmpty {
                        pill("\(events.count) recent", color: .secondary)
                    }
                    Spacer()
                }
            }
            .buttonStyle(.plain)

            if showHooksSection {
                HStack(spacing: 16) {
                    Toggle("Notify on CI fail", isOn: Binding(
                        get: { cfg?.notifyOnCiFail ?? true },
                        set: { store.patchGithubConfig(notifyOnCiFail: $0) }
                    ))
                    Toggle("Notify on CI pass", isOn: Binding(
                        get: { cfg?.notifyOnCiPass ?? true },
                        set: { store.patchGithubConfig(notifyOnCiPass: $0) }
                    ))
                    Toggle("Queue until idle", isOn: Binding(
                        get: { cfg?.onlyWhenIdle ?? true },
                        set: { store.patchGithubConfig(onlyWhenIdle: $0) }
                    ))
                }
                .font(typo.caption)

                if !events.isEmpty {
                    Divider()
                    ForEach(events.prefix(5)) { ev in
                        HStack(spacing: 8) {
                            Image(systemName: ciSymbol(ev.ciState))
                                .foregroundStyle(ciColor(ev.ciState))
                            Button(ev.workerLabel ?? ev.tmuxName ?? "worker") {
                                if let name = ev.tmuxName {
                                    store.selectSession(name)
                                    dismiss()
                                }
                            }
                            .buttonStyle(.borderless)
                            .font(typo.captionMedium)
                            .foregroundStyle(Color.accentColor)
                            Text("· \(ev.prNumber != nil ? "PR #\(ev.prNumber!)" : (ev.branch ?? "")) · \(ev.status ?? "")")
                                .font(typo.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                            Spacer()
                            Button("Notify Now") {
                                store.notifyGithubEvent(id: ev.id)
                            }
                            .controlSize(.small)
                        }
                    }
                }
            }
        }
        .padding(10)
        .background(Color.secondary.opacity(0.06))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    // MARK: - Latest Commits

    private func recentCommitsCard(_ commits: [KliGitCommit]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Latest Commits")
                .font(typo.sectionHeader)
                .foregroundStyle(.secondary)

            ForEach(commits) { commit in
                HStack(spacing: 8) {
                    Text(commit.sha)
                        .font(typo.badge)
                        .foregroundStyle(Color.accentColor)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Color.accentColor.opacity(0.14))
                        .clipShape(RoundedRectangle(cornerRadius: 4))
                    Text(commit.subject)
                        .font(typo.font(delta: -0.5))
                        .lineLimit(1)
                    Spacer()
                    if let time = commit.relativeTime, !time.isEmpty {
                        Text(time)
                            .font(typo.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
        .padding(10)
        .background(Color.secondary.opacity(0.06))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    // MARK: - Modified Files

    private func modifiedFilesCard(_ data: KliGitDiffResponse) -> some View {
        let files = data.files ?? []
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Modified Files (\(files.count))")
                    .font(typo.sectionHeader)
                    .foregroundStyle(.secondary)
                Spacer()
                if selectedFilePath != nil {
                    Button("Show All Diffs") {
                        selectedFilePath = nil
                    }
                    .buttonStyle(.borderless)
                    .font(typo.caption)
                    .foregroundStyle(Color.accentColor)
                }
            }

            if files.isEmpty {
                Text("Working tree clean")
                    .font(typo.caption)
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 4)
            } else {
                ForEach(files) { file in
                    let isSelected = selectedFilePath == file.path
                    Button {
                        selectedFilePath = isSelected ? nil : file.path
                    } label: {
                        HStack(spacing: 8) {
                            Text(file.status)
                                .font(typo.micro)
                                .foregroundStyle(statusBadgeColor(file.status))
                                .frame(width: 22, alignment: .center)
                                .padding(.vertical, 1)
                                .background(statusBadgeColor(file.status).opacity(0.16))
                                .clipShape(RoundedRectangle(cornerRadius: 3))
                            Text(file.path)
                                .font(typo.mono(delta: -1.0))
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Spacer()
                            if let add = file.additions, add > 0 {
                                Text("+\(add)")
                                    .font(typo.badge)
                                    .foregroundStyle(Color(red: 0.37, green: 0.84, blue: 0.53))
                            }
                            if let del = file.deletions, del > 0 {
                                Text("-\(del)")
                                    .font(typo.badge)
                                    .foregroundStyle(Color(red: 1.0, green: 0.37, blue: 0.37))
                            }
                        }
                        .padding(.horizontal, 6)
                        .padding(.vertical, 4)
                        .background(isSelected ? Color.accentColor.opacity(0.15) : Color.clear)
                        .clipShape(RoundedRectangle(cornerRadius: 5))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(10)
        .background(Color.secondary.opacity(0.06))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    // MARK: - Unified Diff

    private func unifiedDiffCard(_ rawDiff: String) -> some View {
        let filteredDiff = filterDiff(rawDiff, filePath: selectedFilePath)
        let lines = filteredDiff.split(separator: "\n", omittingEmptySubsequences: false).prefix(900)

        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(selectedFilePath != nil ? "Unified Diff — \(selectedFilePath!)" : "Unified Diff")
                    .font(typo.sectionHeader)
                    .foregroundStyle(.secondary)
                Spacer()
                if filteredDiff.split(separator: "\n").count > 900 {
                    Text("Truncated to 900 lines")
                        .font(typo.caption)
                        .foregroundStyle(.secondary)
                }
            }

            ScrollView(.horizontal, showsIndicators: true) {
                LazyVStack(alignment: .leading, spacing: 1) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, sub in
                        let line = String(sub)
                        Text(line.isEmpty ? " " : line)
                            .font(typo.mono(delta: -1.5))
                            .foregroundStyle(diffLineForeground(line))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 0.5)
                            .background(diffLineBackground(line))
                    }
                }
                .textSelection(.enabled)
            }
            .padding(8)
            .background(Color.black.opacity(0.18))
            .clipShape(RoundedRectangle(cornerRadius: 6))
        }
    }

    private func filterDiff(_ rawDiff: String, filePath: String?) -> String {
        guard let filePath, !filePath.isEmpty else { return rawDiff }
        let chunks = rawDiff.components(separatedBy: "\ndiff --git ")
        var matched: [String] = []
        for (idx, chunk) in chunks.enumerated() {
            let full = idx == 0 ? chunk : "diff --git \(chunk)"
            if full.contains(" b/\(filePath)\n") || full.contains(" a/\(filePath) ") || full.hasPrefix("diff --git a/\(filePath) ") {
                matched.append(full)
            }
        }
        return matched.isEmpty ? rawDiff : matched.joined(separator: "\n")
    }

    // MARK: - Data Loading

    private func loadDiff() async {
        guard let proj = selectedProject else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            diffData = try await store.api.fetchGitDiff(projectId: proj.id, cwd: activeWorkerGit?.cwd)
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func refreshAll() async {
        isRefreshingGh = true
        defer { isRefreshingGh = false }
        await loadDiff()
        await store.refreshGithubStatus(force: true)
    }

    // MARK: - Helpers

    private func pill(_ text: String, color: Color) -> some View {
        Text(text)
            .font(typo.badge)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(color.opacity(0.16))
            .foregroundStyle(color)
            .clipShape(RoundedRectangle(cornerRadius: 4))
    }

    private func ciColor(_ state: String?) -> Color {
        switch (state ?? "").lowercased() {
        case "passing", "success": Color(red: 0.37, green: 0.84, blue: 0.53)
        case "failing", "failure", "error": Color(red: 1.0, green: 0.37, blue: 0.37)
        case "pending", "in_progress", "queued": .orange
        default: .secondary
        }
    }

    private func ciSymbol(_ state: String?) -> String {
        switch (state ?? "").lowercased() {
        case "passing", "success": "checkmark.circle.fill"
        case "failing", "failure", "error": "xmark.circle.fill"
        default: "clock.fill"
        }
    }

    private func statusBadgeColor(_ status: String) -> Color {
        switch status.first {
        case "A", "?": Color(red: 0.37, green: 0.84, blue: 0.53)
        case "D": Color(red: 1.0, green: 0.37, blue: 0.37)
        case "R": Color(red: 0.69, green: 0.69, blue: 1.0)
        default: .orange
        }
    }

    private func diffLineForeground(_ line: String) -> Color {
        if line.hasPrefix("+++") || line.hasPrefix("---") || line.hasPrefix("diff ") || line.hasPrefix("index ") {
            return .secondary
        }
        if line.hasPrefix("@@") {
            return Color(red: 0.37, green: 0.84, blue: 1.0)
        }
        if line.hasPrefix("+") {
            return Color(red: 0.45, green: 0.92, blue: 0.62)
        }
        if line.hasPrefix("-") {
            return Color(red: 1.0, green: 0.48, blue: 0.48)
        }
        return .primary
    }

    private func diffLineBackground(_ line: String) -> Color {
        if line.hasPrefix("+++") || line.hasPrefix("---") { return .clear }
        if line.hasPrefix("+") { return Color.green.opacity(0.11) }
        if line.hasPrefix("-") { return Color.red.opacity(0.11) }
        if line.hasPrefix("@@") { return Color.cyan.opacity(0.08) }
        return .clear
    }
}
