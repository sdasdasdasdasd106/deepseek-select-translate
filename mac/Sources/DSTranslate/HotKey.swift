import AppKit
import Carbon.HIToolbox

struct HotKey: Hashable, Sendable {
    let keyCode: Int
    let modifiers: Int // Carbon 格式

    init(_ keyCode: Int, _ modifiers: Int) { (self.keyCode, self.modifiers) = (keyCode, modifiers) }

    init?(stored: String) {
        let p = stored.split(separator: ":").compactMap { Int($0) }
        guard p.count == 2 else { return nil }
        self.init(p[0], p[1])
    }
    var stored: String { "\(keyCode):\(modifiers)" }

    var keyName: String { Self.names[keyCode] ?? "键\(keyCode)" }
    var name: String {
        (modifiers & controlKey != 0 ? "⌃ " : "") + (modifiers & optionKey != 0 ? "⌥ " : "")
            + (modifiers & shiftKey != 0 ? "⇧ " : "") + (modifiers & cmdKey != 0 ? "⌘ " : "") + keyName
    }

    /// 不能当快捷键的原因；可以用就返回 nil
    var problem: String? {
        let isF = keyName.count > 1 && keyName.hasPrefix("F")
        if modifiers & (cmdKey | optionKey | controlKey) == 0 && !isF { return "要带上 ⌘、⌥ 或 ⌃" }
        if modifiers == cmdKey, "ACVXZSQWNTFPHM".contains(keyName) || keyCode == kVK_Tab || keyCode == kVK_Space {
            return "\(name) 是常用的系统操作，换一个吧"
        }
        return nil
    }

    static let names: [Int: String] = {
        var m: [Int: String] = [
            kVK_Space: "空格", kVK_Return: "回车", kVK_Tab: "Tab", kVK_Delete: "删除", kVK_LeftArrow: "←", kVK_RightArrow: "→",
            kVK_UpArrow: "↑", kVK_DownArrow: "↓", kVK_ANSI_Minus: "-", kVK_ANSI_Equal: "=", kVK_ANSI_LeftBracket: "[",
            kVK_ANSI_RightBracket: "]", kVK_ANSI_Semicolon: ";", kVK_ANSI_Quote: "'", kVK_ANSI_Comma: ",", kVK_ANSI_Period: ".",
            kVK_ANSI_Slash: "/", kVK_ANSI_Backslash: "\\", kVK_ANSI_Grave: "`",
        ]
        let letters = [kVK_ANSI_A, kVK_ANSI_B, kVK_ANSI_C, kVK_ANSI_D, kVK_ANSI_E, kVK_ANSI_F, kVK_ANSI_G, kVK_ANSI_H, kVK_ANSI_I,
                       kVK_ANSI_J, kVK_ANSI_K, kVK_ANSI_L, kVK_ANSI_M, kVK_ANSI_N, kVK_ANSI_O, kVK_ANSI_P, kVK_ANSI_Q, kVK_ANSI_R,
                       kVK_ANSI_S, kVK_ANSI_T, kVK_ANSI_U, kVK_ANSI_V, kVK_ANSI_W, kVK_ANSI_X, kVK_ANSI_Y, kVK_ANSI_Z]
        for (k, c) in zip(letters, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") { m[k] = String(c) }
        let digits = [kVK_ANSI_0, kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4, kVK_ANSI_5, kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9]
        for (i, k) in digits.enumerated() { m[k] = String(i) }
        let fs = [kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10, kVK_F11, kVK_F12]
        for (i, k) in fs.enumerated() { m[k] = "F\(i + 1)" }
        return m
    }()

    /// 每个动作的备选，冲突检测时一起测
    static func suggestions(_ lang: String) -> [HotKey] {
        let key = ["en": kVK_ANSI_E, "ms": kVK_ANSI_M, "zh-CN": kVK_ANSI_C, "read": kVK_ANSI_R][lang] ?? kVK_ANSI_T
        return [HotKey(key, optionKey), HotKey(key, controlKey | optionKey), HotKey(key, optionKey | shiftKey)]
    }
}
