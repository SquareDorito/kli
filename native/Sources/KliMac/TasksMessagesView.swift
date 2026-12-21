import KliCore
import SwiftUI

struct TasksMessagesView: View {
    @Bindable var store: KliStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.kliTypography) private var typo

    enum DrawerTab: String, CaseIterable, Identifiable {
        case tasks = "Tasks"
        case messages = "Worker Messages"
        var id: String { rawValue }
    }

    @State private var selectedTab: DrawerTab = .tasks
    @State private var projectFilter: String = "__all__"

    // New task form
    @State private var newTaskTitle: String = ""
    @State private var newTaskDesc: String = ""
    @State private var newTaskPriority: String = "medium"
    @State private var newTaskAssignee: String = ""
    @State private var isCreatingTask: Bool = false

    // Send worker message form
    @State private var targetTmuxName: String = ""
    @State private var senderTmuxName: String = "ui"
    @State private var messageDraft: String = ""
    @State private var isSendingMessage: Bool = false

    @State private var statusBanner: String?
    @State private var errorMessage: String?

    private var liveWorkers: [KliSession] {
        store.visibleWorkers.filter { !$0.isSuspended }
    }

    private var filteredTasks: [KliTask] {
        if projectFilter == "__all__" { return store.tasks }
        return store.tasks.filter { $0.projectId == projectFilter }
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
                case .tasks:
                    tasksTab
                case .messages:
                    messagesTab
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(width: 740, height: 560)
        .onAppear {
            if targetTmuxName.isEmpty {
                targetTmuxName = store.activeSessionName ?? liveWorkers.first?.tmuxName ?? ""
            }
            Task { await store.refreshTasksAndMessages() }
        }
    }

    // MARK: - Header

    private var header: some View {
        HStack(spacing: 10) {
            Image(systemName: "checklist")
                .foregroundStyle(Color.accentColor)
            Text("Tasks & Messages")
                .font(typo.headline)

            Picker("", selection: $selectedTab) {
                Text("Tasks (\(store.tasks.count))").tag(DrawerTab.tasks)
                Text("Messages (\(store.workerMessages.count))").tag(DrawerTab.messages)
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: 270)

            Spacer()

            if selectedTab == .tasks && !store.projects.isEmpty {
                Picker("Project", selection: $projectFilter) {
                    Text("All Projects").tag("__all__")
                    ForEach(store.projects) { proj in
                        Text(proj.displayName).tag(proj.id)
                    }
                }
                .labelsHidden()
                .frame(width: 140)
            }

            Button {
                Task { await store.refreshTasksAndMessages() }
            } label: {
                Image(systemName: "arrow.clockwise")
            }
            .buttonStyle(.borderless)
            .help("Refresh tasks & messages")

            Button("Done") { dismiss() }
                .keyboardShortcut(.escape, modifiers: [])
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    // MARK: - Tasks Tab

    private var tasksTab: some View {
        VStack(spacing: 0) {
            // Quick-add task bar
            VStack(spacing: 8) {
                HStack(spacing: 8) {
                    TextField("Add a shared task for agy / codex workers…", text: $newTaskTitle)
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { createTask() }

                    Picker("Priority", selection: $newTaskPriority) {
                        Text("Low").tag("low")
                        Text("Med").tag("medium")
                        Text("High").tag("high")
                    }
                    .labelsHidden()
                    .frame(width: 82)

                    Picker("Assignee", selection: $newTaskAssignee) {
                        Text("Unassigned").tag("")
                        ForEach(liveWorkers) { sess in
                            Text("[\(sess.providerTag)] \(sess.label)").tag(sess.tmuxName)
                        }
                    }
                    .labelsHidden()
                    .frame(width: 165)

                    Button(isCreatingTask ? "Adding…" : "Add") {
                        createTask()
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(isCreatingTask || newTaskTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }

                TextField("Optional notes / acceptance criteria…", text: $newTaskDesc)
                    .textFieldStyle(.roundedBorder)
                    .font(typo.caption)
            }
            .padding(12)
            .background(Color.secondary.opacity(0.06))

            Divider()

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    if filteredTasks.isEmpty {
                        Text("No shared tasks yet. Create one above or let agy/codex workers call `kli_upsert_task`.")
                            .font(typo.subheadline)
                            .foregroundStyle(.secondary)
                            .padding(.top, 24)
                            .frame(maxWidth: .infinity, alignment: .center)
                    } else {
                        ForEach(filteredTasks) { task in
                            taskRow(task)
                        }
                    }
                }
                .padding(14)
            }
        }
    }

    private func taskRow(_ task: KliTask) -> some View {
        let assigneeSession = store.sessions.first { $0.tmuxName == task.assignee || $0.label == task.assignee }
        return HStack(alignment: .top, spacing: 10) {
            Button {
                store.updateTask(id: task.id, status: nextStatus(task.status))
            } label: {
                Image(systemName: statusIcon(task.status))
                    .foregroundStyle(statusColor(task.status))
                    .font(.system(size: 14))
            }
            .buttonStyle(.borderless)
            .help("Cycle status (todo → in_progress → blocked → done)")

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(task.title)
                        .font(typo.bodyMedium)
                        .strikethrough(task.status == "done")
                        .foregroundStyle(task.status == "done" ? .secondary : .primary)

                    pill(task.status.replacingOccurrences(of: "_", with: " "), color: statusColor(task.status))

                    if let pri = task.priority, pri == "high" {
                        pill("high", color: .red)
                    }

                    if let assignee = task.assignee, !assignee.isEmpty {
                        pill(assigneeSession?.label ?? assignee, color: .accentColor)
                    }
                }

                if let desc = task.description, !desc.isEmpty {
                    Text(desc)
                        .font(typo.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(3)
                }

                if let notes = task.planNotes, !notes.isEmpty {
                    Text(notes)
                        .font(typo.mono(delta: -2.0))
                        .foregroundStyle(.tertiary)
                        .lineLimit(2)
                }
            }

            Spacer(minLength: 6)

            HStack(spacing: 6) {
                Menu {
                    Button("To Do") { store.updateTask(id: task.id, status: "todo") }
                    Button("In Progress") { store.updateTask(id: task.id, status: "in_progress") }
                    Button("Blocked") { store.updateTask(id: task.id, status: "blocked") }
                    Button("Done") { store.updateTask(id: task.id, status: "done") }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .menuStyle(.borderlessButton)
                .frame(width: 24)

                Button("Dispatch") {
                    dispatchTaskToWorker(task, preferred: assigneeSession?.tmuxName)
                }
                .controlSize(.small)
                .help("Send this task directly to the assigned (or active) worker")

                Button(role: .destructive) {
                    store.deleteTask(id: task.id)
                } label: {
                    Image(systemName: "trash")
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.borderless)
            }
        }
        .padding(10)
        .background(Color.secondary.opacity(0.06))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    // MARK: - Messages Tab

    private var messagesTab: some View {
        VStack(spacing: 0) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    if store.workerMessages.isEmpty {
                        VStack(spacing: 6) {
                            Text("No worker messages yet.")
                                .font(typo.subheadline)
                                .foregroundStyle(.secondary)
                            Text("Send a message below, or have any agy/codex worker call `kli_send_worker_message` — Codex busy workers are queued automatically via Tab.")
                                .font(typo.caption)
                                .foregroundStyle(.tertiary)
                                .multilineTextAlignment(.center)
                                .frame(maxWidth: 460)
                        }
                        .padding(.top, 30)
                        .frame(maxWidth: .infinity)
                    } else {
                        ForEach(store.workerMessages.reversed()) { msg in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(msg.fromLabel ?? msg.fromTmuxName ?? "coordinator")
                                        .font(typo.captionMedium)
                                        .foregroundStyle(Color.accentColor)
                                    Image(systemName: "arrow.right")
                                        .font(.system(size: 9))
                                        .foregroundStyle(.tertiary)
                                    Button(msg.toLabel ?? msg.toTmuxName ?? "worker") {
                                        if let target = msg.toTmuxName {
                                            store.selectSession(target)
                                            dismiss()
                                        }
                                    }
                                    .buttonStyle(.borderless)
                                    .font(typo.captionMedium)
                                    .foregroundStyle(.primary)
                                    Spacer()
                                    if let ts = msg.ts {
                                        Text(Date(timeIntervalSince1970: ts / 1000), style: .time)
                                            .font(typo.micro)
                                            .foregroundStyle(.tertiary)
                                    }
                                }
                                Text(msg.message)
                                    .font(typo.font(delta: -0.5))
                                    .textSelection(.enabled)
                            }
                            .padding(10)
                            .background(Color.secondary.opacity(0.06))
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                        }
                    }
                }
                .padding(14)
            }

            Divider()

            VStack(spacing: 8) {
                HStack(spacing: 8) {
                    Text("From:")
                        .font(typo.caption)
                        .foregroundStyle(.secondary)
                    Picker("From", selection: $senderTmuxName) {
                        Text("You (Coordinator)").tag("ui")
                        ForEach(liveWorkers) { sess in
                            Text("[\(sess.providerTag)] \(sess.label)").tag(sess.tmuxName)
                        }
                    }
                    .labelsHidden()
                    .frame(width: 170)

                    Text("To:")
                        .font(typo.caption)
                        .foregroundStyle(.secondary)
                    Picker("To", selection: $targetTmuxName) {
                        ForEach(liveWorkers) { sess in
                            Text("[\(sess.providerTag)] \(sess.label)").tag(sess.tmuxName)
                        }
                    }
                    .labelsHidden()
                    .frame(maxWidth: .infinity)
                }

                HStack(spacing: 8) {
                    TextField("Message to deliver directly into worker prompt…", text: $messageDraft)
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { sendMessage() }

                    Button(isSendingMessage ? "Sending…" : "Send") {
                        sendMessage()
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(
                        isSendingMessage
                            || targetTmuxName.isEmpty
                            || messageDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    )
                }
            }
            .padding(12)
            .background(Color.secondary.opacity(0.06))
        }
    }

    // MARK: - Actions

    private func createTask() {
        let title = newTaskTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        isCreatingTask = true
        errorMessage = nil
        let projId = projectFilter == "__all__" ? store.activeProject?.id : projectFilter
        Task {
            do {
                try await store.createTask(
                    title: title,
                    description: newTaskDesc.trimmingCharacters(in: .whitespacesAndNewlines),
                    projectId: projId,
                    assignee: newTaskAssignee,
                    priority: newTaskPriority
                )
                newTaskTitle = ""
                newTaskDesc = ""
                statusBanner = "Task created"
            } catch {
                errorMessage = error.localizedDescription
            }
            isCreatingTask = false
        }
    }

    private func dispatchTaskToWorker(_ task: KliTask, preferred: String?) {
        guard let target = preferred ?? store.activeSessionName ?? liveWorkers.first?.tmuxName else {
            errorMessage = "No live worker available to dispatch task"
            return
        }
        let body = task.description?.isEmpty == false
            ? "Task [\(task.id)]: \(task.title) — \(task.description!)"
            : "Task [\(task.id)]: \(task.title)"
        Task {
            do {
                try await store.sendWorkerMessage(fromTmuxName: "ui", toTmuxName: target, message: body)
                if task.status == "todo" {
                    store.updateTask(id: task.id, status: "in_progress", assignee: target)
                }
                statusBanner = "Dispatched task to worker"
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func sendMessage() {
        let text = messageDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !targetTmuxName.isEmpty else { return }
        isSendingMessage = true
        errorMessage = nil
        Task {
            do {
                try await store.sendWorkerMessage(fromTmuxName: senderTmuxName, toTmuxName: targetTmuxName, message: text)
                messageDraft = ""
                statusBanner = "Message delivered to worker"
            } catch {
                errorMessage = error.localizedDescription
            }
            isSendingMessage = false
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

    private func nextStatus(_ current: String) -> String {
        switch current {
        case "todo": "in_progress"
        case "in_progress": "blocked"
        case "blocked": "done"
        default: "todo"
        }
    }

    private func statusIcon(_ status: String) -> String {
        switch status {
        case "done": "checkmark.circle.fill"
        case "in_progress": "bolt.circle.fill"
        case "blocked": "exclamationmark.octagon.fill"
        default: "circle"
        }
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "done": Color(red: 0.37, green: 0.84, blue: 0.53)
        case "in_progress": Color.accentColor
        case "blocked": Color(red: 1.0, green: 0.37, blue: 0.37)
        default: .secondary
        }
    }
}
