import AppKit
import Carbon.HIToolbox
import Foundation

/// 查组合键有没有被系统或别的 App 占用。
public enum HotKeyProbe {
    public struct Combo: Hashable {
        public let keyCode: Int, modifiers: Int
        public init(keyCode: Int, modifiers: Int) { (self.keyCode, self.modifiers) = (keyCode, modifiers) }
    }
    public enum Result { case free, taken, untested }

    /// 实测：对着自己的窗口模拟按一下。自己的窗口收不到，就说明按键被别的 App 截走了。
    /// macOS 没有接口能直接查别的 App 注册了什么。独占方式注册（kEventHotKeyExclusive）实测也发现不了。
    /// 调用前要先注销自己的快捷键，而且自己的窗口要在最前面。需要辅助功能授权。
    @MainActor
    public static func liveTest(_ combos: [Combo]) async -> [Combo: Result] {
        var seen: Combo?
        let monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp]) { e in
            if e.type == .keyDown { seen = Combo(keyCode: Int(e.keyCode), modifiers: carbonModifiers(e.modifierFlags)) }
            return nil // 测试期间的按键不要打进输入框
        }
        defer { if let monitor { NSEvent.removeMonitor(monitor) } }

        func received(_ c: Combo) async -> Bool {
            seen = nil
            post(c)
            for _ in 0..<15 {
                try? await Task.sleep(nanoseconds: 20_000_000)
                if seen == c { return true }
            }
            return false
        }
        // 没人会用的键，用来确认这时候窗口确实收得到模拟按键
        let control = Combo(keyCode: kVK_F19, modifiers: controlKey | optionKey | shiftKey)
        var out: [Combo: Result] = [:]
        for c in combos {
            if !NSApp.isActive {
                NSApp.activate(ignoringOtherApps: true)
                try? await Task.sleep(nanoseconds: 300_000_000)
            }
            guard await received(control) else { out[c] = .untested; continue }
            out[c] = await received(c) ? .free : .taken
        }
        return out
    }

    private static func post(_ c: Combo) {
        var flags: CGEventFlags = []
        if c.modifiers & cmdKey != 0 { flags.insert(.maskCommand) }
        if c.modifiers & optionKey != 0 { flags.insert(.maskAlternate) }
        if c.modifiers & controlKey != 0 { flags.insert(.maskControl) }
        if c.modifiers & shiftKey != 0 { flags.insert(.maskShift) }
        let src = CGEventSource(stateID: .privateState)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(c.keyCode), keyDown: down)
            e?.flags = flags
            e?.post(tap: .cghidEventTap)
        }
    }

    public static func carbonModifiers(_ f: NSEvent.ModifierFlags) -> Int {
        (f.contains(.command) ? cmdKey : 0) | (f.contains(.option) ? optionKey : 0)
            | (f.contains(.control) ? controlKey : 0) | (f.contains(.shift) ? shiftKey : 0)
    }

    /// 「系统设置 → 键盘 → 键盘快捷键」里已启用的快捷键
    public static func systemShortcuts() -> [(keyCode: Int, modifiers: Int)] {
        var out: Unmanaged<CFArray>?
        guard CopySymbolicHotKeys(&out) == noErr, let list = out?.takeRetainedValue() as? [[String: Any]] else { return [] }
        let mask = cmdKey | shiftKey | optionKey | controlKey
        return list.compactMap { item in
            guard (item[kHISymbolicHotKeyEnabled as String] as? Bool) == true,
                  let code = item[kHISymbolicHotKeyCode as String] as? Int,
                  let mods = item[kHISymbolicHotKeyModifiers as String] as? Int else { return nil }
            return (code, mods & mask)
        }
    }

    /// 菜单项快捷键的修饰键（辅助功能接口的格式：1=⇧ 2=⌥ 4=⌃ 8=没有⌘）换成 Carbon 格式
    public static func carbonModifiers(menu m: Int) -> Int {
        (m & 1 != 0 ? shiftKey : 0) | (m & 2 != 0 ? optionKey : 0) | (m & 4 != 0 ? controlKey : 0) | (m & 8 != 0 ? 0 : cmdKey)
    }
}
