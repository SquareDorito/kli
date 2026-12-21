import KliCore
import ServiceManagement
import SwiftUI

struct SettingsView: View {
    @Bindable var store: KliStore
    @Environment(\.kliTypography) private var typo

    @AppStorage("kli-theme") private var themeName: String = "dark"

    // App UI typography
    @AppStorage("kli-app-font-family") private var appFontFamily: String = ""
    @AppStorage("kli-app-font-size") private var appFontSize: Double = KliAppTypography.defaultSize

    // Terminal appearance
    @AppStorage("kli-term-font-family") private var fontFamily: String = ""
    @AppStorage("kli-term-font-size") private var fontSize: Double = 12
    @AppStorage("kli-term-padding-x") private var paddingX: Double = 12
    @AppStorage("kli-term-padding-y") private var paddingY: Double = 10
    @AppStorage("kli-term-cursor-style") private var cursorStyle: String = "bar"
    @AppStorage("kli-term-cursor-blink") private var cursorBlink: Bool = true

    // General
    @AppStorage("kli-global-hotkey") private var globalHotkey: String = GlobalHotkeyPreset.cmdShiftK.rawValue
    @AppStorage("kli-notifications-enabled") private var notificationsEnabled: Bool = true

    @State private var serverURL: String = UserDefaults.standard.string(forKey: "kli-server-url") ?? "http://127.0.0.1:3001"
    @State private var authToken: String = UserDefaults.standard.string(forKey: "kli-auth-token") ?? ""
    @State private var autocompactEnabled: Bool = true
    @State private var autocompactThreshold: Double = 80
    @State private var codexAutocompactEnabled: Bool = true
    @State private var codexAutocompactThreshold: Double = 80
    @State private var appFonts: [String] = []
    @State private var terminalFonts: [String] = []
    @State private var savedBanner: String?
    @State private var launchAtLogin: Bool = false
    @State private var loginItemError: String?

    private var isBundledApp: Bool {
        Bundle.main.bundleIdentifier != nil && Bundle.main.bundleURL.pathExtension == "app"
    }

    var body: some View {
        TabView {
            appearanceTab
                .tabItem {
                    Label("Appearance", systemImage: "textformat")
                }

            autocompactTab
                .tabItem {
                    Label("Auto-Compact", systemImage: "arrow.down.right.and.arrow.up.left")
                }

            shortcutsTab
                .tabItem {
                    Label("General", systemImage: "command")
                }

            serverTab
                .tabItem {
                    Label("Server", systemImage: "server.rack")
                }
        }
        .padding(16)
        .frame(width: 540, height: 560)
        .preferredColorScheme(themeName != "light" ? .dark : .light)
        .onAppear {
            appFonts = KliTerminalTheme.availableAppFontFamilies()
            terminalFonts = KliTerminalTheme.availableMonospaceFontFamilies()
            if appFontFamily.isEmpty {
                appFontFamily = KliTerminalTheme.resolvePreferredAppFontFamily()
            }
            if fontFamily.isEmpty {
                fontFamily = KliTerminalTheme.resolvePreferredFontFamily()
            }
            if let cfg = store.usage?.config {
                autocompactEnabled = cfg.autocompactEnabled
                autocompactThreshold = Double(cfg.autocompactThresholdPct)
                codexAutocompactEnabled = cfg.codexAutocompactEnabled ?? true
                codexAutocompactThreshold = Double(cfg.codexAutocompactThresholdPct ?? 80)
            }
            if isBundledApp {
                launchAtLogin = SMAppService.mainApp.status == .enabled
            }
        }
    }

    private var appearanceTab: some View {
        Form {
            Section {
                Picker("Theme", selection: $themeName) {
                    Text("Dark").tag("dark")
                    Text("Light").tag("light")
                }
                .pickerStyle(.segmented)

                Picker("Font Family", selection: $appFontFamily) {
                    Text("System (SF Pro)").tag(KliAppTypography.systemFamilyTag)
                    Divider()
                    ForEach(appFonts, id: \.self) { fam in
                        Text(fam).tag(fam)
                    }
                }

                HStack {
                    Text("Font Size")
                    Slider(value: $appFontSize, in: 10 ... 18, step: 0.5)
                    Text("\(appFontSize, specifier: "%.1f")pt")
                        .font(typo.mono(delta: -1.5))
                        .frame(width: 46, alignment: .trailing)
                }

                HStack {
                    Text("Applies to sidebar, headers, command palette, dev tools & dialogs.")
                        .font(typo.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("Reset App") {
                        appFontFamily = KliTerminalTheme.resolvePreferredAppFontFamily()
                        appFontSize = KliAppTypography.defaultSize
                    }
                    .buttonStyle(.borderless)
                    .font(typo.caption)
                    .foregroundStyle(.secondary)
                }
            } header: {
                Text("App Interface")
                    .font(typo.sectionHeader)
            }

            Section {
                Picker("Font Family", selection: $fontFamily) {
                    ForEach(terminalFonts, id: \.self) { fam in
                        Text(fam).tag(fam)
                    }
                }

                HStack {
                    Text("Font Size")
                    Slider(value: $fontSize, in: 9 ... 24, step: 0.5)
                    Text("\(fontSize, specifier: "%.1f")pt")
                        .font(typo.mono(delta: -1.5))
                        .frame(width: 46, alignment: .trailing)
                }

                HStack {
                    Text("Horizontal Padding")
                    Slider(value: $paddingX, in: 0 ... 32, step: 1)
                    Text("\(Int(paddingX))px")
                        .font(typo.mono(delta: -1.5))
                        .frame(width: 46, alignment: .trailing)
                }

                HStack {
                    Text("Vertical Padding")
                    Slider(value: $paddingY, in: 0 ... 32, step: 1)
                    Text("\(Int(paddingY))px")
                        .font(typo.mono(delta: -1.5))
                        .frame(width: 46, alignment: .trailing)
                }

                Picker("Cursor Style", selection: $cursorStyle) {
                    Text("Bar").tag("bar")
                    Text("Block").tag("block")
                    Text("Underline").tag("underline")
                }
                .pickerStyle(.segmented)

                Toggle("Cursor Blink", isOn: $cursorBlink)

                HStack {
                    Spacer()
                    Button("Reset Terminal") {
                        fontFamily = KliTerminalTheme.resolvePreferredFontFamily()
                        fontSize = 12
                        paddingX = 12
                        paddingY = 10
                        cursorStyle = "bar"
                        cursorBlink = true
                    }
                    .buttonStyle(.borderless)
                    .font(typo.caption)
                    .foregroundStyle(.secondary)
                }
            } header: {
                Text("Terminal")
                    .font(typo.sectionHeader)
            }
        }
        .formStyle(.grouped)
        .scrollContentBackground(.hidden)
        .onChange(of: themeName) { _, next in
            KliTerminalTheme.applyFromDefaults()
            store.setTheme(next == "light" ? "light" : "dark")
        }
        .onChange(of: fontFamily) { _, _ in KliTerminalTheme.applyFromDefaults() }
        .onChange(of: fontSize) { _, _ in KliTerminalTheme.applyFromDefaults() }
        .onChange(of: cursorStyle) { _, _ in KliTerminalTheme.applyFromDefaults() }
        .onChange(of: cursorBlink) { _, _ in KliTerminalTheme.applyFromDefaults() }
    }

    private var autocompactTab: some View {
        Form {
            Section {
                Toggle("Automatically send /compact", isOn: $autocompactEnabled)
                    .onChange(of: autocompactEnabled) { _, next in
                        store.updateUsageConfig(enabled: next)
                    }

                HStack {
                    Text("Trigger Threshold")
                    Slider(value: $autocompactThreshold, in: 20 ... 95, step: 5) { editing in
                        if !editing {
                            store.updateUsageConfig(thresholdPct: Int(autocompactThreshold))
                        }
                    }
                    Text("\(Int(autocompactThreshold))%")
                        .font(typo.mono(delta: -1.5))
                        .frame(width: 42, alignment: .trailing)
                }
                .disabled(!autocompactEnabled)
            } header: {
                Text("agy Workers (Server-Side)")
                    .font(typo.sectionHeader)
            }

            Section {
                Toggle("Set default model_auto_compact_token_limit", isOn: $codexAutocompactEnabled)
                    .onChange(of: codexAutocompactEnabled) { _, next in
                        store.updateUsageConfig(codexEnabled: next)
                    }

                HStack {
                    Text("Default Threshold")
                    Slider(value: $codexAutocompactThreshold, in: 10 ... 95, step: 5) { editing in
                        if !editing {
                            store.updateUsageConfig(codexThresholdPct: Int(codexAutocompactThreshold))
                        }
                    }
                    Text("\(Int(codexAutocompactThreshold))%")
                        .font(typo.mono(delta: -1.5))
                        .frame(width: 42, alignment: .trailing)
                }
                .disabled(!codexAutocompactEnabled)

                Text("Applied automatically when launching, waking, or restarting Codex workers unless overridden per worker in the Compact menu.")
                    .font(typo.caption)
                    .foregroundStyle(.secondary)
            } header: {
                Text("Codex Workers (Global Default)")
                    .font(typo.sectionHeader)
            }
        }
        .formStyle(.grouped)
        .scrollContentBackground(.hidden)
    }

    private var shortcutsTab: some View {
        Form {
            Section {
                Picker("Show / Hide KLI", selection: $globalHotkey) {
                    ForEach(GlobalHotkeyPreset.allCases) { preset in
                        Text(preset.label).tag(preset.rawValue)
                    }
                }
                .onChange(of: globalHotkey) { _, _ in
                    GlobalHotkeyManager.shared.applyFromDefaults()
                }

                Text("Brings KliMac to the front from any app using macOS Carbon hotkeys (no Accessibility permissions required).")
                    .font(typo.caption)
                    .foregroundStyle(.secondary)
            } header: {
                Text("Global Summon Shortcut")
                    .font(typo.sectionHeader)
            }

            Section {
                Toggle("Alert on worker input, CI events, dev errors & auto-compact", isOn: $notificationsEnabled)
            } header: {
                Text("Notifications")
                    .font(typo.sectionHeader)
            }

            Section {
                Toggle("Launch KLI automatically at login", isOn: $launchAtLogin)
                    .disabled(!isBundledApp)
                    .onChange(of: launchAtLogin) { _, enabled in
                        guard isBundledApp else { return }
                        loginItemError = nil
                        do {
                            if enabled {
                                try SMAppService.mainApp.register()
                            } else {
                                try SMAppService.mainApp.unregister()
                            }
                        } catch {
                            loginItemError = error.localizedDescription
                            launchAtLogin = SMAppService.mainApp.status == .enabled
                        }
                    }

                if !isBundledApp {
                    Text("Install via `npm run mac:install` and launch /Applications/KLI.app to enable Login Item & native macOS notification banners.")
                        .font(typo.caption)
                        .foregroundStyle(.secondary)
                } else if let loginItemError {
                    Text(loginItemError)
                        .font(typo.caption)
                        .foregroundStyle(.red)
                }
            } header: {
                Text("Startup")
                    .font(typo.sectionHeader)
            }
        }
        .formStyle(.grouped)
        .scrollContentBackground(.hidden)
    }

    private var serverTab: some View {
        Form {
            TextField("KLI Server URL", text: $serverURL)
            SecureField("Bearer Token / PIN", text: $authToken)

            HStack {
                if let savedBanner {
                    Text(savedBanner)
                        .font(typo.caption)
                        .foregroundStyle(.green)
                }
                Spacer()
                Button("Save & Reconnect") {
                    if let url = URL(string: serverURL.trimmingCharacters(in: .whitespacesAndNewlines)) {
                        UserDefaults.standard.set(url.absoluteString, forKey: "kli-server-url")
                        UserDefaults.standard.set(authToken, forKey: "kli-auth-token")
                        store.configure(baseURL: url, authToken: authToken.isEmpty ? nil : authToken)
                        savedBanner = "Connected"
                    }
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .formStyle(.grouped)
        .scrollContentBackground(.hidden)
    }
}
