import AppKit
import GhosttyTerminal
import KliCore
import SwiftUI
import UniformTypeIdentifiers

struct WorkspaceView: View {
    @Bindable var store: KliStore
    @Environment(\.kliTypography) private var typo
    @AppStorage("kli-theme") private var themeName: String = "dark"
    @AppStorage("kli-term-font-family") private var fontFamily: String = ""
    @AppStorage("kli-term-font-size") private var fontSize: Double = 12
    @AppStorage("kli-term-padding-x") private var paddingX: Double = 12
    @AppStorage("kli-term-padding-y") private var paddingY: Double = 10
    @AppStorage("kli-term-cursor-style") private var cursorStyle: String = "bar"
    @AppStorage("kli-term-cursor-blink") private var cursorBlink: Bool = true
    @AppStorage("kli-collapsed-projects") private var collapsedProjectsRaw: String = ""

    @StateObject private var pool = GhosttySessionPool()
    @State private var showCompactPopover: Bool = false
    @State private var codexPctDraft: Double = 80
    @State private var tokenDraft: String = ""
    @State private var serverURLDraft: String = "http://127.0.0.1:3001"

    // Inline worker rename & project alias state
    @State private var renamingSessionName: String?
    @State private var renameDraft: String = ""
    @State private var restartingSessionName: String?
    @State private var keyMonitor: Any?
    @State private var editingAliasProject: KliProject?
    @State private var aliasDraft: String = ""
    @State private var restartingLocalServer: Bool = false
    @State private var dragTargetProjectId: String?
    @State private var dragTargetWorkerName: String?
    @State private var draggingPayload: String?
    @State private var hoveredWorkerName: String?
    @State private var hoveredProjectId: String?
    @State private var projectPendingClose: KliProject?
    @State private var workerPendingKill: KliSession?
    @State private var promptDraft: String = ""
    @State private var isTerminalDropTargeted: Bool = false
    @State private var mediaToast: String?

    private var isDark: Bool { themeName != "light" }

    private var collapsedProjects: Set<String> {
        Set(collapsedProjectsRaw.split(separator: ",").map(String.init))
    }

    private func toggleProjectCollapsed(_ id: String) {
        var set = collapsedProjects
        if set.contains(id) {
            set.remove(id)
        } else {
            set.insert(id)
        }
        collapsedProjectsRaw = set.sorted().joined(separator: ",")
    }

    // KLI surface colors matched to client/src/index.css
    private var bgSidebar: Color {
        isDark ? Color(red: 0.129, green: 0.129, blue: 0.129) : Color(red: 0.918, green: 0.941, blue: 0.957)
    }
    private var bgHeader: Color {
        isDark ? Color(red: 0.129, green: 0.129, blue: 0.129) : Color(red: 0.929, green: 0.949, blue: 0.965)
    }
    private var bgTerminal: Color {
        isDark ? Color(red: 0.149, green: 0.149, blue: 0.149) : Color.white
    }
    private var accentCyan: Color {
        isDark ? Color(red: 0.0, green: 1.0, blue: 1.0) : Color(red: 0.0, green: 0.373, blue: 0.529)
    }
    private var borderSubtle: Color {
        isDark ? Color(red: 0.20, green: 0.20, blue: 0.20) : Color(red: 0.827, green: 0.875, blue: 0.910)
    }

    var body: some View {
        NavigationSplitView {
            sidebar
                .navigationSplitViewColumnWidth(min: 225, ideal: 274, max: 360)
        } detail: {
            terminalStage
        }
        .navigationTitle("")
        .preferredColorScheme(isDark ? .dark : .light)
        .tint(accentCyan)
        .onChange(of: store.activeSessionName) { _, _ in
            renamingSessionName = nil
            syncActiveSurface()
        }
        .onChange(of: store.sessions) { _, nextSessions in
            let liveNames = Set(nextSessions.filter { !$0.isSuspended }.map(\.tmuxName))
            pool.prune(liveSessionNames: liveNames)
            syncActiveSurface()
        }
        .onChange(of: store.sessionReloadGeneration) { _, _ in
            syncActiveSurface()
        }
        .onChange(of: themeName) { _, nextTheme in
            let dark = nextTheme != "light"
            KliTerminalTheme.applyFromDefaults()
            store.setTheme(dark ? "dark" : "light")
        }
        .onChange(of: fontFamily) { _, _ in
            KliTerminalTheme.applyFromDefaults()
        }
        .onChange(of: cursorStyle) { _, _ in
            KliTerminalTheme.applyFromDefaults()
        }
        .onChange(of: cursorBlink) { _, _ in
            KliTerminalTheme.applyFromDefaults()
        }
        .onChange(of: fontSize) { _, nextSize in
            let clamped = Float(min(24, max(9, nextSize)))
            KliTerminalTheme.applyFromDefaults()
            pool.updateFontSize(clamped)
        }
        .onAppear {
            KliTerminalTheme.applyFromDefaults()
            syncActiveSurface()
            installShortcutMonitor()
        }
        .onDisappear {
            if let keyMonitor {
                NSEvent.removeMonitor(keyMonitor)
                self.keyMonitor = nil
            }
        }
        .onChange(of: store.showCommandPalette) { wasOpen, isOpen in
            if wasOpen && !isOpen { refocusTerminalSoon() }
        }
        .onChange(of: store.showGitInspector) { wasOpen, isOpen in
            if wasOpen && !isOpen { refocusTerminalSoon() }
        }
        .onChange(of: store.showDevToolsSheet) { wasOpen, isOpen in
            if wasOpen && !isOpen { refocusTerminalSoon() }
        }
        .onChange(of: store.showNewWorkerSheet) { wasOpen, isOpen in
            if wasOpen && !isOpen { refocusTerminalSoon() }
        }
        .onChange(of: store.showPromptComposer) { wasOpen, isOpen in
            if wasOpen && !isOpen { refocusTerminalSoon() }
        }
        .onChange(of: store.showTasksDrawer) { wasOpen, isOpen in
            if wasOpen && !isOpen { refocusTerminalSoon() }
        }
        .sheet(isPresented: $store.needsAuth) {
            authSheet
                .kliAppTypography()
        }
        .sheet(isPresented: $store.showNewWorkerSheet) {
            NewWorkerSheet(store: store)
                .kliAppTypography()
        }
        .sheet(isPresented: $store.showCommandPalette) {
            CommandPaletteView(
                store: store,
                onAddProject: { pickAndAddProject() },
                onToggleTheme: { themeName = isDark ? "light" : "dark" }
            )
            .kliAppTypography()
        }
        .sheet(isPresented: $store.showDevToolsSheet) {
            DevToolsView(store: store)
                .kliAppTypography()
        }
        .sheet(isPresented: $store.showGitInspector) {
            GitInspectorView(store: store)
                .kliAppTypography()
        }
        .sheet(isPresented: $store.showPromptComposer) {
            PromptComposerView(
                store: store,
                draft: $promptDraft,
                onSendToActiveSurface: { text, submit in
                    guard let active = store.activeSessionName else { return false }
                    guard pool.paste(text: text, to: active) else { return false }
                    if submit {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                            pool.sendEnter(to: active)
                        }
                    }
                    return true
                }
            )
            .kliAppTypography()
        }
        .sheet(isPresented: $store.showTasksDrawer) {
            TasksMessagesView(store: store)
                .kliAppTypography()
        }
        .sheet(item: $editingAliasProject) { proj in
            projectAliasSheet(for: proj)
                .kliAppTypography()
        }
        .alert(
            projectPendingClose.map { "Close \"\($0.displayName)\"?" } ?? "Close Project?",
            isPresented: Binding(
                get: { projectPendingClose != nil },
                set: { if !$0 { projectPendingClose = nil } }
            ),
            presenting: projectPendingClose
        ) { project in
            Button("Close Project & Workers", role: .destructive) {
                closeProject(project)
                projectPendingClose = nil
            }
            Button("Cancel", role: .cancel) {
                projectPendingClose = nil
            }
        } message: { project in
            let count = workersForProject(project).count
            Text(
                count == 1
                    ? "This will close the project and terminate its 1 worker."
                    : "This will close the project and terminate all \(count) workers in it."
            )
        }
        .alert(
            workerPendingKill.map { "Close worker \"\($0.label)\"?" } ?? "Close Worker?",
            isPresented: Binding(
                get: { workerPendingKill != nil },
                set: { if !$0 { workerPendingKill = nil } }
            ),
            presenting: workerPendingKill
        ) { sess in
            Button("Close Worker", role: .destructive) {
                killWorker(sess.tmuxName)
                workerPendingKill = nil
            }
            Button("Cancel", role: .cancel) {
                workerPendingKill = nil
            }
        } message: { sess in
            if !sess.isSuspended && store.status(for: sess.tmuxName) == "green" {
                Text("This worker is currently running. Closing it will stop in-progress work.")
            } else {
                Text("This will terminate the worker session.")
            }
        }
    }

    private func refocusTerminalSoon() {
        DispatchQueue.main.async {
            syncActiveSurface()
        }
    }

    private func showMediaToast(_ message: String) {
        mediaToast = message
        Task {
            try? await Task.sleep(for: .seconds(2.2))
            if mediaToast == message {
                mediaToast = nil
            }
        }
    }

    private func pasteIntoActiveTerminal(_ text: String, toast: String? = nil) {
        guard let active = store.activeSessionName else { return }
        if !pool.paste(text: text, to: active) {
            Task { try? await store.api.sendKeys(active, keys: text, enter: false, preferAgy: true) }
        }
        if let toast {
            showMediaToast(toast)
        }
    }

    private func installShortcutMonitor() {
        guard keyMonitor == nil else { return }
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [store, pool] event in
            let mods = event.modifierFlags.intersection([.command, .shift, .option, .control])
            let key = event.charactersIgnoringModifiers?.lowercased()

            // Global KliMac shortcuts (work even when cursor is inside Ghostty terminal)
            if mods == [.command], key == "q" {
                MainActor.assumeIsolated { NSApplication.shared.terminate(nil) }
                return nil
            }
            if mods == [.command, .shift], key == "p" {
                MainActor.assumeIsolated { store.showCommandPalette.toggle() }
                return nil
            }
            if mods == [.command], key == "g" {
                MainActor.assumeIsolated { store.showGitInspector.toggle() }
                return nil
            }
            if mods == [.command], key == "d" {
                MainActor.assumeIsolated { store.showDevToolsSheet.toggle() }
                return nil
            }
            if mods == [.command], key == "e" {
                MainActor.assumeIsolated { store.showPromptComposer.toggle() }
                return nil
            }
            if mods == [.command], key == "t" {
                MainActor.assumeIsolated { store.showTasksDrawer.toggle() }
                return nil
            }

            let hasModalOrTextField = MainActor.assumeIsolated {
                store.showCommandPalette || store.showNewWorkerSheet
                    || store.showDevToolsSheet || store.showGitInspector
                    || store.showPromptComposer || store.showTasksDrawer
                    || store.needsAuth
                    || (NSApp.keyWindow?.firstResponder is NSTextView)
            }

            if !hasModalOrTextField {
                if mods == [.command], key == "n" {
                    MainActor.assumeIsolated { store.openNewWorker(projectId: nil) }
                    return nil
                }

                if mods == [.command], key == "w" {
                    let handled = MainActor.assumeIsolated { () -> Bool in
                        guard let active = store.activeSession else { return false }
                        workerPendingKill = active
                        return true
                    }
                    if handled { return nil }
                }

                // Shift+Enter (36 = Return, 76 = Keypad Enter) -> send ESC+CR (\x1b\r) for newline in agy & codex
                if (event.keyCode == 36 || event.keyCode == 76), mods == [.shift] {
                    let handled = MainActor.assumeIsolated { () -> Bool in
                        guard let active = store.activeSessionName else { return false }
                        return pool.sendShiftEnter(to: active)
                    }
                    if handled { return nil }
                }

                // Cmd+V with screenshot/image or Finder files on clipboard -> save & inject path into terminal
                if mods == [.command], key == "v" {
                    let pastedMedia = MainActor.assumeIsolated { () -> Bool in
                        guard let active = store.activeSessionName,
                              let media = KliMediaPaste.pasteableMediaFromClipboard()
                        else { return false }
                        if !pool.paste(text: media.text, to: active) {
                            Task { try? await store.api.sendKeys(active, keys: media.text, enter: false, preferAgy: true) }
                        }
                        showMediaToast(media.summary)
                        return true
                    }
                    if pastedMedia { return nil }
                }

                // Typing into a completed (blue) worker acknowledges it immediately
                if mods.isDisjoint(with: [.command, .control, .option]) {
                    MainActor.assumeIsolated { store.acknowledgeActiveIfBlue() }
                }

                // Arrow key navigation (126 = Up, 125 = Down) — works even while terminal has focus
                if event.keyCode == 126 || event.keyCode == 125 {
                    let delta = event.keyCode == 126 ? -1 : 1
                    if mods == [.control, .shift] {
                        MainActor.assumeIsolated { store.stepProject(delta: delta) }
                        return nil
                    }
                    if mods == [.control] {
                        MainActor.assumeIsolated { store.stepWorkerInProject(delta: delta) }
                        return nil
                    }
                }
            }
            return event
        }
    }

    private func kickstartLocalServer() {
        restartingLocalServer = true
        Task.detached {
            let uid = getuid()
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/bin/launchctl")
            proc.arguments = ["kickstart", "-k", "gui/\(uid)/com.kli.server"]
            try? proc.run()
            proc.waitUntilExit()
            try? await Task.sleep(for: .milliseconds(1200))
            await MainActor.run {
                restartingLocalServer = false
                Task {
                    await store.refresh(reconcile: true)
                    await store.refreshPorts()
                }
            }
        }
    }

    private func syncActiveSurface() {
        guard let active = store.activeSession, !active.isSuspended else { return }
        guard restartingSessionName != active.tmuxName else { return }
        guard (active.backend ?? "tmux") == "tmux" else { return }
        pool.activate(session: active, fontSize: Float(fontSize))
    }

    private func workersForProject(_ project: KliProject) -> [KliSession] {
        store.visibleWorkers.filter {
            $0.projectId == project.id || ($0.projectId == nil && $0.projectPath == project.path)
        }
    }

    private func requestCloseProject(_ project: KliProject) {
        if workersForProject(project).isEmpty {
            closeProject(project)
        } else {
            projectPendingClose = project
        }
    }

    private func closeProject(_ project: KliProject) {
        for w in workersForProject(project) {
            pool.evict(w.tmuxName)
        }
        store.removeProject(id: project.id)
    }

    private func killWorker(_ tmuxName: String) {
        pool.evict(tmuxName)
        store.killSession(tmuxName)
    }

    private func restartWorker(_ tmuxName: String) {
        restartingSessionName = tmuxName
        pool.evict(tmuxName)
        Task {
            await store.restartSessionAsync(tmuxName)
            if restartingSessionName == tmuxName {
                restartingSessionName = nil
            }
            if store.activeSessionName == tmuxName {
                syncActiveSurface()
            }
        }
    }

    private func pickAndAddProject() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = "Add Project"
        panel.message = "Choose a local folder to add to KLI"
        if panel.runModal() == .OK, let url = panel.url {
            store.addProject(path: url.path)
        }
    }

    private func beginRename(_ sess: KliSession) {
        renamingSessionName = sess.tmuxName
        renameDraft = sess.label
    }

    private func commitRename() {
        guard let target = renamingSessionName else { return }
        let trimmed = renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        renamingSessionName = nil
        if !trimmed.isEmpty {
            store.renameSession(target, label: trimmed)
        }
    }

    private func handleSidebarDrop(payload: String, targetProjectId: String?, targetWorkerName: String?) -> Bool {
        dragTargetProjectId = nil
        dragTargetWorkerName = nil
        draggingPayload = nil

        if payload.hasPrefix("project:") {
            let draggedProjectId = String(payload.dropFirst("project:".count))
            guard let targetProjectId, draggedProjectId != targetProjectId else { return false }
            store.moveProject(id: draggedProjectId, onto: targetProjectId)
            return true
        }
        if payload.hasPrefix("worker:") {
            let draggedWorkerName = String(payload.dropFirst("worker:".count))
            guard let targetWorkerName, draggedWorkerName != targetWorkerName else { return false }
            store.moveSession(tmuxName: draggedWorkerName, onto: targetWorkerName)
            return true
        }
        return false
    }

    private struct SidebarDropDelegate: DropDelegate {
        let targetProjectId: String?
        let targetWorkerName: String?
        @Binding var draggingPayload: String?
        @Binding var dragTargetProjectId: String?
        @Binding var dragTargetWorkerName: String?
        let onDropPayload: (String, String?, String?) -> Bool

        func validateDrop(info: DropInfo) -> Bool {
            draggingPayload != nil || info.hasItemsConforming(to: [.plainText, .text])
        }

        func dropEntered(info: DropInfo) {
            if let payload = draggingPayload {
                if payload.hasPrefix("project:"), let pid = targetProjectId {
                    if payload != "project:\(pid)" {
                        dragTargetProjectId = pid
                    }
                    dragTargetWorkerName = nil
                } else if payload.hasPrefix("worker:"), let wname = targetWorkerName {
                    if payload != "worker:\(wname)" {
                        dragTargetWorkerName = wname
                    }
                    dragTargetProjectId = nil
                }
            } else if let pid = targetProjectId {
                dragTargetProjectId = pid
            } else if let wname = targetWorkerName {
                dragTargetWorkerName = wname
            }
        }

        func dropExited(info: DropInfo) {
            if let pid = targetProjectId, dragTargetProjectId == pid {
                dragTargetProjectId = nil
            }
            if let wname = targetWorkerName, dragTargetWorkerName == wname {
                dragTargetWorkerName = nil
            }
        }

        func dropUpdated(info: DropInfo) -> DropProposal? {
            DropProposal(operation: .move)
        }

        func performDrop(info: DropInfo) -> Bool {
            if let payload = draggingPayload {
                return onDropPayload(payload, targetProjectId, targetWorkerName)
            }
            guard let provider = info.itemProviders(for: [.plainText, .text]).first else {
                dragTargetProjectId = nil
                dragTargetWorkerName = nil
                return false
            }
            provider.loadObject(ofClass: NSString.self) { object, _ in
                guard let str = object as? String else { return }
                Task { @MainActor in
                    _ = onDropPayload(str, targetProjectId, targetWorkerName)
                }
            }
            return true
        }
    }

    private var sidebar: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
                ForEach(store.projects) { project in
                    projectSection(project)
                }

                let orphans = store.visibleWorkers.filter { sess in
                    !store.projects.contains { p in
                        p.id == sess.projectId || (sess.projectId == nil && p.path == sess.projectPath)
                    }
                }
                if !orphans.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Standalone")
                            .font(typo.font(delta: -1.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                        ForEach(orphans) { sess in
                            workerRow(sess, project: nil)
                        }
                    }
                    .padding(.bottom, 6)
                }
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 8)
        }
        .background(bgSidebar)
        .toolbar {
            ToolbarItem(placement: .navigation) {
                HStack(spacing: 12) {
                    Text("KLI")
                        .font(typo.font(delta: 1.0, weight: .semibold))
                        .foregroundStyle(.primary.opacity(0.92))
                        .fixedSize()

                    topBarUsageIndicators
                }
                .fixedSize(horizontal: true, vertical: false)
                .padding(.trailing, 8)
            }
            ToolbarItem(placement: .automatic) {
                Menu {
                    Button("New Worker (⌘N)") { store.showNewWorkerSheet = true }
                    Button("Add Project Folder…") { pickAndAddProject() }
                } label: {
                    Image(systemName: "plus")
                }
                .help("New Worker or Add Project")
            }
            ToolbarItem(placement: .automatic) {
                Button {
                    store.showCommandPalette = true
                } label: {
                    Image(systemName: "magnifyingglass")
                }
                .help("Command Palette (⌘⇧P)")
            }
            ToolbarItem(placement: .automatic) {
                Button {
                    store.showPromptComposer = true
                } label: {
                    Image(systemName: "square.and.pencil")
                }
                .help("Floating Prompt Composer (⌘E)")
            }
            ToolbarItem(placement: .automatic) {
                Button {
                    store.showTasksDrawer = true
                } label: {
                    Image(systemName: "checklist")
                }
                .help("Tasks & Worker Messages (⌘T)")
            }
            ToolbarItem(placement: .automatic) {
                Button {
                    store.showGitInspector = true
                } label: {
                    Image(systemName: "point.topleft.down.curvedto.point.bottomright.up")
                }
                .help("Git & PR Inspector (⌘G)")
            }
            ToolbarItem(placement: .automatic) {
                Button {
                    store.showDevToolsSheet = true
                } label: {
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: "wrench.and.screwdriver")
                        if (store.devMonitor?.unreadCount ?? 0) > 0 {
                            Circle()
                                .fill(Color.orange)
                                .frame(width: 6, height: 6)
                                .offset(x: 2, y: -2)
                        }
                    }
                }
                .help("Dev Tools — Servers, Errors, Docker, Vercel, GCP (⌘D)")
            }
            ToolbarItem(placement: .automatic) {
                Button {
                    store.suspendIdleSessions()
                } label: {
                    Image(systemName: "moon.zzz")
                }
                .help("Sleep Idle Workers")
            }
            ToolbarItem(placement: .automatic) {
                Button {
                    themeName = isDark ? "light" : "dark"
                } label: {
                    Image(systemName: isDark ? "sun.max" : "moon")
                }
                .help(isDark ? "Switch to Light Mode" : "Switch to Dark Mode")
            }
            ToolbarItem(placement: .automatic) {
                SettingsLink {
                    Image(systemName: "gearshape")
                }
                .help("Settings (⌘,)")
            }
        }
    }

    private func projectSection(_ project: KliProject) -> some View {
        let workers = workersForProject(project)
        let isCollapsed = collapsedProjects.contains(project.id)
        let projectPorts = store.ports(forProject: project)
        let accent = projectAccentColor(project.color)

        return VStack(alignment: .leading, spacing: 2) {
            if dragTargetProjectId == project.id {
                Rectangle()
                    .fill(accentCyan)
                    .frame(height: 2)
                    .clipShape(Capsule())
                    .padding(.horizontal, 6)
            }

            projectHeader(
                project,
                workers: workers,
                isCollapsed: isCollapsed,
                projectPorts: projectPorts
            )

            if !isCollapsed && !workers.isEmpty {
                VStack(alignment: .leading, spacing: 1) {
                    ForEach(workers) { sess in
                        workerRow(sess, project: project)
                    }
                }
                .padding(.leading, 20)
                .overlay(alignment: .leading) {
                    Rectangle()
                        .fill(accent.opacity(isDark ? 0.25 : 0.30))
                        .frame(width: 1.5)
                        .padding(.leading, 13)
                        .padding(.vertical, 3)
                }
            }
        }
        .padding(.bottom, 8)
        .contentShape(Rectangle())
        .onDrop(
            of: [.plainText, .text],
            delegate: SidebarDropDelegate(
                targetProjectId: project.id,
                targetWorkerName: workers.first?.tmuxName,
                draggingPayload: $draggingPayload,
                dragTargetProjectId: $dragTargetProjectId,
                dragTargetWorkerName: $dragTargetWorkerName,
                onDropPayload: handleSidebarDrop
            )
        )
    }

    private func projectCiState(_ workers: [KliSession]) -> String? {
        let states = workers.compactMap { store.githubStatus?.workers?[$0.tmuxName]?.github?.ciState }
        if states.contains("failing") { return "failing" }
        if states.contains("pending") { return "pending" }
        if states.contains("passing") { return "passing" }
        return nil
    }

    private func projectHeader(
        _ project: KliProject,
        workers: [KliSession],
        isCollapsed: Bool,
        projectPorts: [Int]
    ) -> some View {
        let isProjectHovered = hoveredProjectId == project.id
        let folderColor = projectAccentColor(project.color)
        let aggStatus = store.aggregateStatus(forProject: project)
        let ciState = projectCiState(workers)
        let dirtyCount = project.dirtyCount ?? 0
        let bgOpacity: Double = isProjectHovered
            ? (isDark ? 0.07 : 0.05)
            : (isDark ? 0.03 : 0.025)

        return HStack(spacing: 5) {
            Button {
                toggleProjectCollapsed(project.id)
            } label: {
                Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                    .font(.system(size: 8.5, weight: .bold))
                    .foregroundStyle(.tertiary)
                    .frame(width: 12, height: 12)
            }
            .buttonStyle(.borderless)

            Image(systemName: "folder.fill")
                .font(.system(size: 10.5))
                .foregroundStyle(folderColor)

            Text(project.displayName)
                .font(typo.font(delta: -1.0, weight: .semibold))
                .foregroundStyle(.primary.opacity(0.88))
                .lineLimit(1)
                .help("Double-click to rename project")
                .onTapGesture(count: 2) {
                    aliasDraft = project.displayName
                    editingAliasProject = project
                }

            if isCollapsed && !workers.isEmpty {
                HStack(spacing: 3) {
                    if aggStatus != "grey" {
                        Circle()
                            .fill(statusColor(aggStatus))
                            .frame(width: 5.5, height: 5.5)
                    }
                    Text("\(workers.count)")
                        .font(typo.micro)
                        .foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 4)
                .padding(.vertical, 0.5)
                .background(Color.primary.opacity(isDark ? 0.08 : 0.06))
                .clipShape(Capsule())
            }

            Spacer(minLength: 4)

            ForEach(projectPorts.prefix(2), id: \.self) { port in
                Button(":\(port)") {
                    if let url = URL(string: "http://localhost:\(port)") {
                        NSWorkspace.shared.open(url)
                    }
                }
                .buttonStyle(.borderless)
                .font(typo.micro)
                .foregroundStyle(accentCyan)
                .help("Open http://localhost:\(port)")
            }

            if let ci = ciState {
                Circle()
                    .fill(
                        ci == "passing"
                            ? Color(red: 0.37, green: 0.84, blue: 0.53)
                            : (ci == "failing" ? Color(red: 1.0, green: 0.37, blue: 0.37) : Color.orange)
                    )
                    .frame(width: 6, height: 6)
                    .help("CI: \(ci)")
            }

            if dirtyCount > 0 {
                Text("*\(dirtyCount)")
                    .font(typo.micro)
                    .foregroundStyle(.orange.opacity(0.85))
                    .help("\(dirtyCount) uncommitted change\(dirtyCount == 1 ? "" : "s")")
            }

            if let branch = project.branch, !branch.isEmpty {
                Text(branch)
                    .font(typo.mono(delta: -3.0))
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
            }

            Button {
                store.openNewWorker(projectId: project.id)
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 16, height: 16)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .opacity(isProjectHovered ? 0.85 : 0)
            .allowsHitTesting(isProjectHovered)
            .help("New worker in \(project.displayName)")

            Button {
                requestCloseProject(project)
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 16, height: 16)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .opacity(isProjectHovered ? 0.85 : 0)
            .allowsHitTesting(isProjectHovered)
            .help("Close project & all its workers")
        }
        .padding(.horizontal, 8)
        .frame(minHeight: 26)
        .background(
            RoundedRectangle(cornerRadius: 6)
                .fill(Color.primary.opacity(bgOpacity))
        )
        .contentShape(Rectangle())
        .onHover { hovering in
            if hovering {
                hoveredProjectId = project.id
            } else if hoveredProjectId == project.id {
                hoveredProjectId = nil
            }
        }
        .onDrag {
            let payload = "project:\(project.id)"
            draggingPayload = payload
            return NSItemProvider(object: payload as NSString)
        } preview: {
            HStack(spacing: 6) {
                Image(systemName: "folder.fill")
                    .foregroundStyle(folderColor)
                Text(project.displayName)
                    .font(typo.bodyMedium)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(bgHeader)
            .clipShape(RoundedRectangle(cornerRadius: 6))
        }
        .contextMenu {
            Button("New Worker Here…") { store.openNewWorker(projectId: project.id) }
            Button("Git & PR Inspector…") { store.showGitInspector = true }
            Button("Open Dev Tools…") { store.showDevToolsSheet = true }
            Button("Rename Project…") {
                aliasDraft = project.displayName
                editingAliasProject = project
            }
            Button("Reveal in Finder") {
                NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: project.path)
            }
            Divider()
            Button("Close Project & Workers…", role: .destructive) {
                requestCloseProject(project)
            }
        }
    }

    private func workerRow(_ sess: KliSession, project: KliProject?) -> some View {
        let isActive = sess.tmuxName == store.activeSessionName
        let st = store.status(for: sess.tmuxName)
        let ports = store.ports(for: sess.tmuxName)
        var display = sess.label
        if let project {
            if display.hasPrefix("\(project.name) ") {
                display = String(display.dropFirst(project.name.count + 1))
            } else if let alias = project.alias, !alias.isEmpty, display.hasPrefix("\(alias) ") {
                display = String(display.dropFirst(alias.count + 1))
            }
        }

        let isWorkerHovered = hoveredWorkerName == sess.tmuxName
        return VStack(spacing: 1) {
            if dragTargetWorkerName == sess.tmuxName {
                Rectangle()
                    .fill(accentCyan)
                    .frame(height: 2)
                    .clipShape(Capsule())
                    .padding(.horizontal, 6)
            }

            HStack(spacing: 6) {
                if sess.isSuspended {
                    Image(systemName: "moon.fill")
                        .font(.system(size: 9))
                        .foregroundStyle(.secondary)
                        .frame(width: 8)
                } else {
                    Circle()
                        .fill(statusColor(st))
                        .frame(width: 8, height: 8)
                        .shadow(color: st == "red" || st == "green" || st == "blue" ? statusColor(st).opacity(0.55) : .clear, radius: 3)
                        .help(statusHelp(st))
                }

                Text(sess.providerTag)
                    .font(typo.micro)
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1)
                    .background(Color.primary.opacity(isDark ? 0.09 : 0.07))
                    .foregroundStyle(.secondary)
                    .overlay(
                        RoundedRectangle(cornerRadius: 4)
                            .strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 4))

                Text(display)
                    .font(typo.font(delta: -0.5))
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .opacity(sess.isSuspended ? 0.6 : 1)

                Spacer(minLength: 4)

                if let firstPort = ports.first {
                    Button(":\(firstPort.port)") {
                        if let url = URL(string: "http://localhost:\(firstPort.port)") {
                            NSWorkspace.shared.open(url)
                        }
                    }
                    .buttonStyle(.borderless)
                    .font(typo.micro)
                    .foregroundStyle(accentCyan)
                }

                Button {
                    killWorker(sess.tmuxName)
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 16, height: 16)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .opacity(isWorkerHovered ? 0.85 : 0)
                .allowsHitTesting(isWorkerHovered)
                .help("Kill worker (⌘W)")
            }
            .padding(.horizontal, 8)
            .frame(minHeight: 26)
            .background(
                RoundedRectangle(cornerRadius: 6).fill(
                    isActive
                        ? accentCyan.opacity(isDark ? 0.16 : 0.12)
                        : (isWorkerHovered ? Color.primary.opacity(isDark ? 0.05 : 0.04) : .clear)
                )
            )
            .contentShape(Rectangle())
        }
        .onHover { hovering in
            if hovering {
                hoveredWorkerName = sess.tmuxName
            } else if hoveredWorkerName == sess.tmuxName {
                hoveredWorkerName = nil
            }
        }
        .onTapGesture {
            store.selectSession(sess.tmuxName)
        }
        .onDrag {
            let payload = "worker:\(sess.tmuxName)"
            draggingPayload = payload
            return NSItemProvider(object: payload as NSString)
        } preview: {
            HStack(spacing: 6) {
                Text(sess.providerTag)
                    .font(typo.micro)
                    .foregroundStyle(.secondary)
                Text(display)
                    .font(typo.bodyMedium)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(bgHeader)
            .clipShape(RoundedRectangle(cornerRadius: 6))
        }
        .onDrop(
            of: [.plainText, .text],
            delegate: SidebarDropDelegate(
                targetProjectId: project?.id,
                targetWorkerName: sess.tmuxName,
                draggingPayload: $draggingPayload,
                dragTargetProjectId: $dragTargetProjectId,
                dragTargetWorkerName: $dragTargetWorkerName,
                onDropPayload: handleSidebarDrop
            )
        )
        .contextMenu {
            Button("Rename Worker…") {
                store.selectSession(sess.tmuxName)
                beginRename(sess)
            }
            if !sess.isSuspended {
                Button("Compact (/compact)") { store.compactSession(sess.tmuxName) }
                Button("Sleep Worker") { store.suspendSession(sess.tmuxName) }
            }
            Button(sess.isSuspended ? "Restart / Wake Worker" : "Restart Worker") {
                restartWorker(sess.tmuxName)
            }
            Divider()
            Button("Kill Worker", role: .destructive) {
                killWorker(sess.tmuxName)
            }
        }
    }

    private var terminalStage: some View {
        VStack(spacing: 0) {
            if store.serverUnreachable {
                HStack(spacing: 8) {
                    Image(systemName: "bolt.slash.fill")
                        .foregroundStyle(.orange)
                    Text("KLI server unreachable at \(store.serverURL.absoluteString)")
                        .font(typo.captionMedium)
                    Spacer()
                    Button(restartingLocalServer ? "Restarting…" : "Restart Local Server") {
                        kickstartLocalServer()
                    }
                    .controlSize(.small)
                    .buttonStyle(.borderedProminent)
                    .disabled(restartingLocalServer)
                    Button("Retry") {
                        Task { await store.refresh(reconcile: true) }
                    }
                    .controlSize(.small)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(Color.orange.opacity(0.14))
            }

            if let active = store.activeSession {
                HStack(spacing: 8) {
                    if active.isSuspended {
                        Image(systemName: "moon.fill")
                            .font(.system(size: 10))
                            .foregroundStyle(.secondary)
                            .help("Sleeping (click Restart to wake)")
                    } else {
                        let activeSt = store.status(for: active.tmuxName)
                        Circle()
                            .fill(statusColor(activeSt))
                            .frame(width: 9, height: 9)
                            .shadow(color: activeSt == "red" || activeSt == "green" || activeSt == "blue" ? statusColor(activeSt).opacity(0.55) : .clear, radius: 3)
                            .help(statusHelp(activeSt))
                    }

                    if renamingSessionName == active.tmuxName {
                        TextField("Worker name", text: $renameDraft)
                            .textFieldStyle(.roundedBorder)
                            .font(typo.font(delta: -0.5))
                            .frame(maxWidth: 240)
                            .onSubmit { commitRename() }
                            .onExitCommand { renamingSessionName = nil }
                        Button("Save") { commitRename() }
                            .controlSize(.small)
                    } else {
                        Text(active.label)
                            .font(typo.bodyMedium)
                            .lineLimit(1)
                            .help("Double-click to rename")
                            .onTapGesture(count: 2) {
                                beginRename(active)
                            }
                    }

                    Text(active.providerTag)
                        .font(typo.micro)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Color.primary.opacity(isDark ? 0.09 : 0.07))
                        .foregroundStyle(.secondary)
                        .overlay(
                            RoundedRectangle(cornerRadius: 4)
                                .strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5)
                        )
                        .clipShape(RoundedRectangle(cornerRadius: 4))

                    Spacer()

                    Button {
                        store.showGitInspector = true
                    } label: {
                        let wInfo = store.githubStatus?.workers?[active.tmuxName]
                        let ciState = wInfo?.github?.ciState
                        HStack(spacing: 4) {
                            Image(systemName: "point.topleft.down.curvedto.point.bottomright.up")
                                .font(.system(size: 10))
                            Text(wInfo?.git?.branch ?? store.activeProject?.branch ?? "Git")
                                .font(typo.mono(delta: -2.0))
                                .lineLimit(1)
                            if let ci = ciState, ci == "failing" || ci == "passing" || ci == "pending" {
                                Circle()
                                    .fill(ci == "passing" ? Color(red: 0.37, green: 0.84, blue: 0.53) : (ci == "failing" ? Color(red: 1.0, green: 0.37, blue: 0.37) : Color.orange))
                                    .frame(width: 6, height: 6)
                            }
                        }
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(borderSubtle.opacity(0.5))
                        .clipShape(RoundedRectangle(cornerRadius: 5))
                    }
                    .buttonStyle(.borderless)
                    .help("Git diff, commits, PR & CI status (⌘G)")

                    if active.workerKind == "agy" || active.workerKind == "codex" {
                        Button {
                            let defaultCodex = store.usage?.config?.codexAutocompactThresholdPct ?? 80
                            codexPctDraft = Double(active.codexCompactPct ?? defaultCodex)
                            showCompactPopover.toggle()
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "arrow.down.right.and.arrow.up.left")
                                    .font(.system(size: 10))
                                if active.workerKind == "codex" {
                                    let defaultEnabled = store.usage?.config?.codexAutocompactEnabled ?? true
                                    let defaultPct = store.usage?.config?.codexAutocompactThresholdPct ?? 80
                                    if let custom = active.codexCompactPct {
                                        Text("Auto \(custom)%")
                                            .font(typo.mono(delta: -2.0))
                                    } else if defaultEnabled {
                                        Text("Auto \(defaultPct)%")
                                            .font(typo.mono(delta: -2.0))
                                    } else {
                                        Text("Compact")
                                            .font(typo.mono(delta: -2.0))
                                    }
                                } else {
                                    let enabled = store.usage?.config?.autocompactEnabled ?? true
                                    let thresh = store.usage?.config?.autocompactThresholdPct ?? 80
                                    Text(enabled ? "Auto \(thresh)%" : "Compact")
                                        .font(typo.mono(delta: -2.0))
                                }
                            }
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(borderSubtle.opacity(0.5))
                            .clipShape(RoundedRectangle(cornerRadius: 5))
                        }
                        .buttonStyle(.borderless)
                        .help("Auto-compact settings & manual /compact (⌘⇧C)")
                        .popover(isPresented: $showCompactPopover, arrowEdge: .bottom) {
                            compactPopover(for: active)
                                .kliAppTypography()
                        }
                    }

                    HStack(spacing: 2) {
                        Button("A-") { fontSize = max(9, fontSize - 1) }
                            .buttonStyle(.borderless)
                            .font(typo.mono(delta: -2.0))
                        Text("\(Int(fontSize))px")
                            .font(typo.mono(delta: -2.0))
                            .foregroundStyle(.secondary)
                            .onTapGesture { fontSize = 12 }
                        Button("A+") { fontSize = min(24, fontSize + 1) }
                            .buttonStyle(.borderless)
                            .font(typo.mono(delta: -2.0))
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(borderSubtle.opacity(0.5))
                    .clipShape(RoundedRectangle(cornerRadius: 5))

                    Button {
                        restartWorker(active.tmuxName)
                    } label: {
                        Image(systemName: "arrow.triangle.2.circlepath")
                    }
                    .buttonStyle(.borderless)
                    .disabled(restartingSessionName == active.tmuxName)
                    .help("Restart worker")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(bgHeader)

                Rectangle()
                    .fill(borderSubtle)
                    .frame(height: 1)
            }

            ZStack {
                bgTerminal

                ForEach(pool.entries, id: \.instanceId) { entry in
                    let isVisible = entry.id == store.activeSessionName && !(store.activeSession?.isSuspended ?? false)
                    TerminalSurfaceView(context: entry.state)
                        .padding(.horizontal, paddingX)
                        .padding(.vertical, paddingY)
                        .opacity(isVisible ? 1 : 0)
                        .allowsHitTesting(isVisible)
                }

                if let active = store.activeSession, restartingSessionName == active.tmuxName {
                    VStack(spacing: 8) {
                        ProgressView()
                        Text("Restarting \(active.label)…")
                            .font(typo.subheadline)
                            .foregroundStyle(.secondary)
                    }
                } else if let active = store.activeSession, active.isSuspended {
                    VStack(spacing: 10) {
                        Image(systemName: "moon.zzz.fill")
                            .font(.system(size: 28))
                            .foregroundStyle(.secondary)
                        Text("\(active.label) is sleeping")
                            .font(typo.headline)
                        Text("Paused to save memory. Restart explicitly to resume.")
                            .font(typo.subheadline)
                            .foregroundStyle(.secondary)
                        HStack(spacing: 10) {
                            Button("Restart Worker") {
                                restartWorker(active.tmuxName)
                            }
                            .buttonStyle(.borderedProminent)
                            Button("Kill Worker", role: .destructive) {
                                killWorker(active.tmuxName)
                            }
                            .buttonStyle(.bordered)
                        }
                    }
                } else if let active = store.activeSession, (active.backend ?? "tmux") == "rex" {
                    VStack(spacing: 10) {
                        Image(systemName: "macwindow.on.rectangle")
                            .font(.system(size: 28))
                            .foregroundStyle(.secondary)
                        Text("\(active.label) runs in Rex.app")
                            .font(typo.headline)
                        Text("Rex-backed workers render natively in Rex rather than tmux.")
                            .font(typo.subheadline)
                            .foregroundStyle(.secondary)
                        Button("Open in Rex") {
                            store.openInRex(active.tmuxName)
                        }
                        .buttonStyle(.borderedProminent)
                    }
                } else if store.activeSession == nil {
                    VStack(spacing: 8) {
                        Text("KLI Native (libghostty)")
                            .font(typo.headline)
                        Text(store.lastError ?? "Select a worker from the sidebar or press ⌘N to start one.")
                            .font(typo.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                if isTerminalDropTargeted {
                    RoundedRectangle(cornerRadius: 8)
                        .strokeBorder(accentCyan, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
                        .background(accentCyan.opacity(0.06))
                        .padding(6)
                        .overlay {
                            Label("Drop files or screenshots to paste path", systemImage: "photo.badge.plus")
                                .font(typo.bodyMedium)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(.ultraThinMaterial)
                                .clipShape(Capsule())
                        }
                        .allowsHitTesting(false)
                }

                if let mediaToast {
                    VStack {
                        Spacer()
                        HStack {
                            Spacer()
                            Label(mediaToast, systemImage: "checkmark.circle.fill")
                                .font(typo.captionMedium)
                                .foregroundStyle(.white)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(Color.black.opacity(0.78))
                                .clipShape(Capsule())
                                .padding(14)
                        }
                    }
                    .allowsHitTesting(false)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onDrop(of: [.fileURL, .image], isTargeted: $isTerminalDropTargeted) { providers in
                KliMediaPaste.extractDroppedPaths(providers: providers) { paths in
                    guard !paths.isEmpty else { return }
                    let escaped = paths.map(KliMediaPaste.shellEscapePath).joined(separator: " ") + " "
                    let label = paths.count == 1
                        ? "Dropped \(URL(fileURLWithPath: paths[0]).lastPathComponent)"
                        : "Dropped \(paths.count) items"
                    pasteIntoActiveTerminal(escaped, toast: label)
                }
                return true
            }
        }
    }

    private func compactPopover(for session: KliSession) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(session.workerKind == "codex" ? "Codex Auto-Compact" : "agy Auto-Compact")
                    .font(typo.font(delta: -0.5, weight: .semibold))
                Spacer()
                Button("Compact Now") {
                    store.compactSession(session.tmuxName)
                    showCompactPopover = false
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
            }

            Divider()

            if session.workerKind == "codex" {
                let defaultEnabled = store.usage?.config?.codexAutocompactEnabled ?? true
                let defaultPct = store.usage?.config?.codexAutocompactThresholdPct ?? 80
                Text(
                    session.codexCompactPct != nil
                        ? "Worker override: \(session.codexCompactPct!)% (global default: \(defaultEnabled ? "\(defaultPct)%" : "off"))"
                        : "Using global Codex default: \(defaultEnabled ? "\(defaultPct)%" : "off")"
                )
                .font(typo.caption)
                .foregroundStyle(.secondary)

                HStack {
                    Text("Per-worker threshold")
                        .font(typo.caption)
                    Spacer()
                    Text("\(Int(codexPctDraft))%")
                        .font(typo.mono(delta: -1.5))
                }
                Slider(value: $codexPctDraft, in: 10 ... 95, step: 5)
                HStack {
                    Button("Use Global Default") {
                        store.setCodexCompaction(session.tmuxName, pct: nil)
                        showCompactPopover = false
                    }
                    .controlSize(.small)
                    Spacer()
                    Button("Set Global \(Int(codexPctDraft))%") {
                        store.updateUsageConfig(codexEnabled: true, codexThresholdPct: Int(codexPctDraft))
                        showCompactPopover = false
                    }
                    .controlSize(.small)
                    Button("Override") {
                        store.setCodexCompaction(session.tmuxName, pct: Int(codexPctDraft))
                        showCompactPopover = false
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            } else {
                let isEnabled = Binding<Bool>(
                    get: { store.usage?.config?.autocompactEnabled ?? true },
                    set: { store.updateUsageConfig(enabled: $0) }
                )
                let thresh = Binding<Double>(
                    get: { Double(store.usage?.config?.autocompactThresholdPct ?? 80) },
                    set: { store.updateUsageConfig(thresholdPct: Int($0)) }
                )
                Toggle("Auto-send /compact when idle", isOn: isEnabled)
                    .font(typo.caption)
                HStack {
                    Text("Threshold")
                        .font(typo.caption)
                    Slider(value: thresh, in: 20 ... 95, step: 5)
                    Text("\(Int(thresh.wrappedValue))%")
                        .font(typo.mono(delta: -1.5))
                        .frame(width: 38, alignment: .trailing)
                }
                .disabled(!isEnabled.wrappedValue)
            }
        }
        .padding(14)
        .frame(width: 310)
    }

    private func projectAliasSheet(for project: KliProject) -> some View {
        let saveRename = {
            let trimmed = aliasDraft.trimmingCharacters(in: .whitespacesAndNewlines)
            let nextAlias = (trimmed.isEmpty || trimmed == project.name) ? "" : trimmed
            store.updateProjectAlias(id: project.id, alias: nextAlias)
            editingAliasProject = nil
        }
        return VStack(alignment: .leading, spacing: 12) {
            Text("Rename Project")
                .font(typo.headline)
            Text(project.displayPath ?? project.path)
                .font(typo.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
            TextField("Display name (blank to reset to \(project.name))", text: $aliasDraft)
                .textFieldStyle(.roundedBorder)
                .onSubmit(saveRename)
            HStack {
                if project.alias != nil && !(project.alias ?? "").isEmpty {
                    Button("Reset") {
                        store.updateProjectAlias(id: project.id, alias: "")
                        editingAliasProject = nil
                    }
                }
                Spacer()
                Button("Cancel") { editingAliasProject = nil }
                    .keyboardShortcut(.cancelAction)
                Button("Save", action: saveRename)
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(18)
        .frame(width: 360)
    }

    private var authSheet: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Connect to KLI Server")
                .font(typo.headline)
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

    private var topBarUsageIndicators: some View {
        let agy5h = store.usage?.fiveHour
        let agyW = store.usage?.weekly
        let codex = store.latestCodexUsage

        return HStack(spacing: 10) {
            usageProviderPill(
                label: "agy",
                fiveHourPct: agy5h?.pct,
                weeklyPct: agyW?.pct,
                fiveHourReset: agy5h?.resetText ?? formatResetMs(agy5h?.resetInMs),
                weeklyReset: agyW?.resetText ?? formatResetMs(agyW?.resetInMs)
            )

            if codex != nil {
                usageProviderPill(
                    label: "codex",
                    fiveHourPct: codex?.fiveHour,
                    weeklyPct: codex?.weekly,
                    fiveHourReset: formatResetMs(codex?.fiveHourResetInMs),
                    weeklyReset: formatResetMs(codex?.weeklyResetInMs)
                )
            }
        }
    }

    private func usageProviderPill(
        label: String,
        fiveHourPct: Double?,
        weeklyPct: Double?,
        fiveHourReset: String?,
        weeklyReset: String?
    ) -> some View {
        let tip5 = fiveHourPct.map { "5h: \(Int($0.rounded()))%\(fiveHourReset.map { " (resets \($0))" } ?? "")" } ?? "5h: —"
        let tipW = weeklyPct.map { "Weekly: \(Int($0.rounded()))%\(weeklyReset.map { " (resets \($0))" } ?? "")" } ?? "Weekly: —"

        return HStack(spacing: 8) {
            Text(label)
                .font(typo.font(delta: -2.0, weight: .semibold))
                .foregroundStyle(.primary.opacity(0.8))
                .fixedSize()
            usageRing(pct: fiveHourPct, caption: "5h", resetText: fiveHourReset)
            Rectangle()
                .fill(borderSubtle.opacity(0.9))
                .frame(width: 1, height: 12)
            usageRing(pct: weeklyPct, caption: "7d", resetText: weeklyReset)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 3.5)
        .background(Color.primary.opacity(isDark ? 0.06 : 0.045))
        .overlay(
            RoundedRectangle(cornerRadius: 7)
                .strokeBorder(borderSubtle.opacity(0.75), lineWidth: 0.75)
        )
        .clipShape(RoundedRectangle(cornerRadius: 7))
        .fixedSize(horizontal: true, vertical: false)
        .help("\(label.uppercased()) quota — \(tip5) · \(tipW)")
    }

    private func usageRing(pct: Double?, caption: String, resetText: String? = nil) -> some View {
        let clamped = max(0, min(100, pct ?? 0))
        let ringColor: Color = {
            if pct == nil { return Color.secondary.opacity(0.3) }
            if clamped >= 85 { return Color(red: 1.0, green: 0.37, blue: 0.37) }
            if clamped >= 65 { return Color.orange }
            return Color(red: 0.25, green: 0.80, blue: 0.55)
        }()
        let compactReset = resetText?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"^(?:resets|in)\s+"#, with: "", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: " ", with: "")

        return HStack(spacing: 4) {
            ZStack {
                Circle()
                    .stroke(Color.primary.opacity(isDark ? 0.14 : 0.10), lineWidth: 2.5)
                Circle()
                    .trim(from: 0, to: pct == nil ? 0 : CGFloat(clamped / 100.0))
                    .stroke(ringColor, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: 15, height: 15)

            Text(caption)
                .font(typo.font(delta: -2.5, weight: .medium))
                .foregroundStyle(.tertiary)
                .fixedSize()

            Text(pct.map { "\(Int($0.rounded()))%" } ?? "—")
                .font(typo.mono(delta: -1.5))
                .foregroundStyle(.primary.opacity(0.88))
                .fixedSize()

            if let compactReset, !compactReset.isEmpty {
                Text("(\(compactReset))")
                    .font(typo.mono(delta: -2.5))
                    .foregroundStyle(.tertiary)
                    .fixedSize()
            }
        }
        .fixedSize()
        .help("\(caption): \(pct.map { "\(Int($0.rounded()))%" } ?? "Unavailable")\(compactReset.map { " · resets in \($0)" } ?? "")")
    }

    private func formatResetMs(_ ms: Double?) -> String? {
        guard let ms, ms > 0 else { return nil }
        let totalMin = Int((ms / 60_000).rounded())
        if totalMin < 60 { return "\(totalMin)m" }
        let hours = totalMin / 60
        let mins = totalMin % 60
        if hours < 24 { return mins > 0 ? "\(hours)h \(mins)m" : "\(hours)h" }
        let days = hours / 24
        let remH = hours % 24
        return remH > 0 ? "\(days)d \(remH)h" : "\(days)d"
    }

    private func projectAccentColor(_ hex: String?) -> Color {
        guard let raw = hex?.trimmingCharacters(in: CharacterSet(charactersIn: "# ")),
              raw.count == 6,
              let value = UInt64(raw, radix: 16)
        else {
            return accentCyan
        }
        let r = Double((value >> 16) & 0xFF) / 255.0
        let g = Double((value >> 8) & 0xFF) / 255.0
        let b = Double(value & 0xFF) / 255.0
        return Color(red: r, green: g, blue: b)
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "red": Color(red: 1.0, green: 0.26, blue: 0.30)
        case "blue": Color(red: 0.22, green: 0.52, blue: 1.0)
        case "green": Color(red: 0.18, green: 0.88, blue: 0.34)
        case "bg": Color(red: 0.72, green: 0.45, blue: 1.0)
        default: Color.secondary.opacity(0.45)
        }
    }

    private func statusHelp(_ status: String) -> String {
        switch status {
        case "red": "Needs approval / blocked"
        case "green": "Working"
        case "blue": "Done (unread)"
        case "bg": "Background tasks running"
        default: "Idle"
        }
    }
}
