import AppKit
import KliCore
import SwiftUI
import UniformTypeIdentifiers

struct PromptComposerView: View {
    @Bindable var store: KliStore
    @Binding var draft: String
    let onSendToActiveSurface: (_ text: String, _ submit: Bool) -> Bool

    @Environment(\.dismiss) private var dismiss
    @Environment(\.kliTypography) private var typo

    @State private var targetTmuxName: String = ""
    @State private var submitOnSend: Bool = true
    @State private var isDropTargeted: Bool = false
    @State private var isSending: Bool = false
    @State private var feedbackBanner: String?
    @State private var errorMessage: String?
    @FocusState private var editorFocused: Bool

    private var liveWorkers: [KliSession] {
        store.visibleWorkers.filter { !$0.isSuspended }
    }

    private var targetSession: KliSession? {
        liveWorkers.first { $0.tmuxName == targetTmuxName } ?? store.activeSession
    }

    var body: some View {
        VStack(spacing: 0) {
            // Header
            HStack(spacing: 10) {
                Image(systemName: "square.and.pencil")
                    .foregroundStyle(Color.accentColor)
                Text("Prompt Composer")
                    .font(typo.headline)

                if !liveWorkers.isEmpty {
                    Picker("Target", selection: $targetTmuxName) {
                        ForEach(liveWorkers) { sess in
                            Text("[\(sess.providerTag)] \(sess.label)").tag(sess.tmuxName)
                        }
                    }
                    .labelsHidden()
                    .frame(maxWidth: 260)
                }

                Spacer()

                Button("Cancel") { dismiss() }
                    .keyboardShortcut(.escape, modifiers: [])
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)

            Divider()

            // Multiline editor with drag-and-drop media support
            ZStack(alignment: .topLeading) {
                TextEditor(text: $draft)
                    .font(typo.body)
                    .scrollContentBackground(.hidden)
                    .padding(10)
                    .focused($editorFocused)

                if draft.isEmpty {
                    Text("Write a multiline prompt… Enter adds a newline, ⌘↩ sends. Drop screenshots/files here or click Paste Image.")
                        .font(typo.body)
                        .foregroundStyle(.tertiary)
                        .padding(.horizontal, 15)
                        .padding(.vertical, 11)
                        .allowsHitTesting(false)
                }
            }
            .frame(minHeight: 220, maxHeight: .infinity)
            .background(Color.secondary.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 8)
                    .strokeBorder(
                        isDropTargeted ? Color.accentColor : Color.secondary.opacity(0.22),
                        lineWidth: isDropTargeted ? 2 : 1
                    )
            )
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .padding(14)
            .onDrop(of: [.fileURL, .image], isTargeted: $isDropTargeted) { providers in
                KliMediaPaste.extractDroppedPaths(providers: providers) { paths in
                    guard !paths.isEmpty else { return }
                    appendPathsToDraft(paths)
                    feedbackBanner = "Attached \(paths.count) item(s)"
                }
                return true
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(typo.caption)
                    .foregroundStyle(.red)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 6)
            } else if let feedbackBanner {
                Text(feedbackBanner)
                    .font(typo.caption)
                    .foregroundStyle(.green)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 6)
            }

            Divider()

            // Footer actions
            HStack(spacing: 10) {
                Button {
                    pasteClipboardImage()
                } label: {
                    Label("Paste Image", systemImage: "photo.on.rectangle")
                }
                .controlSize(.small)
                .help("Save clipboard screenshot to /tmp/kli-media and insert path")

                Button {
                    pickAttachmentFile()
                } label: {
                    Label("Attach File…", systemImage: "paperclip")
                }
                .controlSize(.small)

                if !draft.isEmpty {
                    Button("Clear") { draft = "" }
                        .buttonStyle(.borderless)
                        .font(typo.caption)
                        .foregroundStyle(.secondary)
                }

                Spacer()

                Toggle("Submit (Enter)", isOn: $submitOnSend)
                    .font(typo.caption)

                Button(isSending ? "Sending…" : (submitOnSend ? "Send (⌘↩)" : "Paste to Input (⌘↩)")) {
                    sendPrompt()
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.return, modifiers: [.command])
                .disabled(isSending || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || targetSession == nil)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .frame(width: 660, height: 400)
        .onAppear {
            targetTmuxName = store.activeSessionName ?? liveWorkers.first?.tmuxName ?? ""
            editorFocused = true
        }
    }

    private func appendPathsToDraft(_ paths: [String]) {
        let escaped = paths.map(KliMediaPaste.shellEscapePath).joined(separator: " ")
        if draft.isEmpty || draft.hasSuffix(" ") || draft.hasSuffix("\n") {
            draft += escaped + " "
        } else {
            draft += "\n" + escaped + " "
        }
    }

    private func pasteClipboardImage() {
        errorMessage = nil
        if let url = KliMediaPaste.saveClipboardImage(allowWhenStringPresent: true) {
            appendPathsToDraft([url.path])
            feedbackBanner = "Attached screenshot → \(url.lastPathComponent)"
        } else {
            let files = KliMediaPaste.clipboardFileURLs()
            if !files.isEmpty {
                appendPathsToDraft(files.map(\.path))
                feedbackBanner = "Attached \(files.count) file(s) from clipboard"
            } else {
                errorMessage = "No image or file found on clipboard"
            }
        }
    }

    private func pickAttachmentFile() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.prompt = "Attach"
        if panel.runModal() == .OK, !panel.urls.isEmpty {
            appendPathsToDraft(panel.urls.map(\.path))
            feedbackBanner = "Attached \(panel.urls.count) item(s)"
        }
    }

    private func sendPrompt() {
        guard let target = targetSession else { return }
        let text = draft.trimmingCharacters(in: .newlines)
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }

        // If sending to the currently visible active Ghostty surface, inject directly via bracketed paste
        if target.tmuxName == store.activeSessionName,
           onSendToActiveSurface(text, submitOnSend)
        {
            draft = ""
            dismiss()
            return
        }

        // Otherwise send via KLI server (uses tmux bracketed paste buffer for multiline!)
        isSending = true
        errorMessage = nil
        Task {
            do {
                try await store.api.sendKeys(target.tmuxName, keys: text, enter: submitOnSend, preferAgy: true)
                draft = ""
                dismiss()
            } catch {
                errorMessage = error.localizedDescription
            }
            isSending = false
        }
    }
}
