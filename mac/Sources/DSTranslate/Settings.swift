import Carbon.HIToolbox
import DSCore
import Foundation

/// 划词后自动翻译的范围
enum AutoRead: String, CaseIterable, Identifiable {
    case chat, all
    var id: String { rawValue }
    var name: String {
        switch self {
        case .chat: return "微信等聊天软件"
        case .all: return "所有启用的 App"
        }
    }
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
    @Published var wechatOnly: Bool { didSet { d.set(wechatOnly, forKey: "onlyWeChat") } }
    /// 用户改过的 App：包名 → AppMode
    @Published var appModes: [String: String] { didSet { d.set(appModes, forKey: "appModes") } }
    @Published var tripleSpace: Bool { didSet { d.set(tripleSpace, forKey: "tripleSpace"); onHotKeyChange?() } }
    @Published var autoReadOn: Bool { didSet { d.set(autoReadOn, forKey: "autoReadOn"); onHotKeyChange?() } }
    @Published var autoRead: AutoRead { didSet { d.set(autoRead.rawValue, forKey: "autoRead") } }
    /// 动作 → 快捷键
    @Published var hotKeys: [String: HotKey] {
        didSet { d.set(hotKeys.mapValues(\.stored), forKey: "hotKeys"); onHotKeyChange?() }
    }
    /// 注册失败的快捷键
    @Published var failedKeys: Set<HotKey> = []
    @Published var trusted = false { didSet { onHotKeyChange?() } }
    @Published private(set) var log: [String] = []

    var onHotKeyChange: (() -> Void)?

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
        wechatOnly = d.bool(forKey: "onlyWeChat")
        autoReadOn = d.object(forKey: "autoReadOn") as? Bool ?? true
        autoRead = d.string(forKey: "autoRead").flatMap(AutoRead.init) ?? .chat
        appModes = d.dictionary(forKey: "appModes") as? [String: String] ?? [:]
        let oldMain = d.string(forKey: "hotKey") // 旧版只有一个主快捷键
        tripleSpace = d.object(forKey: "tripleSpace") as? Bool ?? (oldMain == nil || oldMain == "连按三下空格")
        if let saved = d.dictionary(forKey: "hotKeys") as? [String: String] {
            hotKeys = saved.compactMapValues(HotKey.init(stored:))
        } else {
            let old: [String: HotKey] = [
                "⌥ T": .init(kVK_ANSI_T, optionKey), "⌃ ⌥ T": .init(kVK_ANSI_T, controlKey | optionKey),
                "⌥ ⇧ T": .init(kVK_ANSI_T, optionKey | shiftKey), "⌃ ⌥ E": .init(kVK_ANSI_E, controlKey | optionKey),
                "⌥ 空格": .init(kVK_Space, optionKey), "⌥ M": .init(kVK_ANSI_M, optionKey),
                "⌃ ⌥ M": .init(kVK_ANSI_M, controlKey | optionKey), "⌥ ⇧ M": .init(kVK_ANSI_M, optionKey | shiftKey),
            ]
            var keys: [String: HotKey] = [:]
            keys["ms"] = old[d.string(forKey: "malayKey") ?? "⌥ M"]
            if let k = oldMain.flatMap({ old[$0] }) { keys[d.string(forKey: "target") ?? "en"] = k }
            hotKeys = keys
        }
        // 「看消息」是后来加的，第一次运行时给它一个默认快捷键
        if !d.bool(forKey: "readKeyAdded") {
            d.set(true, forKey: "readKeyAdded")
            let k = HotKey(kVK_ANSI_R, optionKey)
            if hotKeys["read"] == nil, !hotKeys.values.contains(k) {
                hotKeys["read"] = k
                d.set(hotKeys.mapValues(\.stored), forKey: "hotKeys") // init 里不会触发 didSet
            }
        }
    }

    func mode(for bundleID: String?) -> AppMode {
        AppRules.mode(bundleID, custom: appModes, wechatOnly: wechatOnly)
    }

    func setMode(_ mode: AppMode, for bundleID: String) {
        appModes[bundleID] = mode == AppRules.defaultMode(bundleID) ? nil : mode.rawValue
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
