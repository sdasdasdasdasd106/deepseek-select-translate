import AppKit
import ApplicationServices
import DSCore

struct ConflictResult: Identifiable {
    let lang: String
    let hotKey: HotKey
    let conflicts: [String]
    let notes: [String]
    var id: String { lang + hotKey.stored }
}

struct ConflictReport {
    var results: [ConflictResult]
    var spaceNotes: [String]
    var footnote: String
}

@MainActor
enum ConflictChecker {
    static func run(_ settings: Settings) async -> ConflictReport {
        let trusted = settings.trusted, current = settings.hotKeys
        // 每个动作：正在用的，加上几个备选
        let candidates = LLM.actions.flatMap { lang -> [(lang: String, key: HotKey)] in
            var keys = HotKey.suggestions(lang.id)
            if let k = current[lang.id], !keys.contains(k) { keys.insert(k, at: 0) }
            return keys.map { (lang.id, $0) }
        }
        let combos = Array(Set(candidates.map(\.key)))

        // 系统快捷键查列表就行，不用实测，免得触发系统功能
        let system = HotKeyProbe.systemShortcuts()
        func isSystem(_ k: HotKey) -> Bool { system.contains { $0.keyCode == k.keyCode && $0.modifiers == k.modifiers } }
        func combo(_ k: HotKey) -> HotKeyProbe.Combo { .init(keyCode: k.keyCode, modifiers: k.modifiers) }

        var live: [HotKeyProbe.Combo: HotKeyProbe.Result] = [:]
        if trusted {
            // 测之前先放开自己的快捷键，测完马上恢复
            let delegate = NSApp.delegate as? AppDelegate
            delegate?.suspendHotKeys()
            live = await HotKeyProbe.liveTest(combos.filter { !isSystem($0) }.map(combo))
            delegate?.registerHotKey()
        }

        var menus: [HotKey: [String]] = [:]
        var skipped: [String] = []
        if trusted {
            let apps = NSWorkspace.shared.runningApplications
                .filter { $0.activationPolicy == .regular && $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
                .map { (pid: $0.processIdentifier, name: $0.localizedName ?? $0.bundleIdentifier ?? "未知 App") }
            (menus, skipped) = await Task.detached { scanMenus(apps, combos) }.value
        }

        let results = candidates.map { lang, k -> ConflictResult in
            var conflicts: [String] = [], notes: [String] = []
            if isSystem(k) { conflicts.append("系统快捷键（系统设置 → 键盘 → 键盘快捷键）") }
            switch live[combo(k)] {
            case .taken: conflicts.append("被另一个 App 截走了（查不出是哪个 App）")
            case .untested: notes.append("这次没测成，请让设置窗口保持在最前面再试")
            case .free, nil: break
            }
            if !trusted { notes.append("还没有授权辅助功能，只查了系统快捷键") }
            conflicts += menus[k] ?? []
            if let other = LLM.actions.first(where: { $0.id != lang && current[$0.id] == k }) {
                conflicts.append("已经用来\(LLM.actionName(other.id))")
            }
            return ConflictResult(lang: lang, hotKey: k, conflicts: conflicts, notes: notes)
        }
        var spaceNotes: [String] = []
        if settings.tripleSpace, periodShortcutOn {
            spaceNotes.append("系统开着「连按两下空格键插入句号」，三下空格可能多打出一个句号。可以在「系统设置 → 键盘 → 输入法 → 编辑」里关掉")
        }

        var foot = "查了系统快捷键、正在运行的 App 占用的全局快捷键和菜单快捷键。没打开的 App，以及只监听键盘、不截走按键的软件（比如部分输入法）查不到。"
        if !skipped.isEmpty { foot += "\n这些 App 没查完：\(skipped.joined(separator: "、"))" }
        return ConflictReport(results: results, spaceNotes: spaceNotes, footnote: foot)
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
                for k in combos where k.keyName == char.uppercased() && k.modifiers == HotKeyProbe.carbonModifiers(menu: mods) {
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
