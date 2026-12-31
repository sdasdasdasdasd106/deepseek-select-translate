import AppKit
import ApplicationServices
import Carbon.HIToolbox
import DSCore

/// 把当前输入框里的文字换成译文：全选、复制 → 翻译 → 粘贴 → 再读一次确认。绝不发送消息。
@MainActor
final class InputReplacer {
    private static let wechat = "com.tencent.xinWeChat"
    private static let maxLength = 2000

    private let settings = Settings.shared
    private let hud = HUD()
    private let pb = NSPasteboard.general
    private var undo = UndoMemory()
    private var busy = false

    /// 三下空格在别的 App 里很常见，不该弹提示，直接忽略
    func triggerBySpaces(target: String) {
        if settings.wechatOnly, NSWorkspace.shared.frontmostApplication?.bundleIdentifier != Self.wechat { return }
        trigger(target: target)
    }

    func trigger(target: String) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                hud.show(try await run(target), for: 1.5)
            } catch {
                settings.addLog("停止：\(error.localizedDescription)")
                hud.show(error.localizedDescription, for: 4)
            }
        }
    }

    private func run(_ target: String) async throws -> String {
        guard let app = NSWorkspace.shared.frontmostApplication else { throw LLMError("没找到当前窗口") }
        settings.addLog("—— 按下快捷键，当前 App：\(app.bundleIdentifier ?? "未知")")
        if settings.wechatOnly, app.bundleIdentifier != Self.wechat {
            throw LLMError("当前窗口不是微信。想在别的 App 里用，请在设置里关掉「只在微信里生效」")
        }
        guard AXIsProcessTrusted() else {
            let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
            throw LLMError("请先在「系统设置 → 隐私与安全性 → 辅助功能」里打开输入翻译")
        }
        guard !IsSecureEventInputEnabled() else { throw LLMError("当前是密码输入状态，不处理") }
        settings.addLog("焦点控件：\(focusedRole(app))")

        try await waitForModifiersReleased()
        let saved = snapshot()
        let source: String
        do {
            source = try await readInput(app).trimmingCharacters(in: .whitespacesAndNewlines)
            restore(saved)
        } catch {
            restore(saved)
            throw error
        }
        settings.addLog("读到 \(source.count) 个字")

        // 框里还是刚翻好的译文：同一种语言就恢复原文，换了语言就从原文重新翻
        let previous = undo.original(for: source)
        if let previous, previous.target == target {
            try await replace(with: previous.text, expecting: source, in: app)
            undo.clear()
            settings.addLog("已恢复原文")
            return "已恢复原文"
        }

        let original = previous?.text ?? source
        guard source.count <= Self.maxLength else {
            throw LLMError("读到 \(source.count) 个字，超过 \(Self.maxLength) 字，没有翻译。请先点一下输入框再试")
        }
        guard !settings.cleanKey.isEmpty else { throw LLMError("还没有填写 DeepSeek API Key，请点菜单栏的「译」打开设置") }

        hud.show("翻译中…", for: nil)
        let started = Date()
        let out = try await LLM.translate(
            original,
            system: LLM.inputSystemPrompt(to: target, style: settings.style, extra: settings.extra),
            apiKey: settings.cleanKey, model: settings.model, baseURL: settings.baseURL)
        settings.addLog(String(format: "收到译文 %d 个字，用时 %.1f 秒", out.count, Date().timeIntervalSince(started)))

        try await replace(with: out, expecting: source, in: app)
        undo.remember(original: original, output: out, target: target)
        settings.addLog("替换成功")
        return "已翻译成\(LLM.langName(target)) · 再按一次恢复原文"
    }

    // MARK: 读写输入框

    private func readInput(_ app: NSRunningApplication) async throws -> String {
        try ensureFront(app)
        let before = pb.changeCount
        press(kVK_ANSI_A, .maskCommand)
        try await pause(80)
        try ensureFront(app)
        press(kVK_ANSI_C, .maskCommand)
        for _ in 0..<20 where pb.changeCount == before { try await pause(50) }
        guard pb.changeCount != before else {
            throw LLMError("没读到文字。请先点一下输入框，确认里面有字")
        }
        try await pause(50) // 等 App 把所有格式写完
        let types = pb.types ?? []
        settings.addLog("剪贴板格式：\(types.prefix(6).map(\.rawValue).joined(separator: ", "))")
        press(kVK_RightArrow, []) // 取消全选，免得接着打字时把内容覆盖掉
        if types.contains(where: { [.tiff, .png, .fileURL].contains($0) }) {
            throw LLMError("输入框里有图片或文件，没有替换")
        }
        guard let text = pb.string(forType: .string), !normalizedIsEmpty(text) else {
            throw LLMError("输入框里没有文字")
        }
        return text
    }

    private func replace(with new: String, expecting old: String, in app: NSRunningApplication) async throws {
        try await waitForModifiersReleased()
        let saved = snapshot()
        do {
            let current = try await readInput(app)
            guard sameText(current, old) else { throw LLMError("输入框内容变了，没有替换") }

            pb.clearContents()
            pb.setString(new, forType: .string)
            pb.setData(Data(), forType: .init("org.nspasteboard.TransientType")) // 让剪贴板工具不要记录
            press(kVK_ANSI_A, .maskCommand)
            try await pause(80)
            try ensureFront(app)
            press(kVK_ANSI_V, .maskCommand)
            try await pause(400)
        } catch {
            restore(saved)
            throw error
        }

        // 再读一次：有的 App 会忽略模拟的粘贴，不能直接当作成功
        let after = try? await readInput(app)
        if let after, sameText(after, new) {
            restore(saved)
            return
        }
        settings.addLog("粘贴后核对不一致：应为 \(new.count) 个字，读到 \(after.map { "\($0.count) 个字" } ?? "失败")")
        pb.clearContents()
        pb.setString(new, forType: .string)
        throw LLMError("没能确认替换成功。结果已复制，可以全选后按 ⌘V 粘贴")
    }

    private func normalizedIsEmpty(_ s: String) -> Bool {
        s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func ensureFront(_ app: NSRunningApplication) throws {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
            throw LLMError("窗口切走了，没有替换")
        }
    }

    // MARK: 按键

    private func press(_ key: Int, _ flags: CGEventFlags) {
        let src = CGEventSource(stateID: .privateState)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(key), keyDown: down)
            e?.flags = flags
            e?.post(tap: .cghidEventTap)
        }
    }

    /// 快捷键里的 ⌥ 还按着时，模拟的 ⌘A 会变成 ⌥⌘A
    private func waitForModifiersReleased() async throws {
        let held: CGEventFlags = [.maskCommand, .maskAlternate, .maskControl, .maskShift]
        for _ in 0..<60 {
            if CGEventSource.flagsState(.combinedSessionState).intersection(held).isEmpty { return }
            try await pause(50)
        }
        throw LLMError("请松开快捷键后再试")
    }

    private func pause(_ ms: UInt64) async throws { try await Task.sleep(nanoseconds: ms * 1_000_000) }

    // MARK: 剪贴板

    private func snapshot() -> [NSPasteboardItem] {
        (pb.pasteboardItems ?? []).map { item in
            let copy = NSPasteboardItem()
            for type in item.types {
                if let data = item.data(forType: type) { copy.setData(data, forType: type) }
            }
            return copy
        }
    }

    private func restore(_ items: [NSPasteboardItem]) {
        // NSPasteboardItem 只能写入一次，所以每次写入的都是副本
        let copies = items.map { item -> NSPasteboardItem in
            let copy = NSPasteboardItem()
            for type in item.types {
                if let data = item.data(forType: type) { copy.setData(data, forType: type) }
            }
            return copy
        }
        pb.clearContents()
        if !copies.isEmpty { pb.writeObjects(copies) }
    }

    // MARK: 诊断

    /// 微信有没有向系统公开输入框，决定以后能不能直接读写
    private func focusedRole(_ app: NSRunningApplication) -> String {
        let el = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(el, 0.3)
        var v: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(el, kAXFocusedUIElementAttribute as CFString, &v)
        guard err == .success, let v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return "未公开（\(err.rawValue)）" }
        var role: CFTypeRef?
        AXUIElementCopyAttributeValue(v as! AXUIElement, kAXRoleAttribute as CFString, &role)
        return role as? String ?? "未知"
    }
}
