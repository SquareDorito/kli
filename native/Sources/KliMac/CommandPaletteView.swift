import AppKit
import KliCore
import SwiftUI

struct CommandPaletteItem: Identifiable {
    let id: String
    let title: String
    let subtitle: String
    let icon: String
    let badge: String?
    let action: () -> Void
}

struct CommandPaletteView: View {
    @Bindable var store: KliStore
    let onAddProject: () -> Void
    let onToggleTheme: () -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.kliTypography) private var typo
    @State private var query: String = ""
    @State private var selectedIndex: Int = 0
    @FocusState private var isSearchFocused: Bool

    private var allItems: [CommandPaletteItem] {
        var items: [CommandPaletteItem] = []

        // Workers first for fastest jump
        for sess in store.visibleWorkers {
            let proj = store.projects.first {
                $0.id == sess.projectId || (sess.projectId == nil && $0.path == sess.projectPath)
            }
            let status = sess.isSuspended ? "sleeping" : store.status(for: sess.tmuxName)
            items.append(
                CommandPaletteItem(
                    id: "worker-\(sess.tmuxName)",
                    title: sess.label,
                    subtitle: "\(proj?.displayName ?? "Standalone") • \(status)",
                    icon: sess.isSuspended ? "moon.fill" : "terminal",
                    badge: sess.providerTag,
                    action: {
                        store.selectSession(sess.tmuxName)
                        dismiss()
                    }
                )
            )
        }

        // Core Actions
        items.append(
            CommandPaletteItem(
                id: "act-new-worker",
                title: "New Worker",
                subtitle: "Spawn an agy, Codex, or shell worker",
                icon: "plus.circle",
                badge: "⌘N",
                action: {
                    dismiss()
                    store.showNewWorkerSheet = true
                }
            )
        )
        items.append(
            CommandPaletteItem(
                id: "act-git-inspector",
                title: "Open Git & PR Inspector",
                subtitle: "View branch, +/- diffstat, latest commits, PR & CI checks",
                icon: "point.topleft.down.curvedto.point.bottomright.up",
                badge: "⌘G",
                action: {
                    dismiss()
                    store.showGitInspector = true
                }
            )
        )
        items.append(
            CommandPaletteItem(
                id: "act-prompt-composer",
                title: "Open Floating Prompt Composer",
                subtitle: "Write multiline prompts with image/file attachments for active worker",
                icon: "square.and.pencil",
                badge: "⌘E",
                action: {
                    dismiss()
                    store.showPromptComposer = true
                }
            )
        )
        items.append(
            CommandPaletteItem(
                id: "act-tasks-messages",
                title: "Open Tasks & Worker Messages",
                subtitle: "Manage shared tasks and message agy/codex workers",
                icon: "checklist",
                badge: "⌘T",
                action: {
                    dismiss()
                    store.showTasksDrawer = true
                }
            )
        )
        items.append(
            CommandPaletteItem(
                id: "act-dev-tools",
                title: "Open Dev Tools (Docker, Vercel, GCP, Servers)",
                subtitle: "Manage dev servers, containers, deployments & cloud keys",
                icon: "wrench.and.screwdriver",
                badge: "⌘D",
                action: {
                    dismiss()
                    store.showDevToolsSheet = true
                }
            )
        )
        items.append(
            CommandPaletteItem(
                id: "act-add-project",
                title: "Add Project Folder…",
                subtitle: "Pick a local folder to add to KLI sidebar",
                icon: "folder.badge.plus",
                badge: "⌘⇧O",
                action: {
                    dismiss()
                    DispatchQueue.main.async { onAddProject() }
                }
            )
        )
        if let active = store.activeSession {
            if active.isSuspended {
                items.append(
                    CommandPaletteItem(
                        id: "act-restart-active",
                        title: "Restart / Wake Active Worker",
                        subtitle: "Resume sleeping worker \(active.label)",
                        icon: "arrow.triangle.2.circlepath",
                        badge: nil,
                        action: {
                            store.restartSession(active.tmuxName)
                            dismiss()
                        }
                    )
                )
            } else {
                items.append(
                    CommandPaletteItem(
                        id: "act-compact",
                        title: "Compact Active Worker",
                        subtitle: "Send /compact to \(active.label)",
                        icon: "arrow.down.right.and.arrow.up.left",
                        badge: "⌘⇧C",
                        action: {
                            store.compactSession(active.tmuxName)
                            dismiss()
                        }
                    )
                )
                items.append(
                    CommandPaletteItem(
                        id: "act-sleep-active",
                        title: "Sleep Active Worker",
                        subtitle: "Suspend \(active.label) to save memory",
                        icon: "moon",
                        badge: nil,
                        action: {
                            store.suspendSession(active.tmuxName)
                            dismiss()
                        }
                    )
                )
            }
            items.append(
                CommandPaletteItem(
                    id: "act-kill-active",
                    title: "Kill Active Worker",
                    subtitle: "Close and remove \(active.label)",
                    icon: "xmark.circle",
                    badge: "⌘W",
                    action: {
                        store.killSession(active.tmuxName)
                        dismiss()
                    }
                )
            )
        }
        items.append(
            CommandPaletteItem(
                id: "act-sleep-idle",
                title: "Sleep All Idle Workers",
                subtitle: "Suspend idle workers across all projects",
                icon: "moon.zzz",
                badge: nil,
                action: {
                    store.suspendIdleSessions()
                    dismiss()
                }
            )
        )
        items.append(
            CommandPaletteItem(
                id: "act-theme",
                title: "Toggle Dark / Light Mode",
                subtitle: "Switch KliMac + tmux palette",
                icon: "circle.lefthalf.filled",
                badge: nil,
                action: {
                    onToggleTheme()
                    dismiss()
                }
            )
        )
        items.append(
            CommandPaletteItem(
                id: "act-web-ui",
                title: "Open KLI in Browser",
                subtitle: store.serverURL.absoluteString,
                icon: "safari",
                badge: nil,
                action: {
                    NSWorkspace.shared.open(store.serverURL)
                    dismiss()
                }
            )
        )
        items.append(
            CommandPaletteItem(
                id: "act-refresh",
                title: "Refresh Projects, Workers & Ports",
                subtitle: "Reconcile live tmux sessions and listening ports",
                icon: "arrow.clockwise",
                badge: "⌘R",
                action: {
                    Task {
                        await store.refresh(reconcile: true)
                        await store.refreshPorts()
                    }
                    dismiss()
                }
            )
        )

        return items
    }

    private var filtered: [CommandPaletteItem] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return allItems }
        return allItems.filter { item in
            let haystack = "\(item.title) \(item.subtitle) \(item.badge ?? "")".lowercased()
            if haystack.contains(q) { return true }
            // Subsequence fuzzy match
            var qi = q.startIndex
            for ch in haystack where qi < q.endIndex && ch == q[qi] {
                qi = q.index(after: qi)
            }
            return qi == q.endIndex
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                TextField("Jump to worker or run a command…", text: $query)
                    .textFieldStyle(.plain)
                    .font(typo.font(delta: 1.0))
                    .focused($isSearchFocused)
                    .onSubmit {
                        runSelected()
                    }
                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.borderless)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)

            Divider()

            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(Array(filtered.enumerated()), id: \.element.id) { idx, item in
                            Button {
                                item.action()
                            } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: item.icon)
                                        .font(.system(size: 13))
                                        .foregroundStyle(idx == selectedIndex ? Color.accentColor : .secondary)
                                        .frame(width: 20)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(item.title)
                                            .font(typo.bodyMedium)
                                            .lineLimit(1)
                                        Text(item.subtitle)
                                            .font(typo.caption)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                    if let badge = item.badge {
                                        Text(badge)
                                            .font(typo.badge)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(Color.secondary.opacity(0.16))
                                            .clipShape(RoundedRectangle(cornerRadius: 4))
                                    }
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(
                                    idx == selectedIndex
                                        ? Color.accentColor.opacity(0.16)
                                        : Color.clear
                                )
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .id(item.id)
                            .onHover { hovering in
                                if hovering { selectedIndex = idx }
                            }
                        }
                    }
                    .padding(8)
                }
                .onChange(of: selectedIndex) { _, next in
                    if filtered.indices.contains(next) {
                        proxy.scrollTo(filtered[next].id, anchor: .center)
                    }
                }
            }
        }
        .frame(width: 540, height: 390)
        .onAppear {
            isSearchFocused = true
            selectedIndex = 0
        }
        .onChange(of: query) { _, _ in
            selectedIndex = 0
        }
        .onKeyPress(.downArrow) {
            if !filtered.isEmpty {
                selectedIndex = (selectedIndex + 1) % filtered.count
            }
            return .handled
        }
        .onKeyPress(.upArrow) {
            if !filtered.isEmpty {
                selectedIndex = (selectedIndex - 1 + filtered.count) % filtered.count
            }
            return .handled
        }
        .onKeyPress(.escape) {
            dismiss()
            return .handled
        }
    }

    private func runSelected() {
        guard filtered.indices.contains(selectedIndex) else { return }
        filtered[selectedIndex].action()
    }
}
