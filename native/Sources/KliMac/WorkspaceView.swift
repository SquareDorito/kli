import GhosttyTerminal
import KliCore
import SwiftUI

struct WorkspaceView: View {
    @Bindable var store: KliStore
    @StateObject private var pool = GhosttySessionPool()
    @State private var tokenDraft: String = ""
    @State private var serverURLDraft: String = "http://127.0.0.1:3001"
    @State private var fontSize: Float = 12.5

    var body: some View {
        NavigationSplitView {
            sidebar
                .navigationSplitViewColumnWidth(min: 220, ideal: 268, max: 360)
        } detail: {
            terminalStage
        }
        .onChange(of: store.activeSessionName) { _, _ in
            syncActiveSurface()
        }
        .onChange(of: store.sessions) { _, nextSessions in
            let liveNames = Set(nextSessions.filter { !$0.isSuspended }.map(\.tmuxName))
            pool.prune(liveSessionNames: liveNames)
            syncActiveSurface()
        }
        .onAppear {
            syncActiveSurface()
        }
        .sheet(isPresented: $store.needsAuth) {
            authSheet
        }
    }

    private func syncActiveSurface() {
        guard let active = store.activeSession, !active.isSuspended else { return }
        guard (active.backend ?? "tmux") == "tmux" else { return }
        pool.activate(session: active, fontSize: fontSize)
    }

    private var sidebar: some View {
        List {
            ForEach(store.projects) { project in
                let workers = store.visibleWorkers.filter {
                    $0.projectId == project.id || ($0.projectId == nil && $0.projectPath == project.path)
                }
                Section {
                    ForEach(workers) { sess in
                        workerRow(sess, project: project)
                    }
                } header: {
                    HStack(spacing: 6) {
                        Text(project.displayName)
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                        Spacer()
                        if let branch = project.branch, !branch.isEmpty {
                            Text(branch)
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundStyle(.tertiary)
                                .lineLimit(1)
                        }
                    }
                }
            }

            let orphans = store.visibleWorkers.filter { sess in
                !store.projects.contains { p in
                    p.id == sess.projectId || (sess.projectId == nil && p.path == sess.projectPath)
                }
            }
            if !orphans.isEmpty {
                Section("Standalone") {
                    ForEach(orphans) { sess in
                        workerRow(sess, project: nil)
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .toolbar {
            ToolbarItem(placement: .automatic) {
                Button {
                    Task { await store.refresh(reconcile: true) }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .help("Refresh projects & workers")
            }
        }
    }

    private func workerRow(_ sess: KliSession, project: KliProject?) -> some View {
        let isActive = sess.tmuxName == store.activeSessionName
        let st = store.status(for: sess.tmuxName)
        var display = sess.label
        if let project {
            if display.hasPrefix("\(project.name) ") {
                display = String(display.dropFirst(project.name.count + 1))
            } else if let alias = project.alias, !alias.isEmpty, display.hasPrefix("\(alias) ") {
                display = String(display.dropFirst(alias.count + 1))
            }
        }

        return HStack(spacing: 6) {
            if sess.isSuspended {
                Image(systemName: "moon.fill")
                    .font(.system(size: 9))
                    .foregroundStyle(.secondary)
            } else {
                Circle()
                    .fill(statusColor(st))
                    .frame(width: 7, height: 7)
            }

            Text(sess.providerTag)
                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                .padding(.horizontal, 4)
                .padding(.vertical, 1)
                .background(providerColor(sess.providerTag).opacity(0.18))
                .foregroundStyle(providerColor(sess.providerTag))
                .clipShape(RoundedRectangle(cornerRadius: 4))

            Text(display)
                .font(.system(size: 12.5))
                .lineLimit(1)
                .truncationMode(.tail)
                .opacity(sess.isSuspended ? 0.6 : 1)

            Spacer(minLength: 4)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .listRowBackground(
            isActive
                ? RoundedRectangle(cornerRadius: 6).fill(Color.accentColor.opacity(0.18))
                : nil
        )
        .onTapGesture {
            store.selectSession(sess.tmuxName)
        }
        .contextMenu {
            if !sess.isSuspended {
                Button("Sleep Worker") { store.suspendSession(sess.tmuxName) }
                Button("Restart Worker") {
                    pool.evict(sess.tmuxName)
                    store.restartSession(sess.tmuxName)
                }
            }
            Divider()
            Button("Kill Worker", role: .destructive) {
                pool.evict(sess.tmuxName)
                store.killSession(sess.tmuxName)
            }
        }
    }

    private var terminalStage: some View {
        VStack(spacing: 0) {
            if let active = store.activeSession {
                HStack(spacing: 8) {
                    Circle()
                        .fill(statusColor(store.status(for: active.tmuxName)))
                        .frame(width: 8, height: 8)
                    Text(active.label)
                        .font(.system(size: 13, weight: .medium))
                        .lineLimit(1)
                    Text(active.providerTag)
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .foregroundStyle(.secondary)
                    Spacer()
                    if let pct = store.usage?.sessions?[active.tmuxName]?.contextPct {
                        Text("ctx \(Int(pct.rounded()))%")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(.secondary)
                    }
                    Button {
                        pool.evict(active.tmuxName)
                        store.restartSession(active.tmuxName)
                    } label: {
                        Image(systemName: "arrow.triangle.2.circlepath")
                    }
                    .buttonStyle(.borderless)
                    .help("Restart worker")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(Color(nsColor: .windowBackgroundColor))

                Divider()
            }

            ZStack {
                Color(red: 0.149, green: 0.149, blue: 0.149) // #262626

                ForEach(pool.entries) { entry in
                    let isVisible = entry.id == store.activeSessionName
                    TerminalSurfaceView(context: entry.state)
                        .opacity(isVisible ? 1 : 0)
                        .allowsHitTesting(isVisible)
                }

                if store.activeSession == nil {
                    VStack(spacing: 8) {
                        Text("KLI Native (libghostty M0 Spike)")
                            .font(.headline)
                        Text(store.lastError ?? "Select a worker from the sidebar to attach via Metal.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private var authSheet: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Connect to KLI Server")
                .font(.headline)
            TextField("Server URL", text: $serverURLDraft)
                .textFieldStyle(.roundedBorder)
            SecureField("KLI Auth Token / PIN", text: $tokenDraft)
                .textFieldStyle(.roundedBorder)
            HStack {
                Spacer()
                Button("Connect") {
                    if let url = URL(string: serverURLDraft.trimmingCharacters(in: .whitespacesAndNewlines)) {
                        UserDefaults.standard.set(tokenDraft, forKey: "kli-auth-token")
                        UserDefaults.standard.set(url.absoluteString, forKey: "kli-server-url")
                        store.configure(baseURL: url, authToken: tokenDraft)
                    }
                }
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 340)
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "red": Color(red: 1.0, green: 0.37, blue: 0.37)
        case "blue": Color(red: 0.37, green: 0.84, blue: 1.0)
        case "green": Color(red: 0.37, green: 0.84, blue: 0.53)
        case "bg": Color(red: 0.69, green: 0.69, blue: 1.0)
        default: .secondary
        }
    }

    private func providerColor(_ tag: String) -> Color {
        switch tag {
        case "codex": Color(red: 0.37, green: 0.84, blue: 0.53)
        case "sh": .secondary
        default: Color(red: 0.0, green: 0.85, blue: 0.95)
        }
    }
}
