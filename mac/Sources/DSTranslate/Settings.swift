import Carbon.HIToolbox
import Foundation

struct HotKey: Identifiable, Hashable {
    let id: String
    let keyCode: Int
    let modifiers: Int

    var isTripleSpace: Bool { keyCode == -1 }
    var isNone: Bool { keyCode == -2 }
    var isCombo: Bool { keyCode >= 0 }
    /// 菜单快捷键用字符比对
    var letter: String { keyCode == kVK_ANSI_T ? "T" : keyCode == kVK_ANSI_M ? "M" : keyCode == kVK_ANSI_E ? "E" : " " }

    /// 翻译成默认语言
    static let main: [HotKey] = [
        .init(id: "连按三下空格", keyCode: -1, modifiers: 0),
        .init(id: "⌥ T", keyCode: kVK_ANSI_T, modifiers: optionKey),
        .init(id: "⌃ ⌥ T", keyCode: kVK_ANSI_T, modifiers: controlKey | optionKey),
        .init(id: "⌥ ⇧ T", keyCode: kVK_ANSI_T, modifiers: optionKey | shiftKey),
        .init(id: "⌃ ⌥ E", keyCode: kVK_ANSI_E, modifiers: controlKey | optionKey),
        .init(id: "⌥ 空格", keyCode: kVK_Space, modifiers: optionKey),
    ]

    /// 直接翻译成马来语
    static let malay: [HotKey] = [
        .init(id: "⌥ M", keyCode: kVK_ANSI_M, modifiers: optionKey),
        .init(id: "⌃ ⌥ M", keyCode: kVK_ANSI_M, modifiers: controlKey | optionKey),
        .init(id: "⌥ ⇧ M", keyCode: kVK_ANSI_M, modifiers: optionKey | shiftKey),
        .init(id: "不使用", keyCode: -2, modifiers: 0),
    ]
}

/// 设置都存在本机。API Key 单独存成只有当前用户能读的文件。
/// 没用钥匙串：App 没有苹果开发者签名，每次更新后钥匙串都会要求输入密码。
@MainActor
final class Settings: ObservableObject {
    static let shared = Settings()
    private let d = UserDefaults.standard

    @Published var apiKey: String { didSet { saveKey() } }
    @Published var model: String { didSet { d.set(model, forKey: "model") } }
    @Published var baseURL: String { didSet { d.set(baseURL, forKey: "baseURL") } }
    @Published var target: String { didSet { d.set(target, forKey: "target") } }
    @Published var style: String { didSet { d.set(style, forKey: "style") } }
    @Published var extra: String { didSet { d.set(extra, forKey: "extra") } }
    @Published var wechatOnly: Bool { didSet { d.set(wechatOnly, forKey: "wechatOnly") } }
    @Published var hotKeyID: String { didSet { d.set(hotKeyID, forKey: "hotKey"); onHotKeyChange?() } }
    @Published var malayKeyID: String { didSet { d.set(malayKeyID, forKey: "malayKey"); onHotKeyChange?() } }
    @Published var hotKeyOK = true
    @Published var trusted = false { didSet { onHotKeyChange?() } }
    @Published private(set) var log: [String] = []

    var onHotKeyChange: (() -> Void)?
    var hotKey: HotKey { HotKey.main.first { $0.id == hotKeyID } ?? HotKey.main[0] }
    var malayKey: HotKey { HotKey.malay.first { $0.id == malayKeyID } ?? HotKey.malay[0] }

    private static var keyFile: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("DSTranslate/api-key")
    }

    private init() {
        apiKey = (try? String(contentsOf: Self.keyFile, encoding: .utf8)) ?? ""
        model = d.string(forKey: "model") ?? "deepseek-flash"
        baseURL = d.string(forKey: "baseURL") ?? "https://api.deepseek.com"
        target = d.string(forKey: "target") ?? "en"
        style = d.string(forKey: "style") ?? "natural"
        extra = d.string(forKey: "extra") ?? ""
        wechatOnly = d.object(forKey: "wechatOnly") as? Bool ?? true
        hotKeyID = d.string(forKey: "hotKey") ?? HotKey.main[0].id
        malayKeyID = d.string(forKey: "malayKey") ?? HotKey.malay[0].id
    }

    var cleanKey: String { apiKey.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func saveKey() {
        let fm = FileManager.default, file = Self.keyFile
        try? fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true,
                                attributes: [.posixPermissions: 0o700])
        if !fm.createFile(atPath: file.path, contents: Data(cleanKey.utf8), attributes: [.posixPermissions: 0o600]) {
            addLog("API Key 保存失败")
        }
    }

    /// 只记录步骤和字数，不记录聊天内容
    func addLog(_ line: String) {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        log = Array(([f.string(from: Date()) + "  " + line] + log).prefix(60))
    }
}
