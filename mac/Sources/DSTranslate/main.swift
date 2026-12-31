import AppKit
import Carbon.HIToolbox
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let settings = Settings.shared
    private lazy var replacer = InputReplacer()
    private var statusItem: NSStatusItem?
    private var window: NSWindow?
    private var hotKeyRefs: [EventHotKeyRef] = []
    private var timer: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = editMenu()
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "译"
        let menu = NSMenu()
        menu.addItem(withTitle: "设置…", action: #selector(openSettings), keyEquivalent: ",").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出输入翻译", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.menu = menu
        statusItem = item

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

    func hotKeyPressed(_ id: UInt32) { replacer.trigger(target: id == 2 ? "ms" : settings.target) }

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

    private func registerHotKey() {
        hotKeyRefs.forEach { UnregisterEventHotKey($0) }
        hotKeyRefs = []
        settings.hotKeyOK = true
        for (n, k) in [settings.hotKey, settings.hotKey.malay].enumerated() {
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: OSType(0x4453_5452), id: UInt32(n + 1))
            let status = RegisterEventHotKey(UInt32(k.keyCode), UInt32(k.modifiers), id, GetApplicationEventTarget(), 0, &ref)
            if let ref { hotKeyRefs.append(ref) }
            if status != noErr {
                settings.hotKeyOK = false
                settings.addLog("快捷键 \(k.id) 注册失败（\(status)）")
            }
        }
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
