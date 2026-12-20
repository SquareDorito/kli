import Foundation
import GhosttyTerminal

@MainActor
enum KliTerminalTheme {
    static func configureGhostty(dark: Bool = true, fontSize: Float = 12.5) {
        let config = TerminalConfiguration { builder in
            builder.withFontFamily("Iosevka Nerd Font Mono")
            builder.withFontSize(fontSize)
            builder.withCursorStyle(.bar)
            builder.withCursorStyleBlink(true)
            builder.withWindowPaddingX(8)
            builder.withWindowPaddingY(6)

            if dark {
                builder.withBackground("#262626")
                builder.withForeground("#eeeeee")
                builder.withCursorColor("#00ffff")
                builder.withCursorText("#000000")
                builder.withSelectionBackground("#264f5a")
            } else {
                builder.withBackground("#ffffff")
                builder.withForeground("#172128")
                builder.withCursorColor("#005f87")
                builder.withCursorText("#ffffff")
                builder.withSelectionBackground("#cce3ef")
            }

            builder.withCustom("keybind", "shift+enter=text:\\x1b\\r")
            builder.withCustom("clipboard-read", "allow")
            builder.withCustom("clipboard-write", "allow")
            builder.withCustom("copy-on-select", "clipboard")
            builder.withCustom("scrollback-limit", "25000000")
        }

        _ = TerminalController.shared.setTerminalConfiguration(config)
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
