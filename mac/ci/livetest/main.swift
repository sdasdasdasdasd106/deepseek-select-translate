// 只用于云端测试：holder 占着 ⌥⇧T，检测要能发现它，并且不能误报没人用的 ⌃⌥T、⌃⌥M。
import AppKit
import Carbon.HIToolbox

@MainActor
func check() async -> Int32 {
    let held = HotKeyProbe.Combo(keyCode: kVK_ANSI_T, modifiers: optionKey | shiftKey)
    let free = [HotKeyProbe.Combo(keyCode: kVK_ANSI_T, modifiers: controlKey | optionKey),
                HotKeyProbe.Combo(keyCode: kVK_ANSI_M, modifiers: controlKey | optionKey)]
    let r = await HotKeyProbe.liveTest([free[0], held, free[1]])
    print("trusted:", AXIsProcessTrusted(), "active:", NSApp.isActive)
    print("held:", r[held] as Any, "free:", free.map { r[$0] as Any })
    fflush(stdout)
    return r[held] == .taken && free.allSatisfy { r[$0] == .free } ? 0 : 1
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let w = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 300, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
    w.makeKeyAndOrderFront(nil)
    app.activate(ignoringOtherApps: true)
    Task { @MainActor in
        try? await Task.sleep(nanoseconds: 1_500_000_000)
        exit(await check())
    }
    app.run()
}
