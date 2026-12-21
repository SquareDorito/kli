import AppKit
import KliCore
import SwiftUI

struct DevToolsView: View {
    @Bindable var store: KliStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.kliTypography) private var typo

    enum ToolTab: String, CaseIterable, Identifiable {
        case servers = "Dev Servers"
        case errors = "Errors"
        case docker = "Docker"
        case vercel = "Vercel"
        case gcpTone = "GCP & Tone"

        var id: String { rawValue }
    }

    @State private var selectedTab: ToolTab = .servers
    @State private var selectedProjectId: String = ""

    @State private var devServers: KliDevServersResponse?
    @State private var dockerStatus: KliDockerStatus?
    @State private var vercelStatus: KliVercelStatus?
    @State private var gcpResponse: KliGcpProjectsResponse?
    @State private var toneStatus: KliToneStatus?

    @State private var isLoading: Bool = false
    @State private var statusBanner: String?
    @State private var errorMessage: String?

    @State private var gcpProjectForGemini: String = ""
    @State private var isProvisioningGemini: Bool = false

    private var selectedProject: KliProject? {
        store.projects.first { $0.id == selectedProjectId } ?? store.activeProject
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

            if let statusBanner {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(.green)
                    Text(statusBanner)
                        .font(typo.caption)
                    Spacer()
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
                .background(Color.green.opacity(0.12))
            }

            Group {
                switch selectedTab {
                case .servers:
                    serversTab
                case .errors:
                    errorsTab
                case .docker:
                    dockerTab
                case .vercel:
                    vercelTab
                case .gcpTone:
                    gcpToneTab
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(width: 720, height: 520)
        .onAppear {
            if selectedProjectId.isEmpty {
                selectedProjectId = store.activeProject?.id ?? store.projects.first?.id ?? ""
            }
            Task { await loadCurrentTab() }
        }
        .onChange(of: selectedTab) { _, _ in
            errorMessage = nil
            statusBanner = nil
            Task { await loadCurrentTab() }
        }
        .onChange(of: selectedProjectId) { _, _ in
            if selectedTab == .vercel || selectedTab == .gcpTone {
                Task { await loadCurrentTab() }
            }
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            Image(systemName: "wrench.and.screwdriver")
                .foregroundStyle(Color.accentColor)
            Text("Dev Tools")
                .font(typo.headline)

            Picker("", selection: $selectedTab) {
                ForEach(ToolTab.allCases) { tab in
                    if tab == .errors, let count = store.devMonitor?.errors.count, count > 0 {
                        Text("Errors (\(count))").tag(tab)
                    } else {
                        Text(tab.rawValue).tag(tab)
                    }
                }
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: 420)

            Spacer()

            if !store.projects.isEmpty {
                Picker("Project", selection: $selectedProjectId) {
                    ForEach(store.projects) { proj in
                        Text(proj.displayName).tag(proj.id)
                    }
                }
                .labelsHidden()
                .frame(width: 135)
            }

            Button {
                Task { await loadCurrentTab() }
            } label: {
                if isLoading {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "arrow.clockwise")
                }
            }
            .buttonStyle(.borderless)
            .help("Refresh")

            Button("Done") { dismiss() }
                .keyboardShortcut(.escape, modifiers: [])
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    // MARK: - Dev Servers Tab

    private var serversTab: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let devServers {
                    Text("Project Dev Servers")
                        .font(typo.sectionHeader)
                        .foregroundStyle(.secondary)

                    ForEach(devServers.projects) { proj in
                        HStack(spacing: 10) {
                            Circle()
                                .fill(proj.runningServers.isEmpty ? Color.secondary.opacity(0.4) : Color.green)
                                .frame(width: 8, height: 8)
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Text(proj.projectName)
                                        .font(typo.bodyMedium)
                                    if let fw = proj.framework, !fw.isEmpty {
                                        pill(fw, color: .secondary)
                                    }
                                    ForEach(proj.runningServers) { srv in
                                        if let port = srv.port {
                                            Button(":\(port)") {
                                                if let url = URL(string: "http://localhost:\(port)") {
                                                    NSWorkspace.shared.open(url)
                                                }
                                            }
                                            .buttonStyle(.borderless)
                                            .font(typo.mono(delta: -1.5, weight: .semibold))
                                            .foregroundStyle(Color.accentColor)
                                        }
                                    }
                                }
                                Text(proj.savedCommand?.isEmpty == false ? proj.savedCommand! : (proj.defaultCommand ?? proj.projectPath))
                                    .font(typo.mono(delta: -1.5))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            if proj.runningServers.isEmpty {
                                Button("Start") {
                                    runDevServerAction(projectId: proj.projectId, action: "start")
                                }
                                .controlSize(.small)
                                .buttonStyle(.borderedProminent)
                            } else {
                                Button("Restart") {
                                    runDevServerAction(projectId: proj.projectId, action: "restart")
                                }
                                .controlSize(.small)
                                Button("Stop") {
                                    runDevServerAction(projectId: proj.projectId, action: "stop")
                                }
                                .controlSize(.small)
                            }
                        }
                        .padding(10)
                        .background(Color.secondary.opacity(0.07))
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                    }

                    if !devServers.unassignedServers.isEmpty {
                        Text("Other Listening Local Servers")
                            .font(typo.sectionHeader)
                            .foregroundStyle(.secondary)
                            .padding(.top, 6)

                        ForEach(devServers.unassignedServers) { srv in
                            HStack(spacing: 10) {
                                if let port = srv.port {
                                    Button(":\(port)") {
                                        if let url = URL(string: "http://localhost:\(port)") {
                                            NSWorkspace.shared.open(url)
                                        }
                                    }
                                    .buttonStyle(.borderless)
                                    .font(typo.mono(delta: -1.5, weight: .semibold))
                                    .foregroundStyle(Color.accentColor)
                                }
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(srv.command ?? "process")
                                        .font(typo.font(delta: -1.0, weight: .medium))
                                    Text(srv.cwd ?? srv.cmdline ?? "")
                                        .font(typo.mono(delta: -2.0))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                Spacer()
                                if let pid = srv.pid {
                                    Text("PID \(pid)")
                                        .font(typo.mono(delta: -2.0))
                                        .foregroundStyle(.secondary)
                                    Button("Kill", role: .destructive) {
                                        Task {
                                            do {
                                                try await store.api.killLocalServer(pid: pid)
                                                statusBanner = "Killed PID \(pid)"
                                                await loadDevServers()
                                                await store.refreshPorts()
                                            } catch {
                                                errorMessage = error.localizedDescription
                                            }
                                        }
                                    }
                                    .controlSize(.small)
                                }
                            }
                            .padding(8)
                            .background(Color.secondary.opacity(0.05))
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                        }
                    }
                } else if isLoading {
                    ProgressView("Scanning dev servers & ports…")
                        .frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(14)
        }
    }

    // MARK: - Dev Log Errors Tab

    private var errorsTab: some View {
        let monitor = store.devMonitor
        let cfg = monitor?.config
        let errors = monitor?.errors ?? []

        return ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                // Config bar
                HStack(spacing: 12) {
                    Toggle("Monitor", isOn: Binding(
                        get: { cfg?.enabled ?? true },
                        set: { store.patchDevMonitorConfig(enabled: $0) }
                    ))
                    Toggle("Auto-Forward", isOn: Binding(
                        get: { cfg?.autoForward ?? false },
                        set: { store.patchDevMonitorConfig(autoForward: $0) }
                    ))
                    Toggle("Gemini Triage", isOn: Binding(
                        get: { cfg?.autoTriage ?? true },
                        set: { store.patchDevMonitorConfig(autoTriage: $0) }
                    ))
                    Toggle("Idle Only", isOn: Binding(
                        get: { cfg?.onlyWhenIdle ?? true },
                        set: { store.patchDevMonitorConfig(onlyWhenIdle: $0) }
                    ))
                    Spacer()
                    if !errors.isEmpty {
                        Button("Clear All") {
                            store.clearDevErrors()
                            statusBanner = "Cleared dev error log"
                        }
                        .controlSize(.small)
                    }
                }
                .font(typo.caption)
                .padding(10)
                .background(Color.secondary.opacity(0.08))
                .clipShape(RoundedRectangle(cornerRadius: 8))

                if errors.isEmpty {
                    VStack(spacing: 6) {
                        Text("No dev server errors captured.")
                            .font(typo.subheadline)
                            .foregroundStyle(.secondary)
                        Text("Start a managed dev server in the Dev Servers tab — stack traces & build failures will stream here automatically.")
                            .font(typo.caption)
                            .foregroundStyle(.tertiary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 36)
                } else {
                    ForEach(errors) { err in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 6) {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .foregroundStyle(.orange)
                                Text(err.headline)
                                    .font(typo.bodyMedium)
                                    .lineLimit(2)
                                Spacer()
                                if let label = err.serverLabel, !label.isEmpty {
                                    pill(label, color: .secondary)
                                }
                                if err.forwarded == true {
                                    pill("forwarded", color: .green)
                                } else if let st = err.status, !st.isEmpty {
                                    pill(st, color: .orange)
                                }
                            }

                            if let triage = err.triage, let summary = triage.summary, !summary.isEmpty {
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        pill("Gemini \(triage.severity ?? "triage")", color: .accentColor)
                                        if let file = triage.likelyFile, !file.isEmpty {
                                            Text(file)
                                                .font(typo.mono(delta: -2.0))
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                    Text(summary)
                                        .font(typo.caption)
                                    if let fix = triage.suggestedFix, !fix.isEmpty {
                                        Text("Fix hint: \(fix)")
                                            .font(typo.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                .padding(8)
                                .background(Color.accentColor.opacity(0.08))
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                            }

                            if let snippet = err.snippet, !snippet.isEmpty {
                                Text(snippet)
                                    .font(typo.mono(delta: -2.0))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(8)
                                    .textSelection(.enabled)
                                    .padding(8)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(Color.black.opacity(0.16))
                                    .clipShape(RoundedRectangle(cornerRadius: 6))
                            }

                            HStack(spacing: 8) {
                                if let active = store.activeSession {
                                    Button("Send to \(active.label)") {
                                        Task {
                                            do {
                                                try await store.forwardDevError(id: err.id, targetTmuxName: active.tmuxName)
                                                statusBanner = "Forwarded error to \(active.label)"
                                            } catch {
                                                errorMessage = error.localizedDescription
                                            }
                                        }
                                    }
                                    .buttonStyle(.borderedProminent)
                                    .controlSize(.small)
                                }

                                if monitor?.triageAvailable == true && err.triage == nil {
                                    Button(err.triageStatus == "pending" ? "Triaging…" : "Gemini Triage") {
                                        Task {
                                            do {
                                                try await store.triageDevError(id: err.id)
                                                statusBanner = "Gemini triage completed"
                                            } catch {
                                                errorMessage = error.localizedDescription
                                            }
                                        }
                                    }
                                    .disabled(err.triageStatus == "pending")
                                    .controlSize(.small)
                                }

                                Spacer()

                                Button("Dismiss") {
                                    store.dismissDevError(id: err.id)
                                }
                                .buttonStyle(.borderless)
                                .font(typo.caption)
                                .foregroundStyle(.secondary)
                            }
                        }
                        .padding(10)
                        .background(Color.secondary.opacity(0.07))
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                    }
                }
            }
            .padding(14)
        }
    }

    // MARK: - Docker Tab

    private var dockerTab: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let docker = dockerStatus {
                    HStack {
                        Circle()
                            .fill(docker.running ? Color.green : Color.orange)
                            .frame(width: 9, height: 9)
                        Text(docker.running ? "Docker Daemon Running" : "Docker Daemon Stopped")
                            .font(typo.bodySemibold)
                        Spacer()
                        if !docker.running, let app = docker.desktopApp {
                            Button("Launch \(app)") {
                                Task {
                                    do {
                                        try await store.api.startDockerDaemon()
                                        statusBanner = "Launching \(app)…"
                                    } catch {
                                        errorMessage = error.localizedDescription
                                    }
                                }
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                        }
                    }
                    .padding(10)
                    .background(Color.secondary.opacity(0.08))
                    .clipShape(RoundedRectangle(cornerRadius: 8))

                    if let err = docker.error, !docker.running {
                        Text(err)
                            .font(typo.caption)
                            .foregroundStyle(.secondary)
                    }

                    if docker.running && docker.containers.isEmpty {
                        Text("No Docker containers found (`docker ps -a`).")
                            .font(typo.subheadline)
                            .foregroundStyle(.secondary)
                            .padding(.top, 12)
                    }

                    ForEach(docker.containers) { c in
                        HStack(spacing: 10) {
                            Circle()
                                .fill(c.running ? Color.green : Color.secondary.opacity(0.4))
                                .frame(width: 8, height: 8)
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Text(c.name)
                                        .font(typo.bodyMedium)
                                    pill(c.state, color: c.running ? .green : .secondary)
                                }
                                Text("\(c.image) • \(c.status)")
                                    .font(typo.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                if !c.ports.isEmpty {
                                    Text(c.ports)
                                        .font(typo.mono(delta: -2.0))
                                        .foregroundStyle(.tertiary)
                                        .lineLimit(1)
                                }
                            }
                            Spacer()
                            if c.running {
                                Button("Logs") {
                                    openDockerLogsWorker(container: c)
                                }
                                .controlSize(.small)
                                Button("Restart") {
                                    runDockerAction(id: c.id, action: "restart")
                                }
                                .controlSize(.small)
                                Button("Stop") {
                                    runDockerAction(id: c.id, action: "stop")
                                }
                                .controlSize(.small)
                            } else {
                                Button("Start") {
                                    runDockerAction(id: c.id, action: "start")
                                }
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                            }
                        }
                        .padding(10)
                        .background(Color.secondary.opacity(0.07))
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                    }
                } else if isLoading {
                    ProgressView("Querying Docker…")
                        .frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(14)
        }
    }

    // MARK: - Vercel Tab

    private var vercelTab: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let vercel = vercelStatus {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(vercel.project ?? selectedProject?.displayName ?? "Vercel Project")
                                .font(typo.title)
                            if let ctx = vercel.contextName {
                                Text("Team / Scope: \(ctx)")
                                    .font(typo.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        Button("Redeploy Latest") {
                            guard let path = selectedProject?.path else { return }
                            Task {
                                isLoading = true
                                defer { isLoading = false }
                                do {
                                    try await store.api.redeployVercel(projectPath: path)
                                    statusBanner = "Triggered Vercel redeploy"
                                    await loadVercel()
                                } catch {
                                    errorMessage = error.localizedDescription
                                }
                            }
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                    }
                    .padding(10)
                    .background(Color.secondary.opacity(0.08))
                    .clipShape(RoundedRectangle(cornerRadius: 8))

                    // Free-tier Gemini Key -> Vercel atomic flow
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Provision Free-Tier Gemini Key → Vercel (Zero-Leak)")
                            .font(typo.sectionHeader)
                        HStack {
                            TextField("Unbilled GCP Project ID (e.g. my-free-proj)", text: $gcpProjectForGemini)
                                .textFieldStyle(.roundedBorder)
                            Button(isProvisioningGemini ? "Provisioning…" : "Mint & Pipe to Vercel") {
                                guard let path = selectedProject?.path, !gcpProjectForGemini.trimmingCharacters(in: .whitespaces).isEmpty else { return }
                                Task {
                                    isProvisioningGemini = true
                                    defer { isProvisioningGemini = false }
                                    do {
                                        try await store.api.provisionGeminiToVercel(
                                            gcpProjectId: gcpProjectForGemini.trimmingCharacters(in: .whitespaces),
                                            projectPath: path,
                                            redeploy: true
                                        )
                                        statusBanner = "Minted unbilled Gemini key & updated Vercel GEMINI_API_KEY"
                                        await loadVercel()
                                    } catch {
                                        errorMessage = error.localizedDescription
                                    }
                                }
                            }
                            .disabled(isProvisioningGemini || gcpProjectForGemini.trimmingCharacters(in: .whitespaces).isEmpty)
                            .controlSize(.small)
                        }
                    }
                    .padding(10)
                    .background(Color.secondary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 8))

                    if let names = vercel.envVarNames, !names.isEmpty {
                        Text("Environment Variables (\(names.count)) — names only")
                            .font(typo.sectionHeader)
                            .foregroundStyle(.secondary)
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(names, id: \.self) { name in
                                    pill(name, color: .accentColor)
                                }
                            }
                        }
                    }

                    Text("Recent Deployments")
                        .font(typo.sectionHeader)
                        .foregroundStyle(.secondary)

                    if let deps = vercel.deployments, !deps.isEmpty {
                        ForEach(deps.prefix(8)) { dep in
                            HStack(spacing: 10) {
                                pill(dep.state ?? "UNKNOWN", color: deploymentColor(dep.state))
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(dep.gitCommitMessage ?? dep.url ?? dep.name ?? "Deployment")
                                        .font(typo.font(delta: -0.5, weight: .medium))
                                        .lineLimit(1)
                                    Text([dep.target, dep.gitBranch, dep.gitCommitSha].compactMap { $0 }.joined(separator: " • "))
                                        .font(typo.mono(delta: -2.0))
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                if let urlStr = dep.url, let url = URL(string: urlStr) {
                                    Button("Open") {
                                        NSWorkspace.shared.open(url)
                                    }
                                    .controlSize(.small)
                                }
                            }
                            .padding(8)
                            .background(Color.secondary.opacity(0.06))
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                        }
                    } else {
                        Text(vercel.deploymentsError ?? "No deployments returned for this project.")
                            .font(typo.caption)
                            .foregroundStyle(.secondary)
                    }
                } else if isLoading {
                    ProgressView("Checking Vercel status for \(selectedProject?.displayName ?? "project")…")
                        .frame(maxWidth: .infinity, minHeight: 200)
                } else {
                    Text("Select a Vercel-linked project and click Refresh.")
                        .font(typo.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(14)
        }
    }

    // MARK: - GCP & Tone Tab

    private var gcpToneTab: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                // Tone section
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Tone Design System — \(selectedProject?.displayName ?? "")")
                            .font(typo.font(delta: -0.5, weight: .semibold))
                        Spacer()
                        if let picker = toneStatus?.pickerUrl, let url = URL(string: picker) {
                            Button("Open Tone Picker") { NSWorkspace.shared.open(url) }
                                .controlSize(.small)
                        }
                        Button("Apply Default Tone") {
                            guard let path = selectedProject?.path else { return }
                            Task {
                                do {
                                    try await store.api.applyTone(projectPath: path, useGlobalDefault: true)
                                    statusBanner = "Applied Tone DESIGN.md + design/tokens.css"
                                    await loadGcpAndTone()
                                } catch {
                                    errorMessage = error.localizedDescription
                                }
                            }
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                    }

                    if let proj = toneStatus?.project {
                        HStack(spacing: 8) {
                            pill(proj.hasDesignMd ? "DESIGN.md ✓" : "DESIGN.md missing", color: proj.hasDesignMd ? .green : .orange)
                            pill(proj.hasTokensCss ? "tokens.css ✓" : "tokens.css missing", color: proj.hasTokensCss ? .green : .orange)
                            if let archs = toneStatus?.archetypes, !archs.isEmpty {
                                Text("\(archs.count) presets available")
                                    .font(typo.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                .padding(10)
                .background(Color.secondary.opacity(0.07))
                .clipShape(RoundedRectangle(cornerRadius: 8))

                // GCP section
                HStack {
                    Text("GCP Projects")
                        .font(typo.font(delta: -0.5, weight: .semibold))
                    if let acct = gcpResponse?.activeAccount {
                        Text("(\(acct))")
                            .font(typo.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if let unbilled = gcpResponse?.unbilledCount {
                        pill("\(unbilled) unbilled", color: .green)
                    }
                }

                if let gcp = gcpResponse {
                    ForEach(gcp.projects) { proj in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(proj.projectId)
                                    .font(typo.mono(delta: -0.5, weight: .medium))
                                if let name = proj.name, name != proj.projectId {
                                    Text(name)
                                        .font(typo.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            if proj.freeTierEligible == true {
                                pill("Free Tier (Unbilled)", color: .green)
                                Button("Use for Vercel") {
                                    gcpProjectForGemini = proj.projectId
                                    selectedTab = .vercel
                                }
                                .controlSize(.small)
                            } else if proj.billingEnabled == true {
                                pill("Billed", color: .orange)
                            } else {
                                pill("Unknown billing", color: .secondary)
                            }
                        }
                        .padding(8)
                        .background(Color.secondary.opacity(0.06))
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                    }
                } else if isLoading {
                    ProgressView("Querying gcloud projects & billing…")
                        .frame(maxWidth: .infinity, minHeight: 140)
                }
            }
            .padding(14)
        }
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

    private func deploymentColor(_ state: String?) -> Color {
        switch (state ?? "").uppercased() {
        case "READY": .green
        case "ERROR", "CANCELED": .red
        case "BUILDING", "INITIALIZING", "QUEUED": .orange
        default: .secondary
        }
    }

    private func loadCurrentTab() async {
        switch selectedTab {
        case .servers: await loadDevServers()
        case .errors: await store.refreshDevMonitor()
        case .docker: await loadDocker()
        case .vercel: await loadVercel()
        case .gcpTone: await loadGcpAndTone()
        }
    }

    private func loadDevServers() async {
        isLoading = true
        defer { isLoading = false }
        do {
            devServers = try await store.api.fetchDevServers()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func loadDocker() async {
        isLoading = true
        defer { isLoading = false }
        do {
            dockerStatus = try await store.api.fetchDockerStatus()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func loadVercel() async {
        guard let path = selectedProject?.path else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            vercelStatus = try await store.api.fetchVercelStatus(projectPath: path)
            errorMessage = nil
        } catch {
            vercelStatus = nil
            errorMessage = error.localizedDescription
        }
    }

    private func loadGcpAndTone() async {
        isLoading = true
        defer { isLoading = false }
        if let path = selectedProject?.path {
            toneStatus = try? await store.api.fetchToneStatus(projectPath: path)
        }
        do {
            gcpResponse = try await store.api.fetchGcpProjects()
            if gcpProjectForGemini.isEmpty,
               let firstFree = gcpResponse?.projects.first(where: { $0.freeTierEligible == true })
            {
                gcpProjectForGemini = firstFree.projectId
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func runDevServerAction(projectId: String, action: String) {
        Task {
            isLoading = true
            defer { isLoading = false }
            do {
                try await store.api.devServerAction(projectId: projectId, action: action)
                statusBanner = "Dev server \(action) succeeded"
                await loadDevServers()
                await store.refreshPorts()
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func runDockerAction(id: String, action: String) {
        Task {
            isLoading = true
            defer { isLoading = false }
            do {
                try await store.api.dockerContainerAction(id: id, action: action)
                statusBanner = "Container \(action) succeeded"
                await loadDocker()
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func openDockerLogsWorker(container: KliDockerContainer) {
        Task {
            do {
                let req = KliCreateSessionRequest(
                    projectId: selectedProject?.id,
                    useHomeDir: selectedProject == nil ? true : nil,
                    label: "docker \(container.name)",
                    kind: "shell",
                    backend: "tmux",
                    initialPrompt: nil
                )
                let sess = try await store.createSession(req)
                // Send docker logs command via keys
                let encoded = sess.tmuxName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sess.tmuxName
                if let url = URL(string: "/api/sessions/\(encoded)/keys", relativeTo: store.serverURL) {
                    var r = URLRequest(url: url)
                    r.httpMethod = "POST"
                    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    if let tok = UserDefaults.standard.string(forKey: "kli-auth-token"), !tok.isEmpty {
                        r.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
                    }
                    r.httpBody = try? JSONSerialization.data(withJSONObject: [
                        "keys": "docker logs -f --tail 100 \(container.name)\r",
                    ])
                    _ = try? await URLSession.shared.data(for: r)
                }
                dismiss()
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }
}
