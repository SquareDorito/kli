import AppKit
import CoreText
import Foundation
import GhosttyTerminal

@MainActor
enum KliTerminalTheme {
    /// Exact match to KLI web's DARK_TMUX_THEME (client/src/components/TerminalPane.jsx)
    static let darkPalette: [String] = [
        "#1c1c1c", "#ff5f5f", "#5fd787", "#ffd75f", "#0087af", "#afafff", "#00ffff", "#bcbcbc",
        "#808080", "#ff8787", "#87ffaf", "#ffff87", "#5fd7ff", "#d7afff", "#87ffff", "#eeeeee",
    ]

    /// Exact match to KLI web's LIGHT_TMUX_THEME (client/src/components/TerminalPane.jsx)
    static let lightPalette: [String] = [
        "#172128", "#c93644", "#1b8a4b", "#b87a00", "#005f87", "#6c4ec4", "#007ea7", "#d3dfe8",
        "#708291", "#df4b59", "#28a35d", "#d49000", "#0077b6", "#8465de", "#0096c7", "#f6f9fb",
    ]

    static let kliTheme = TerminalTheme(
        light: TerminalConfiguration { builder in
            builder.withBackground("#ffffff")
            builder.withForeground("#172128")
            builder.withCursorColor("#005f87")
            builder.withCursorText("#ffffff")
            builder.withSelectionBackground("#cde3ef")
            builder.withSelectionForeground("#172128")
            for (idx, hex) in lightPalette.enumerated() {
                builder.withPalette(idx, color: hex)
            }
        },
        dark: TerminalConfiguration { builder in
            builder.withBackground("#262626")
            builder.withForeground("#eeeeee")
            builder.withCursorColor("#00ffff")
            builder.withCursorText("#000000")
            builder.withSelectionBackground("#264f5a")
            builder.withSelectionForeground("#eeeeee")
            for (idx, hex) in darkPalette.enumerated() {
                builder.withPalette(idx, color: hex)
            }
        }
    )

    nonisolated static let preferredFontOrder = [
        "Iosevka Nerd Font Mono",
        "Iosevka Nerd Font",
        "Iosevka Nerd Font Propo",
        "MesloLGS NF",
        "JetBrains Mono",
        "Fira Code",
        "SF Mono",
        "Menlo",
        "Monaco",
    ]

    nonisolated static let preferredAppFontOrder = [
        "Iosevka Nerd Font",
        "Iosevka Nerd Font Mono",
        "Iosevka Nerd Font Propo",
        "MesloLGS NF",
        "JetBrains Mono",
        "Fira Code",
        "SF Mono",
        "Menlo",
    ]

    nonisolated static func availableMonospaceFontFamilies() -> [String] {
        let all = ((CTFontManagerCopyAvailableFontFamilyNames() as? [String]) ?? [])
            .filter { !$0.hasPrefix(".") }
        let installed = Set(all)
        var ordered: [String] = []
        for name in preferredFontOrder where installed.contains(name) {
            ordered.append(name)
        }
        let extras = all.filter { family in
            !ordered.contains(family)
                && (family.localizedCaseInsensitiveContains("mono")
                    || family.localizedCaseInsensitiveContains("nerd")
                    || family.localizedCaseInsensitiveContains("code")
                    || family.localizedCaseInsensitiveContains("iosevka")
                    || family.localizedCaseInsensitiveContains("meslo"))
        }.sorted()
        ordered.append(contentsOf: extras)
        return ordered.isEmpty ? ["Menlo"] : ordered
    }

    nonisolated static func availableAppFontFamilies() -> [String] {
        let all = ((CTFontManagerCopyAvailableFontFamilyNames() as? [String]) ?? [])
            .filter { !$0.hasPrefix(".") }
        let installed = Set(all)
        var ordered: [String] = []
        for name in preferredAppFontOrder where installed.contains(name) {
            ordered.append(name)
        }
        let remaining = all.filter { !ordered.contains($0) }.sorted()
        ordered.append(contentsOf: remaining)
        return ordered
    }

    nonisolated static func resolvePreferredFontFamily(_ override: String? = nil) -> String {
        let families = (CTFontManagerCopyAvailableFontFamilyNames() as? [String]) ?? []
        let installed = Set(families)
        if let override, !override.isEmpty, installed.contains(override) {
            return override
        }
        for family in preferredFontOrder where installed.contains(family) {
            return family
        }
        return "Menlo"
    }

    nonisolated static func resolvePreferredAppFontFamily(_ override: String? = nil) -> String {
        let families = (CTFontManagerCopyAvailableFontFamilyNames() as? [String]) ?? []
        let installed = Set(families)
        if let override, !override.isEmpty, installed.contains(override) {
            return override
        }
        for family in preferredAppFontOrder where installed.contains(family) {
            return family
        }
        return KliAppTypography.systemFamilyTag
    }

    static func apply(
        dark: Bool,
        fontSize: Float = 12,
        fontFamily overrideFamily: String? = nil,
        cursorStyleRaw: String = "bar",
        cursorBlink: Bool = true
    ) {
        NSApplication.shared.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)

        let fontFamily = resolvePreferredFontFamily(overrideFamily)
        let cursorStyle: TerminalCursorStyle = switch cursorStyleRaw {
        case "block": .block
        case "underline": .underline
        default: .bar
        }

        let baseConfig = TerminalConfiguration { builder in
            builder.withFontFamily(fontFamily)
            builder.withFontSize(fontSize)
            builder.withCursorStyle(cursorStyle)
            builder.withCursorStyleBlink(cursorBlink)
            builder.withWindowPaddingX(0)
            builder.withWindowPaddingY(0)
            builder.withCustom("clipboard-read", "allow")
            builder.withCustom("clipboard-write", "allow")
            builder.withCustom("copy-on-select", "clipboard")
            builder.withCustom("scrollback-limit", "25000000")
            builder.withCustom("keybind", "shift+enter=text:\\x1b\\r")
            // Unbind Ghostty defaults that belong to KliMac app shortcuts
            builder.withCustom("keybind", "super+shift+p=unbind")
            builder.withCustom("keybind", "super+n=unbind")
            builder.withCustom("keybind", "super+d=unbind")
            builder.withCustom("keybind", "super+g=unbind")
            builder.withCustom("keybind", "super+e=unbind")
            builder.withCustom("keybind", "super+t=unbind")
            builder.withCustom("keybind", "super+up=unbind")
            builder.withCustom("keybind", "super+down=unbind")
            builder.withCustom("keybind", "super+shift+up=unbind")
            builder.withCustom("keybind", "super+shift+down=unbind")
        }

        let controller = TerminalController.shared
        _ = controller.setTheme(kliTheme)
        controller.setColorScheme(dark ? .dark : .light)
        let ok = controller.setTerminalConfiguration(baseConfig)
        if !ok {
            let safeConfig = TerminalConfiguration { builder in
                builder.withFontFamily(fontFamily)
                builder.withFontSize(fontSize)
                builder.withCursorStyle(cursorStyle)
                builder.withCursorStyleBlink(cursorBlink)
            }
            _ = controller.setTerminalConfiguration(safeConfig)
            if let issue = controller.lastConfigurationIssue {
                fputs("[KliMac] Ghostty config fallback used (\(issue))\n", stderr)
            }
        }
    }

    static func applyFromDefaults() {
        let defaults = UserDefaults.standard
        let dark = (defaults.string(forKey: "kli-theme") ?? "dark") != "light"
        let size = defaults.double(forKey: "kli-term-font-size")
        let fontFamily = defaults.string(forKey: "kli-term-font-family")
        let cursorStyle = defaults.string(forKey: "kli-term-cursor-style") ?? "bar"
        let cursorBlink = defaults.object(forKey: "kli-term-cursor-blink") as? Bool ?? true
        apply(
            dark: dark,
            fontSize: size >= 9 ? Float(size) : 12,
            fontFamily: fontFamily,
            cursorStyleRaw: cursorStyle,
            cursorBlink: cursorBlink
        )
    }

    static func resolveTmuxPath() -> String {
        for candidate in ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"] {
            if FileManager.default.isExecutableFile(atPath: candidate) {
                return candidate
            }
        }
        return "tmux"
    }
}
