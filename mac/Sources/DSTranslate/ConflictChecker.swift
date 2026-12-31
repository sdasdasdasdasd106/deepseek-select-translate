import AppKit
import ApplicationServices
import DSCore

struct ConflictResult: Identifiable {
    let hotKey: HotKey
    let conflicts: [String]
    let notes: [String]
    var id: String { hotKey.id }
}

struct ConflictReport {
    var results: [ConflictResult]
    var footnote: String
}

@MainActor
enum ConflictChecker {
    static func run(wechatOnly: Bool, trusted: Bool) async -> ConflictReport {
        let candidates = HotKey.main + HotKey.malay
        let combos = candidates.filter(\.isCombo)

        // 查之前先放开自己的快捷键，查完马上恢复
        let delegate = NSApp.delegate as? AppDelegate
        delegate?.suspendHotKeys()
        let taken = Set(combos.filter { HotKeyProbe.takenByOtherApp(keyCode: $0.keyCode, modifiers: $0.modifiers) })
        delegate?.registerHotKey()

        let system = HotKeyProbe.systemShortcuts()
        var menus: [HotKey: [String]] = [:]
        var skipped: [String] = []
        if trusted {
            let apps = NSWorkspace.shared.runningApplications
                .filter { $0.activationPolicy == .regular && $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
                .map { (pid: $0.processIdentifier, name: $0.localizedName ?? $0.bundleIdentifier ?? "未知 App") }
            (menus, skipped) = await Task.detached { scanMenus(apps, combos) }.value
        }

        let results = candidates.filter { !$0.isNone }.map { k -> ConflictResult in
            var conflicts: [String] = [], notes: [String] = []
            if k.isTripleSpace {
                if periodShortcutOn {
                    notes.append("系统开着「连按两下空格键插入句号」，可能多打出一个句号。可以在「系统设置 → 键盘 → 输入法 → 编辑」里关掉")
                }
                if !wechatOnly { notes.append("现在所有 App 都生效，会和浏览器里的翻译插件同时触发。建议打开「只在微信里生效」") }
            } else {
                if system.contains(where: { $0.keyCode == k.keyCode && $0.modifiers == k.modifiers }) {
                    conflicts.append("系统快捷键（系统设置 → 键盘 → 键盘快捷键）")
                }
                if taken.contains(k) { conflicts.append("另一个 App 的全局快捷键（系统不提供是哪个 App）") }
                conflicts += menus[k] ?? []
            }
            return ConflictResult(hotKey: k, conflicts: conflicts, notes: notes)
        }

        var foot = "能查到：系统快捷键、别的 App 注册的全局快捷键、正在运行的 App 的菜单快捷键。查不到：输入法和用其他方式监听键盘的软件。"
        if !trusted { foot += "\n还没有授权辅助功能，所以这次没查菜单快捷键。" }
        if !skipped.isEmpty { foot += "\n这些 App 没查完：\(skipped.joined(separator: "、"))" }
        return ConflictReport(results: results, footnote: foot)
    }

    private static var periodShortcutOn: Bool {
        UserDefaults.standard.object(forKey: "NSAutomaticPeriodSubstitutionEnabled") as? Bool ?? true
    }

    // MARK: 菜单快捷键

    private nonisolated static func scanMenus(_ apps: [(pid: pid_t, name: String)], _ combos: [HotKey]) -> ([HotKey: [String]], [String]) {
        var found: [HotKey: [String]] = [:], skipped: [String] = []
        let end = Date().addingTimeInterval(15)
        for app in apps {
            let deadline = min(end, Date().addingTimeInterval(3))
            let el = AXUIElementCreateApplication(app.pid)
            AXUIElementSetMessagingTimeout(el, 0.5)
            guard Date() < deadline, let bar = attribute(el, kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID() else {
                skipped.append(app.name)
                continue
            }
            let done = walk(bar as! AXUIElement, depth: 0, deadline: deadline) { char, mods, title in
                for k in combos where k.letter == char.uppercased() && k.modifiers == HotKeyProbe.carbonModifiers(menu: mods) {
                    found[k, default: []].append("\(app.name) 的菜单「\(title)」")
                }
            }
            if !done { skipped.append(app.name) }
        }
        return (found, skipped)
    }

    /// 返回 false 表示超时没查完
    private nonisolated static func walk(_ el: AXUIElement, depth: Int, deadline: Date, visit: (String, Int, String) -> Void) -> Bool {
        guard Date() < deadline else { return false }
        if let char = attribute(el, kAXMenuItemCmdCharAttribute) as? String, !char.isEmpty {
            visit(char, attribute(el, kAXMenuItemCmdModifiersAttribute) as? Int ?? 0,
                  attribute(el, kAXTitleAttribute) as? String ?? "未命名")
        }
        guard depth < 6, let children = attribute(el, kAXChildrenAttribute) as? [AXUIElement] else { return true }
        for child in children where !walk(child, depth: depth + 1, deadline: deadline, visit: visit) { return false }
        return true
    }

    private nonisolated static func attribute(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
    }
}
