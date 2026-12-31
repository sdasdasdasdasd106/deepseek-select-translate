import Carbon.HIToolbox
import Foundation

/// 查一个组合键有没有被系统或别的 App 占用。调用前要先注销自己的快捷键，否则会查到自己。
public enum HotKeyProbe {
    /// 有没有别的 App 注册了同样的全局快捷键。macOS 不告诉我们是哪个 App。
    public static func takenByOtherApp(keyCode: Int, modifiers: Int) -> Bool {
        var ref: EventHotKeyRef?
        let id = EventHotKeyID(signature: OSType(0x4453_5052), id: 99)
        let status = RegisterEventHotKey(UInt32(keyCode), UInt32(modifiers), id, GetApplicationEventTarget(),
                                         OptionBits(kEventHotKeyExclusive), &ref)
        if let ref { UnregisterEventHotKey(ref) }
        return status == OSStatus(eventHotKeyExistsErr)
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
