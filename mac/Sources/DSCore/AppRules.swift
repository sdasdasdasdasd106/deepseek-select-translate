import Foundation

/// 在某个 App 里怎么用
public enum AppMode: String, CaseIterable, Identifiable {
    case whole, selection, off
    public var id: String { rawValue }
    public var name: String {
        switch self {
        case .whole: return "翻译整个输入框"
        case .selection: return "只翻译选中的文字"
        case .off: return "不使用"
        }
    }
}

/// 翻译整个输入框要先「全选」。聊天软件没问题，但在文档、邮件里会选中整篇，
/// 在终端和代码编辑器里连按空格又很常见，所以这些 App 默认不整框翻译。
public enum AppRules {
    public static let wechat = "com.tencent.xinWeChat"
    public static let own = "com.dstranslate.mac"

    static let selection = [
        // 浏览器：三下空格留给网页插件
        "com.google.Chrome", "com.microsoft.edgemac", "com.apple.Safari", "org.mozilla.firefox", "company.thebrowser.",
        "com.brave.Browser", "com.operasoftware.", "com.vivaldi.",
        // 文档、笔记、邮件
        "com.microsoft.Word", "com.microsoft.Excel", "com.microsoft.Powerpoint", "com.microsoft.onenote.", "com.apple.iWork.",
        "com.kingsoft.wpsoffice.", "com.apple.TextEdit", "com.apple.Notes", "notion.id", "md.obsidian", "abnerworks.Typora",
        "net.shinyfrog.bear", "com.apple.mail", "com.microsoft.Outlook", "com.readdle.",
    ]
    static let off = [
        // 终端
        "com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.", "net.kovidgoyal.kitty", "com.mitchellh.ghostty", "org.alacritty",
        // 代码编辑器
        "com.microsoft.VSCode", "com.todesktop.", "com.apple.dt.Xcode", "com.jetbrains.", "com.sublimetext.", "com.google.android.studio",
        "dev.zed.", "com.exafunction.windsurf", "org.vim.",
        // 密码管理和访达
        "com.1password.", "com.agilebits.", "com.bitwarden.", "com.apple.Passwords", "com.apple.keychainaccess", "com.apple.finder",
    ]

    public static func defaultMode(_ bundleID: String) -> AppMode {
        func hit(_ list: [String]) -> Bool { list.contains { $0.hasSuffix(".") ? bundleID.hasPrefix($0) : bundleID == $0 } }
        return hit(off) ? .off : hit(selection) ? .selection : .whole
    }

    public static func mode(_ bundleID: String?, custom: [String: String], wechatOnly: Bool) -> AppMode {
        guard let bundleID, bundleID != own else { return .off }
        if wechatOnly, bundleID != wechat { return .off }
        return custom[bundleID].flatMap(AppMode.init) ?? defaultMode(bundleID)
    }
}

/// 光标所在的控件能不能整框翻译。很多聊天软件（包括微信）不公开控件类型，那种情况放行。
public enum FocusCheck {
    static let notText: Set<String> = [
        "AXList", "AXTable", "AXOutline", "AXBrowser", "AXRow", "AXCell", "AXButton", "AXMenu", "AXMenuItem", "AXMenuBar",
        "AXImage", "AXSlider", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXLink",
    ]
    public static func isText(role: String?) -> Bool { role.map { !notText.contains($0) } ?? true }
}
