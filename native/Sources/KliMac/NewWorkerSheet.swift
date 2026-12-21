import KliCore
import SwiftUI

struct NewWorkerSheet: View {
    @Bindable var store: KliStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.kliTypography) private var typo

    @State private var selectedProjectId: String = "__home__"
    @State private var kind: String = "agy"
    @State private var label: String = ""
    @State private var mode: String = "auto"
    @State private var effort: String = "medium"
    @State private var model: String = ""
    @State private var continueLast: Bool = false
    @State private var sandbox: Bool = false
    @State private var initialPrompt: String = ""
    @State private var useWorktree: Bool = false
    @State private var worktreeBranch: String = ""
    @State private var submitting: Bool = false
    @State private var errorMessage: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label("New Worker", systemImage: "terminal")
                    .font(typo.headline)
                Spacer()
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.borderless)
            }

            Form {
                Picker("Provider", selection: $kind) {
                    Text("agy").tag("agy")
                    Text("Codex").tag("codex")
                    Text("Shell").tag("shell")
                }
                .pickerStyle(.segmented)

                Picker("Workspace", selection: $selectedProjectId) {
                    Text("~ (Home / Standalone)").tag("__home__")
                    ForEach(store.projects) { proj in
                        Text(proj.displayName).tag(proj.id)
                    }
                }

                TextField("Worker name (optional — auto-named if blank)", text: $label)

                if kind == "agy" {
                    HStack {
                        Picker("Mode", selection: $mode) {
                            Text("auto").tag("auto")
                            Text("plan").tag("plan")
                            Text("accept-edits").tag("accept-edits")
                        }
                        Picker("Effort", selection: $effort) {
                            Text("low").tag("low")
                            Text("medium").tag("medium")
                            Text("high").tag("high")
                            Text("xhigh").tag("xhigh")
                        }
                    }
                    TextField("Model override (optional)", text: $model)
                    TextField("Initial prompt (optional)", text: $initialPrompt)
                    HStack(spacing: 16) {
                        Toggle("Continue last chat", isOn: $continueLast)
                        Toggle("Sandbox", isOn: $sandbox)
                    }
                } else if kind == "codex" {
                    TextField("Model override (optional)", text: $model)
                    TextField("Initial prompt (optional)", text: $initialPrompt)
                    Toggle("Resume last session (resume --last)", isOn: $continueLast)
                }

                if selectedProjectId != "__home__" {
                    Toggle("Launch in isolated Git worktree", isOn: $useWorktree)
                    if useWorktree {
                        TextField("Branch name (e.g. feat/native-ui)", text: $worktreeBranch)
                    }
                }
            }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)

            if let errorMessage {
                Text(errorMessage)
                    .font(typo.caption)
                    .foregroundStyle(.red)
            }

            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(submitting ? "Launching…" : "Launch Worker") {
                    launch()
                }
                .keyboardShortcut(.defaultAction)
                .disabled(submitting)
            }
        }
        .padding(18)
        .frame(width: 460)
        .onAppear {
            if let explicit = store.newWorkerProjectId,
               store.projects.contains(where: { $0.id == explicit })
            {
                selectedProjectId = explicit
            } else if let activeProjId = store.activeSession?.projectId,
                      store.projects.contains(where: { $0.id == activeProjId })
            {
                selectedProjectId = activeProjId
            } else if let first = store.projects.first {
                selectedProjectId = first.id
            }
            store.newWorkerProjectId = nil
        }
    }

    private func launch() {
        submitting = true
        errorMessage = nil
        let isHome = selectedProjectId == "__home__"
        let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedModel = model.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedPrompt = initialPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedBranch = worktreeBranch.trimmingCharacters(in: .whitespacesAndNewlines)

        let req = KliCreateSessionRequest(
            projectId: isHome ? nil : selectedProjectId,
            useHomeDir: isHome ? true : nil,
            label: trimmedLabel.isEmpty ? nil : trimmedLabel,
            kind: kind,
            backend: "tmux",
            mode: mode,
            effort: effort,
            model: trimmedModel.isEmpty ? nil : trimmedModel,
            sandbox: sandbox,
            continueLast: continueLast,
            initialPrompt: trimmedPrompt.isEmpty ? nil : trimmedPrompt,
            worktreeBranch: (!isHome && useWorktree && !trimmedBranch.isEmpty) ? trimmedBranch : nil
        )

        Task {
            do {
                _ = try await store.createSession(req)
                dismiss()
            } catch {
                errorMessage = error.localizedDescription
            }
            submitting = false
        }
    }
}
