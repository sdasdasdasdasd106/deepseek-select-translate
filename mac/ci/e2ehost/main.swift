// 只用于云端测试：一个只有输入框的小 App，自己模拟打字和按键，检查「输入翻译」有没有把文字换对。
import AppKit
import Carbon.HIToolbox

let selectionMode = CommandLine.arguments.contains("selection")

@MainActor
final class Host {
    let window = NSWindow(contentRect: NSRect(x: 200, y: 300, width: 420, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
    let text = NSTextView(frame: NSRect(x: 0, y: 0, width: 420, height: 200))
    var failed = false

    func press(_ key: Int, _ flags: CGEventFlags = []) async {
        let src = CGEventSource(stateID: .privateState)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(key), keyDown: down)
            e?.flags = flags
            e?.post(tap: .cghidEventTap)
        }
        try? await Task.sleep(nanoseconds: 100_000_000)
    }

    func typeABC() async {
        text.string = ""
        for k in [kVK_ANSI_A, kVK_ANSI_B, kVK_ANSI_C] { await press(k) }
    }

    func spaces() async { for _ in 0..<3 { await press(kVK_Space) } }

    func expect(_ name: String, _ want: String) async {
        for _ in 0..<50 where text.string != want { try? await Task.sleep(nanoseconds: 100_000_000) }
        try? await Task.sleep(nanoseconds: 1_200_000_000) // 等核对和剪贴板恢复做完，也确认没有后续改动
        let clip = NSPasteboard.general.string(forType: .string) ?? "空"
        let ok = text.string == want && clip == "clip"
        print(ok ? "OK  " : "FAIL", name, "| 输入框：「\(text.string)」 剪贴板：「\(clip)」")
        if !ok { failed = true }
    }

    func run() async {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("clip", forType: .string)
        if selectionMode {
            text.string = "hello world"
            text.setSelectedRange(NSRange(location: 6, length: 5))
            await press(kVK_ANSI_E, .maskAlternate)
            await expect("只翻译选中的文字", "hello T(world)")
            await typeABC()
            await spaces()
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            await expect("这种 App 里三下空格不触发", "abc   ")
        } else {
            await typeABC()
            await spaces()
            await expect("三下空格翻译整个输入框", "T(abc)")
            await spaces()
            await expect("再按三下恢复原文", "abc")
            await press(kVK_ANSI_E, .maskAlternate)
            await expect("自定义快捷键翻译", "T(abc)")

            text.string = "hi there"
            text.setSelectedRange(NSRange(location: 0, length: 8))
            await press(kVK_ANSI_R, .maskAlternate)
            await expect("看消息不改动原文", "hi there")
            print("弹窗后输入框还在焦点：", window.isKeyWindow)
            await typeABC()
            await spaces()
            await expect("回复时带上看过的消息", "C(abc)")
        }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    // 普通菜单 App 都有编辑菜单，⌘A/⌘C/⌘V 靠它生效
    let main = NSMenu(), item = NSMenuItem(), edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    main.addItem(NSMenuItem())
    main.addItem(item)
    item.submenu = edit
    app.mainMenu = main
    let host = Host()
    host.text.isAutomaticTextReplacementEnabled = false
    host.text.isAutomaticSpellingCorrectionEnabled = false
    host.window.contentView = host.text
    host.window.makeKeyAndOrderFront(nil)
    host.window.makeFirstResponder(host.text)
    app.activate(ignoringOtherApps: true)
    Task { @MainActor in
        try? await Task.sleep(nanoseconds: 1_500_000_000)
        print("host:", Bundle.main.bundleIdentifier ?? "nil", "active:", app.isActive, "trusted:", AXIsProcessTrusted())
        await host.run()
        fflush(stdout)
        exit(host.failed ? 1 : 0)
    }
    app.run()
}
