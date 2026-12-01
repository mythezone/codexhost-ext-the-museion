import Carbon
import Foundation

final class GlobalHotkeyManager: @unchecked Sendable {
    struct HotkeySpec {
        let id: UInt32
        let action: String
        let label: String
        let keyCode: UInt32
        let modifiers: UInt32
    }

    private var eventHandlerRef: EventHandlerRef?
    private var hotKeyRefs: [EventHotKeyRef] = []
    private let specs: [HotkeySpec]
    private var actionById: [UInt32: (String, String)] = [:]
    var onTrigger: ((String, String) -> Void)?

    // Option + Shift defaults: ⌥⇧ + M/S/C/F/Q/A/Z
    static let defaultSpecs: [HotkeySpec] = {
        let mods = UInt32(optionKey | shiftKey)
        return [
            HotkeySpec(id: 1, action: "toggle_meeting", label: "⌥⇧M", keyCode: UInt32(kVK_ANSI_M), modifiers: mods),
            HotkeySpec(id: 2, action: "capture_now", label: "⌥⇧S", keyCode: UInt32(kVK_ANSI_S), modifiers: mods),
            HotkeySpec(id: 3, action: "new_chapter", label: "⌥⇧C", keyCode: UInt32(kVK_ANSI_C), modifiers: mods),
            HotkeySpec(id: 4, action: "toggle_freeze", label: "⌥⇧F", keyCode: UInt32(kVK_ANSI_F), modifiers: mods),
            HotkeySpec(id: 5, action: "star_page", label: "⌥⇧Q", keyCode: UInt32(kVK_ANSI_Q), modifiers: mods),
            HotkeySpec(id: 6, action: "quick_ask", label: "⌥⇧A", keyCode: UInt32(kVK_ANSI_A), modifiers: mods),
            HotkeySpec(id: 7, action: "undo_auto_page", label: "⌥⇧Z", keyCode: UInt32(kVK_ANSI_Z), modifiers: mods)
        ]
    }()

    init(specs: [HotkeySpec] = GlobalHotkeyManager.defaultSpecs) {
        self.specs = specs
        for s in specs {
            actionById[s.id] = (s.action, s.label)
        }
    }

    func registerAll() -> [String] {
        var conflicts: [String] = []
        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )

        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        let installStatus = InstallEventHandler(
            GetApplicationEventTarget(),
            { _, event, userData -> OSStatus in
                guard let userData, let event else { return OSStatus(eventNotHandledErr) }
                let mgr = Unmanaged<GlobalHotkeyManager>.fromOpaque(userData).takeUnretainedValue()
                var hotKeyId = EventHotKeyID()
                let status = GetEventParameter(
                    event,
                    EventParamName(kEventParamDirectObject),
                    EventParamType(typeEventHotKeyID),
                    nil,
                    MemoryLayout<EventHotKeyID>.size,
                    nil,
                    &hotKeyId
                )
                if status == noErr, let hit = mgr.actionById[hotKeyId.id] {
                    mgr.onTrigger?(hit.0, hit.1)
                }
                return noErr
            },
            1,
            &eventType,
            selfPtr,
            &eventHandlerRef
        )
        guard installStatus == noErr else {
            return specs.map { "\($0.action) (\($0.label))" }
        }

        let signature: OSType = 0x4D555345 // 'MUSE'
        for spec in specs {
            var ref: EventHotKeyRef?
            let hkId = EventHotKeyID(signature: signature, id: spec.id)
            let err = RegisterEventHotKey(
                spec.keyCode,
                spec.modifiers,
                hkId,
                GetApplicationEventTarget(),
                0,
                &ref
            )
            if err == noErr, let ref {
                hotKeyRefs.append(ref)
            } else {
                conflicts.append("\(spec.action) (\(spec.label))")
            }
        }
        return conflicts
    }

    func unregisterAll() {
        for ref in hotKeyRefs {
            UnregisterEventHotKey(ref)
        }
        hotKeyRefs.removeAll()
        if let handler = eventHandlerRef {
            RemoveEventHandler(handler)
            eventHandlerRef = nil
        }
    }

    deinit {
        unregisterAll()
    }
}
