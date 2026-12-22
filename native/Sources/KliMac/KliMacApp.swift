import AppKit
import KliCore
import SwiftUI

@main
struct KliMacApp: App {
    @State private var store: KliStore

    init() {
        let savedURL = UserDefaults.standard.string(forKey: "kli-server-url")
            .flatMap(URL.init(string:))
            ?? URL(string: "http://127.0.0.1:3001")!
        let savedToken = UserDefaults.standard.string(forKey: "kli-auth-token")
            ?? ProcessInfo.processInfo.environment["KLI_AUTH_TOKEN"]
        let kliStore = KliStore(config: KliServerConfig(baseURL: savedURL, authToken: savedToken))
        _store = State(initialValue: kliStore)

        KliTerminalTheme.applyFromDefaults()
        GlobalHotkeyManager.shared.applyFromDefaults()
        KliNotificationManager.shared.configure { tmuxName in
            kliStore.selectSession(tmuxName)
        }
        kliStore.onNotificationEvent = { ev in
            KliNotificationManager.shared.handleEvent(ev)
        }
        kliStore.start()
        NSApplication.shared.setActivationPolicy(.regular)
    }

    var body: some Scene {
        WindowGroup("KLI") {
            WorkspaceView(store: store)
                .kliAppTypography()
                .frame(minWidth: 900, minHeight: 580)
        }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Worker") {
                    store.openNewWorker(projectId: nil)
                }
                .keyboardShortcut("n", modifiers: [.command])

                Button("Command Palette") {
                    store.showCommandPalette.toggle()
                }
                .keyboardShortcut("p", modifiers: [.command, .shift])

                Button("Git & PR Inspector") {
                    store.showGitInspector.toggle()
                }
                .keyboardShortcut("g", modifiers: [.command])

                Button("Dev Tools") {
                    store.showDevToolsSheet.toggle()
                }
                .keyboardShortcut("d", modifiers: [.command])

                Button("Prompt Composer") {
                    store.showPromptComposer.toggle()
                }
                .keyboardShortcut("e", modifiers: [.command])

                Button("Tasks & Messages") {
                    store.showTasksDrawer.toggle()
                }
                .keyboardShortcut("t", modifiers: [.command])
            }
            CommandGroup(replacing: .printItem) {}
            CommandMenu("Workers") {
                Button("Previous Worker in Project") {
                    store.stepWorkerInProject(delta: -1)
                }
                .keyboardShortcut(.upArrow, modifiers: [.control])

                Button("Next Worker in Project") {
                    store.stepWorkerInProject(delta: 1)
                }
                .keyboardShortcut(.downArrow, modifiers: [.control])

                Button("Previous Project") {
                    store.stepProject(delta: -1)
                }
                .keyboardShortcut(.upArrow, modifiers: [.control, .shift])

                Button("Next Project") {
                    store.stepProject(delta: 1)
                }
                .keyboardShortcut(.downArrow, modifiers: [.control, .shift])

                Button("Compact Active Worker") {
                    if let active = store.activeSessionName {
                        store.compactSession(active)
                    }
                }
                .keyboardShortcut("c", modifiers: [.command, .shift])

                Button("Kill Active Worker") {
                    if let active = store.activeSessionName {
                        store.killSession(active)
                    }
                }
                .keyboardShortcut("w", modifiers: [.command])

                Button("Sleep All Idle Workers") {
                    store.suspendIdleSessions()
                }

                Divider()

                Button("Open Web UI in Browser") {
                    NSWorkspace.shared.open(store.serverURL)
                }

                Button("Refresh") {
                    Task {
                        await store.refresh(reconcile: true)
                        await store.refreshPorts()
                    }
                }
                .keyboardShortcut("r", modifiers: [.command])
            }
        }

        Settings {
            SettingsView(store: store)
                .kliAppTypography()
        }

        MenuBarExtra {
            let live = store.visibleWorkers.filter { !$0.isSuspended }
            if live.isEmpty {
                Text("No live workers")
            } else {
                ForEach(live) { sess in
                    Button("[\(sess.providerTag)] \(sess.label)") {
                        store.selectSession(sess.tmuxName)
                        NSApplication.shared.activate(ignoringOtherApps: true)
                    }
                }
            }
            Divider()
            Button("New Worker…") {
                store.openNewWorker(projectId: nil)
                NSApplication.shared.activate(ignoringOtherApps: true)
            }
            Button("Git & PR Inspector…") {
                store.showGitInspector = true
                NSApplication.shared.activate(ignoringOtherApps: true)
            }
            Button("Dev Tools…") {
                store.showDevToolsSheet = true
                NSApplication.shared.activate(ignoringOtherApps: true)
            }
            Button("Tasks & Messages…") {
                store.showTasksDrawer = true
                NSApplication.shared.activate(ignoringOtherApps: true)
            }
            Button("Prompt Composer…") {
                store.showPromptComposer = true
                NSApplication.shared.activate(ignoringOtherApps: true)
            }
            Button("Sleep Idle Workers") {
                store.suspendIdleSessions()
            }
            Button("Refresh") {
                Task {
                    await store.refresh(reconcile: true)
                    await store.refreshPorts()
                }
            }
            Divider()
            Button("Quit KLI") {
                NSApplication.shared.terminate(nil)
            }
        } label: {
            Image(systemName: menuBarSymbol(for: store.aggregateStatus))
        }
    }

    private func menuBarSymbol(for status: String) -> String {
        switch status {
        case "red": "exclamationmark.circle.fill"
        case "green": "bolt.circle.fill"
        case "blue": "checkmark.circle.fill"
        default: "terminal.fill"
        }
    }
}
