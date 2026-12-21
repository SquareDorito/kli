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

    static func resolvePreferredFontFamily() -> String {
        let families = (CTFontManagerCopyAvailableFontFamilyNames() as? [String]) ?? []
        let installed = Set(families)
        let preferred = [
            "Iosevka Nerd Font Mono",
            "Iosevka Nerd Font",
            "MesloLGS NF",
            "JetBrains Mono",
            "SF Mono",
            "Menlo",
        ]
        for family in preferred where installed.contains(family) {
            return family
        }
        return "Menlo"
    }

    static func apply(dark: Bool, fontSize: Float = 12) {
        NSApplication.shared.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)

        let fontFamily = resolvePreferredFontFamily()
        let baseConfig = TerminalConfiguration { builder in
            builder.withFontFamily(fontFamily)
            builder.withFontSize(fontSize)
            builder.withCursorStyle(.bar)
            builder.withCursorStyleBlink(true)
            builder.withWindowPaddingX(8)
            builder.withWindowPaddingY(6)
            builder.withCustom("clipboard-read", "allow")
            builder.withCustom("clipboard-write", "allow")
            builder.withCustom("copy-on-select", "clipboard")
            builder.withCustom("scrollback-limit", "25000000")
            builder.withCustom("keybind", "shift+enter=text:\\x1b\\r")
        }

        let controller = TerminalController.shared
        _ = controller.setTheme(kliTheme)
        controller.setColorScheme(dark ? .dark : .light)
        let ok = controller.setTerminalConfiguration(baseConfig)
        if !ok {
            // Fallback without custom directives in case a Ghostty build rejects one
            let safeConfig = TerminalConfiguration { builder in
                builder.withFontFamily(fontFamily)
                builder.withFontSize(fontSize)
                builder.withCursorStyle(.bar)
                builder.withCursorStyleBlink(true)
                builder.withWindowPaddingX(8)
                builder.withWindowPaddingY(6)
            }
            _ = controller.setTerminalConfiguration(safeConfig)
            if let issue = controller.lastConfigurationIssue {
                fputs("[KliMac] Ghostty config fallback used (\(issue))\n", stderr)
            }
        }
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
