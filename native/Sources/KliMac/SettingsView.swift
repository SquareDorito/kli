import KliCore
import SwiftUI

struct SettingsView: View {
    @Bindable var store: KliStore

    @AppStorage("kli-theme") private var themeName: String = "dark"
    @AppStorage("kli-term-font-family") private var fontFamily: String = ""
    @AppStorage("kli-term-font-size") private var fontSize: Double = 12
    @AppStorage("kli-term-padding-x") private var paddingX: Double = 12
    @AppStorage("kli-term-padding-y") private var paddingY: Double = 10
    @AppStorage("kli-term-cursor-style") private var cursorStyle: String = "bar"
    @AppStorage("kli-term-cursor-blink") private var cursorBlink: Bool = true

    @State private var serverURL: String = UserDefaults.standard.string(forKey: "kli-server-url") ?? "http://127.0.0.1:3001"
    @State private var authToken: String = UserDefaults.standard.string(forKey: "kli-auth-token") ?? ""
    @State private var autocompactEnabled: Bool = true
    @State private var autocompactThreshold: Double = 80
    @State private var fonts: [String] = []
    @State private var savedBanner: String?

    var body: some View {
        TabView {
            terminalTab
                .tabItem {
                    Label("Terminal", systemImage: "terminal")
                }

            autocompactTab
                .tabItem {
                    Label("Auto-Compact", systemImage: "arrow.down.right.and.arrow.up.left")
                }

            serverTab
                .tabItem {
                    Label("Server", systemImage: "server.rack")
                }
        }
        .padding(16)
        .frame(width: 480, height: 360)
        .preferredColorScheme(themeName != "light" ? .dark : .light)
        .onAppear {
            fonts = KliTerminalTheme.availableMonospaceFontFamilies()
            if fontFamily.isEmpty {
                fontFamily = KliTerminalTheme.resolvePreferredFontFamily()
            }
            if let cfg = store.usage?.config {
                autocompactEnabled = cfg.autocompactEnabled
                autocompactThreshold = Double(cfg.autocompactThresholdPct)
            }
        }
    }

    private var terminalTab: some View {
        Form {
            Picker("Appearance", selection: $themeName) {
                Text("Dark").tag("dark")
                Text("Light").tag("light")
            }
            .pickerStyle(.segmented)

            Picker("Font Family", selection: $fontFamily) {
                ForEach(fonts, id: \.self) { fam in
                    Text(fam).tag(fam)
                }
            }

            HStack {
                Text("Font Size")
                Slider(value: $fontSize, in: 9 ... 24, step: 0.5)
                Text("\(fontSize, specifier: "%.1f")pt")
                    .font(.system(size: 11, design: .monospaced))
                    .frame(width: 42, alignment: .trailing)
            }

            HStack {
                Text("Horizontal Padding")
                Slider(value: $paddingX, in: 0 ... 32, step: 1)
                Text("\(Int(paddingX))px")
                    .font(.system(size: 11, design: .monospaced))
                    .frame(width: 42, alignment: .trailing)
            }

            HStack {
                Text("Vertical Padding")
                Slider(value: $paddingY, in: 0 ... 32, step: 1)
                Text("\(Int(paddingY))px")
                    .font(.system(size: 11, design: .monospaced))
                    .frame(width: 42, alignment: .trailing)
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
                Button("Reset Defaults") {
                    fontFamily = KliTerminalTheme.resolvePreferredFontFamily()
                    fontSize = 12
                    paddingX = 12
                    paddingY = 10
                    cursorStyle = "bar"
                    cursorBlink = true
                }
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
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
            Section("agy Workers (Server-Side)") {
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
                        .font(.system(size: 11, design: .monospaced))
                        .frame(width: 38, alignment: .trailing)
                }
                .disabled(!autocompactEnabled)

                Text("KLI monitors agy transcripts server-side and automatically sends /compact once context hits the threshold while idle.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Codex Workers") {
                Text("Codex enforces auto-compact natively via model_auto_compact_token_limit. Adjust per-worker thresholds from the Compact button in the worker header.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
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
                        .font(.caption)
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
