import AppKit
import Carbon.HIToolbox
import Foundation

enum GlobalHotkeyPreset: String, CaseIterable, Identifiable {
    case off = "off"
    case optionSpace = "opt-space"
    case cmdShiftK = "cmd-shift-k"
    case ctrlOptionK = "ctrl-opt-k"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .off: "Disabled"
        case .optionSpace: "⌥ Space"
        case .cmdShiftK: "⌘⇧ K"
        case .ctrlOptionK: "⌃⌥ K"
        }
    }

    var keyCode: UInt32 {
        switch self {
        case .off: 0
        case .optionSpace: UInt32(kVK_Space)
        case .cmdShiftK, .ctrlOptionK: UInt32(kVK_ANSI_K)
        }
    }

    var modifiers: UInt32 {
        switch self {
        case .off: 0
        case .optionSpace: UInt32(optionKey)
        case .cmdShiftK: UInt32(cmdKey | shiftKey)
        case .ctrlOptionK: UInt32(controlKey | optionKey)
        }
    }
}

@MainActor
final class GlobalHotkeyManager {
    static let shared = GlobalHotkeyManager()

    private var hotKeyRef: EventHotKeyRef?
    private var eventHandlerRef: EventHandlerRef?
    private let signature: OSType = 0x4B4C4948 // 'KLIH'

    private init() {}

    func applyFromDefaults() {
        let raw = UserDefaults.standard.string(forKey: "kli-global-hotkey") ?? GlobalHotkeyPreset.cmdShiftK.rawValue
        let preset = GlobalHotkeyPreset(rawValue: raw) ?? .cmdShiftK
        register(preset: preset)
    }

    func register(preset: GlobalHotkeyPreset) {
        unregister()
        guard preset != .off else { return }

        if eventHandlerRef == nil {
            var spec = EventTypeSpec(
                eventClass: OSType(kEventClassKeyboard),
                eventKind: UInt32(kEventHotKeyPressed)
            )
            let handler: EventHandlerUPP = { _, _, _ in
                Task { @MainActor in
                    GlobalHotkeyManager.shared.toggleAppVisibility()
                }
                return noErr
            }
            InstallEventHandler(
                GetApplicationEventTarget(),
                handler,
                1,
                &spec,
                nil,
                &eventHandlerRef
            )
        }

        let hotKeyID = EventHotKeyID(signature: signature, id: 1)
        RegisterEventHotKey(
            preset.keyCode,
            preset.modifiers,
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
    }

    func unregister() {
        if let ref = hotKeyRef {
            UnregisterEventHotKey(ref)
            hotKeyRef = nil
        }
    }

    private func toggleAppVisibility() {
        if NSApplication.shared.isActive {
            NSApplication.shared.hide(nil)
        } else {
            NSApplication.shared.activate(ignoringOtherApps: true)
            for win in NSApplication.shared.windows where win.canBecomeMain {
                win.makeKeyAndOrderFront(nil)
                break
            }
        }
    }
}
