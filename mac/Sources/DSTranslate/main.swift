import AppKit
import Carbon.HIToolbox
import DSCore
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let settings = Settings.shared
    private lazy var replacer = InputReplacer()
    private var statusItem: NSStatusItem?
    private var window: NSWindow?
    private var hotKeyRefs: [EventHotKeyRef] = []
    private var timer: Timer?
    private var monitor: Any?
    private var spaces = TripleSpace()
    private var pendingSpaces: Task<Void, Never>?
    private var typedIn: pid_t?
    private let selection = SelectionWatcher()
    private let appItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let autoReadItem = NSMenuItem(title: "划词直接翻译", action: nil, keyEquivalent: "")
    private let contextItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = editMenu()
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "译"
        let menu = NSMenu()
        menu.delegate = self
        menu.autoenablesItems = false
        for lang in LLM.langs {
            let li = menu.addItem(withTitle: "三下空格翻译成 " + lang.name, action: #selector(pickLang(_:)), keyEquivalent: "")
            li.target = self
            li.representedObject = lang.id
        }
        menu.addItem(.separator())
        autoReadItem.target = self
        autoReadItem.action = #selector(toggleAutoRead)
        menu.addItem(autoReadItem)
        menu.addItem(appItem)
        contextItem.target = self
        contextItem.action = #selector(clearContext)
        menu.addItem(contextItem)
        menu.addItem(.separator())
        menu.addItem(withTitle: "设置…", action: #selector(openSettings), keyEquivalent: ",").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出输入翻译", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.menu = menu
        statusItem = item

        selection.onSelect = { [weak self] app in self?.replacer.readSelection(in: app) }
        selection.onMouseDown = { [weak self] in self?.replacer.closePanel() }
        installHotKeyHandler()
        registerHotKey()
        settings.onHotKeyChange = { [weak self] in self?.registerHotKey() }

        settings.trusted = AXIsProcessTrusted()
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
            Task { @MainActor in
                let now = AXIsProcessTrusted()
                if Settings.shared.trusted != now { Settings.shared.trusted = now }
            }
        }
        if settings.cleanKey.isEmpty || !settings.trusted { openSettings() }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openSettings()
        return true
    }

    @objc func openSettings() {
        if window == nil {
            let w = NSWindow(contentViewController: NSHostingController(rootView: SettingsView()))
            w.title = "输入翻译"
            w.styleMask = [.titled, .closable, .miniaturizable]
            w.isReleasedWhenClosed = false
            w.center()
            window = w
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }

    @objc private func pickLang(_ sender: NSMenuItem) {
        if let id = sender.representedObject as? String { settings.target = id }
    }

    @objc private func toggleAutoRead() { settings.autoReadOn.toggle() }

    @objc private func clearContext() { replacer.clearContext() }

    @objc private func pickMode(_ sender: NSMenuItem) {
        guard let v = sender.representedObject as? [String], v.count == 2, let mode = AppMode(rawValue: v[1]) else { return }
        settings.setMode(mode, for: v[0])
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        for item in menu.items {
            if let id = item.representedObject as? String { item.state = id == settings.target ? .on : .off }
        }
        autoReadItem.state = settings.autoReadOn ? .on : .off
        let refs = replacer.contextCount
        contextItem.isHidden = refs == 0
        contextItem.title = "清空聊天上下文（\(refs) 条）"
        // 直接在菜单里设置当前 App 怎么用
        let app = NSWorkspace.shared.frontmostApplication
        guard let id = app?.bundleIdentifier, id != AppRules.own else {
            appItem.isHidden = true
            return
        }
        appItem.isHidden = false
        appItem.title = "在「\(app?.localizedName ?? id)」里"
        appItem.isEnabled = !settings.wechatOnly
        let sub = NSMenu()
        for mode in AppMode.allCases {
            let m = sub.addItem(withTitle: mode.name, action: #selector(pickMode(_:)), keyEquivalent: "")
            m.target = self
            m.representedObject = [id, mode.rawValue]
            m.state = settings.mode(for: id) == mode ? .on : .off
        }
        appItem.submenu = settings.wechatOnly ? nil : sub
        if settings.wechatOnly { appItem.title = "只在微信里生效（可在设置里改）" }
    }

    /// 只数连按的空格，不记录按了哪些键。需要辅助功能授权，所以授权后要重新注册。
    private func updateSpaceMonitor() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        pendingSpaces?.cancel()
        spaces.reset()
        guard settings.tripleSpace, settings.trusted else { return }
        monitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] e in
            let plain = e.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty
            let isSpace = Int(e.keyCode) == kVK_Space && plain && !e.isARepeat
            let time = e.timestamp
            MainActor.assumeIsolated { self?.keyDown(isSpace: isSpace, at: time) }
        }
        if monitor == nil { settings.addLog("无法监听空格键") }
    }

    private func keyDown(isSpace: Bool, at time: Double) {
        pendingSpaces?.cancel()
        let app = NSWorkspace.shared.frontmostApplication
        if !isSpace { typedIn = app?.processIdentifier }
        guard spaces.press(isSpace: isSpace, at: time) else { return }
        // 在别的 App 里要先打过字才算，免得看视频、玩游戏时连按空格误触发
        guard app?.bundleIdentifier == AppRules.wechat || typedIn == app?.processIdentifier else { return }
        pendingSpaces = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(TripleSpace.maxGap * 1_000_000_000))
            guard !Task.isCancelled, let self else { return }
            self.spaces.reset()
            self.replacer.triggerBySpaces(target: self.settings.target)
        }
    }

    func hotKeyPressed(_ id: UInt32) {
        let n = Int(id) - 1
        guard LLM.actions.indices.contains(n) else { return }
        let action = LLM.actions[n].id
        if action == LLM.readAction.id { replacer.read() } else { replacer.trigger(target: action) }
    }

    private func installHotKeyHandler() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var id = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                              nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
            let pressed = id.id
            Task { @MainActor in (NSApp.delegate as? AppDelegate)?.hotKeyPressed(pressed) }
            return noErr
        }, 1, &spec, nil, nil)
    }

    func suspendHotKeys() {
        hotKeyRefs.forEach { UnregisterEventHotKey($0) }
        hotKeyRefs = []
    }

    func registerHotKey() {
        suspendHotKeys()
        updateSpaceMonitor()
        selection.update(enabled: settings.trusted && settings.autoReadOn)
        var failed: Set<HotKey> = []
        for (n, lang) in LLM.actions.enumerated() {
            guard let k = settings.hotKeys[lang.id] else { continue }
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: OSType(0x4453_5452), id: UInt32(n + 1))
            let status = RegisterEventHotKey(UInt32(k.keyCode), UInt32(k.modifiers), id, GetApplicationEventTarget(), 0, &ref)
            if let ref { hotKeyRefs.append(ref) }
            if status != noErr {
                failed.insert(k)
                settings.addLog("快捷键 \(k.name) 注册失败（\(status)）")
            }
        }
        settings.failedKeys = failed
    }

    /// 菜单栏 App 没有默认菜单，不加这个，设置窗口里按 ⌘V 粘贴不了 API Key
    private func editMenu() -> NSMenu {
        let main = NSMenu(), appItem = NSMenuItem(), editItem = NSMenuItem()
        main.addItem(appItem)
        main.addItem(editItem)
        let app = NSMenu()
        app.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        appItem.submenu = app
        let edit = NSMenu(title: "编辑")
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        return main
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    withExtendedLifetime(delegate) { app.run() }
}
