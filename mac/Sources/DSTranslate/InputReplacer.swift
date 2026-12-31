import AppKit
import ApplicationServices
import Carbon.HIToolbox
import DSCore

/// 把当前输入框里的文字换成译文：全选、复制 → 翻译 → 粘贴 → 再读一次确认。绝不发送消息。
@MainActor
final class InputReplacer {
    private static let maxLength = 2000

    private let settings = Settings.shared
    private let hud = HUD()
    private let pb = NSPasteboard.general
    private var undo = UndoMemory()
    private var busy = false
    private var context = ChatContext()
    private let panel = ReadPanel()

    /// 三下空格在别的 App 里很常见，不该弹提示，直接忽略
    func triggerBySpaces(target: String) {
        guard let app = NSWorkspace.shared.frontmostApplication, settings.mode(for: app.bundleIdentifier) == .whole else { return }
        let focus = focused(app)
        guard FocusCheck.isText(role: focus.role), !focus.secure else { return }
        perform { try await self.run(target, bySpaces: true) }
    }

    func trigger(target: String) { perform { try await self.run(target) } }

    /// 看消息：翻译选中的（或刚复制的）文字，弹窗显示，并记作回复时的上下文
    func read() { perform { try await self.runRead() } }

    /// 划词：选中就翻译。没选到外文、或者选的是自己输入框里的字，就什么都不做
    func readSelection(in app: NSRunningApplication) {
        guard !busy, settings.autoRead != .off, !settings.cleanKey.isEmpty, !IsSecureEventInputEnabled() else { return }
        switch settings.mode(for: app.bundleIdentifier) {
        case .whole: break
        case .selection: guard settings.autoRead == .all else { return }
        case .off: return
        }
        let focus = focused(app)
        guard !focus.secure, !focus.editable else { return }
        perform {
            let saved = self.snapshot(), before = self.pb.changeCount
            self.press(kVK_ANSI_C, .maskCommand)
            for _ in 0..<8 where self.pb.changeCount == before { try await self.pause(50) }
            guard self.pb.changeCount != before else { return nil }
            try await self.pause(50)
            let isFile = (self.pb.types ?? []).contains(.fileURL)
            let text = (self.pb.string(forType: .string) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            self.restore(saved)
            guard !isFile, text.count <= Self.maxLength, worthReading(text), !self.undo.isOutput(text) else { return nil }
            self.settings.addLog("划词：\(text.count) 个字，\(app.bundleIdentifier ?? "未知")")
            try await self.showReading(text, in: app, fromClipboard: false)
            return nil
        }
    }

    func closePanel() { panel.close() }

    private func perform(_ work: @escaping @MainActor () async throws -> String?) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                if let done = try await work() { hud.show(done, for: 1.5) } else { hud.hideNow() }
            } catch {
                settings.addLog("停止：\(error.localizedDescription)")
                hud.show(error.localizedDescription, for: 4)
            }
        }
    }

    private func prepare() async throws -> (NSRunningApplication, AppMode, Focus) {
        guard let app = NSWorkspace.shared.frontmostApplication else { throw LLMError("没找到当前窗口") }
        settings.addLog("—— 按下快捷键，当前 App：\(app.bundleIdentifier ?? "未知")")
        let mode = settings.mode(for: app.bundleIdentifier)
        guard mode != .off else {
            throw LLMError(settings.wechatOnly ? "现在设成了只在微信里生效" : "在这个 App 里没有启用。点菜单栏的「译」可以打开")
        }
        guard AXIsProcessTrusted() else {
            let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
            throw LLMError("请先在「系统设置 → 隐私与安全性 → 辅助功能」里打开输入翻译")
        }
        guard !IsSecureEventInputEnabled() else { throw LLMError("当前是密码输入状态，不处理") }
        let focus = focused(app)
        settings.addLog("焦点控件：\(focus.role ?? "未公开")，方式：\(mode.name)")
        guard !focus.secure else { throw LLMError("这是密码框，不处理") }

        try await waitForModifiersReleased()
        return (app, mode, focus)
    }

    private func runRead() async throws -> String? {
        let (app, _, _) = try await prepare()
        let saved = snapshot()
        let before = pb.changeCount
        press(kVK_ANSI_C, .maskCommand)
        for _ in 0..<12 where pb.changeCount == before { try await pause(50) }
        let copied = pb.changeCount != before
        if copied { try await pause(50) }
        let concealed = (pb.types ?? []).contains(.init("org.nspasteboard.ConcealedType")) // 密码管理软件复制的内容
        let text = (pb.string(forType: .string) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if copied { restore(saved) }
        guard !text.isEmpty, !concealed else { throw LLMError("请先选中或复制对方的消息，再按快捷键") }
        guard text.count <= Self.maxLength else { throw LLMError("有 \(text.count) 个字，太长了，请分段看") }
        settings.addLog("看消息：\(copied ? "选中" : "剪贴板") \(text.count) 个字")

        try await showReading(text, in: app, fromClipboard: !copied)
        return nil
    }

    private func showReading(_ text: String, in app: NSRunningApplication, fromClipboard: Bool) async throws {
        let appID = app.bundleIdentifier ?? ""
        let to = LLM.looksChinese(text) ? settings.target : "zh-CN"
        let out = try await request(text, system: LLM.readSystemPrompt(to: to, context: context.lines(app: appID)))
        context.addTheirs(text, app: appID)
        panel.show(translation: out, source: text, fromClipboard: fromClipboard, contextCount: context.lines(app: appID).count) { [weak self] in
            self?.context.keepLatestOnly()
        }
    }

    var contextCount: Int {
        context.lines(app: NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "").count
    }
    func clearContext() { context.clear() }

    private func run(_ target: String, bySpaces: Bool = false) async throws -> String {
        let (app, mode, focus) = try await prepare()
        let appID = app.bundleIdentifier ?? ""
        let refs = context.lines(app: appID).count
        let note = refs > 0 ? "，参考了 \(refs) 条聊天" : ""
        if mode == .selection || (focus.selected && focus.role != "AXWebArea") {
            return try await translateSelection(target, in: app, note: note)
        }
        guard FocusCheck.isText(role: focus.role) else { throw LLMError("光标不在输入框里，请先点一下输入框") }
        if let n = focus.length, n > Self.maxLength {
            throw LLMError("输入框里有 \(n) 个字，太长了。请选中要翻译的部分再按快捷键")
        }
        let saved = snapshot()
        let source: String, typed: String
        do {
            let raw = try await readInput(app)
            typed = raw
            source = bySpaces ? stripTriggerSpaces(raw) : raw.trimmingCharacters(in: .whitespacesAndNewlines)
            restore(saved)
        } catch {
            restore(saved)
            throw error
        }
        settings.addLog("读到 \(source.count) 个字")

        // 框里还是刚翻好的译文：同一种语言就恢复原文，换了语言就从原文重新翻
        let previous = undo.original(for: source)
        if let previous, previous.target == target {
            try await replace(with: previous.text, expecting: typed, in: app)
            undo.clear()
            settings.addLog("已恢复原文")
            return "已恢复原文"
        }

        let original = previous?.text ?? source
        guard source.count <= Self.maxLength else {
            throw LLMError("读到 \(source.count) 个字，超过 \(Self.maxLength) 字，没有翻译。请先点一下输入框再试")
        }
        let out = try await translate(original, to: target, appID)
        try await replace(with: out, expecting: typed, in: app)
        undo.remember(original: original, output: out, target: target)
        if previous == nil { context.addMine(original, app: appID) }
        settings.addLog("替换成功\(note)")
        return "已翻译成\(LLM.langName(target))\(note) · 再按一次恢复原文"
    }

    private func translate(_ text: String, to target: String, _ appID: String) async throws -> String {
        try await request(text, system: LLM.inputSystemPrompt(
            to: target, style: settings.style, extra: settings.extra, context: context.lines(app: appID)))
    }

    private func request(_ text: String, system: String) async throws -> String {
        guard !settings.cleanKey.isEmpty else { throw LLMError("还没有填写 DeepSeek API Key，请点菜单栏的「译」打开设置") }
        hud.show("翻译中…", for: nil)
        let started = Date()
        let out = try await LLM.translate(
            text,
            system: system,
            apiKey: settings.cleanKey, model: settings.model, baseURL: settings.baseURL)
        settings.addLog(String(format: "收到译文 %d 个字，用时 %.1f 秒", out.count, Date().timeIntervalSince(started)))
        return out
    }

    // MARK: 只翻译选中的文字

    private func translateSelection(_ target: String, in app: NSRunningApplication, note: String) async throws -> String {
        let saved = snapshot()
        let source: String
        do {
            source = try await copySelection(app)
            restore(saved)
        } catch {
            restore(saved)
            throw error
        }
        settings.addLog("选中了 \(source.count) 个字")
        guard source.count <= Self.maxLength else { throw LLMError("选中了 \(source.count) 个字，超过 \(Self.maxLength) 字，请分段翻译") }
        let out = try await translate(source, to: target, app.bundleIdentifier ?? "")

        try await waitForModifiersReleased()
        let saved2 = snapshot()
        do {
            guard try await copySelection(app) == source else { throw LLMError("选中的内容变了，没有替换") }
            // 选中文字两头的空白和换行原样留着，免得和前后的文字粘在一起
            let head = source.prefix { $0.isWhitespace }, tail = String(source.reversed().prefix { $0.isWhitespace }.reversed())
            pb.clearContents()
            pb.setString(String(head) + out + tail, forType: .string)
            pb.setData(Data(), forType: .init("org.nspasteboard.TransientType"))
            press(kVK_ANSI_V, .maskCommand)
            try await pause(500)
            restore(saved2)
        } catch {
            restore(saved2)
            throw error
        }
        settings.addLog("已粘贴到选中的位置")
        return "已翻译选中的文字\(note) · 按 ⌘Z 恢复"
    }

    private func copySelection(_ app: NSRunningApplication) async throws -> String {
        try ensureFront(app)
        let before = pb.changeCount
        press(kVK_ANSI_C, .maskCommand)
        for _ in 0..<16 where pb.changeCount == before { try await pause(50) }
        guard pb.changeCount != before else { throw LLMError("请先选中要翻译的文字，再按快捷键") }
        try await pause(50)
        guard !(pb.types ?? []).contains(.fileURL), let text = pb.string(forType: .string), !normalizedIsEmpty(text) else {
            throw LLMError("选中的内容里没有文字")
        }
        guard !text.contains("\u{FFFC}") else { throw LLMError("选中的内容里有图片，没有替换") }
        return text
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
        guard !text.contains("\u{FFFC}") else { throw LLMError("输入框里有图片或文件，没有替换") }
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
            // 松开时不带修饰键，否则系统会以为 ⌘ 一直按着
            e?.flags = down ? flags : []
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

    // MARK: 光标所在的控件

    private struct Focus {
        var role: String?
        var secure = false
        var selected = false
        var editable = false
        var length: Int?
    }

    /// 微信等 App 不公开控件信息，这时各项都是空的
    private func focused(_ app: NSRunningApplication) -> Focus {
        let el = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(el, 0.3)
        func get(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
            var v: CFTypeRef?
            return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
        }
        guard let v = get(el, kAXFocusedUIElementAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() else { return Focus() }
        let f = v as! AXUIElement
        AXUIElementSetMessagingTimeout(f, 0.3)
        var canSet = DarwinBoolean(false)
        AXUIElementIsAttributeSettable(f, kAXValueAttribute as CFString, &canSet)
        return Focus(role: get(f, kAXRoleAttribute) as? String,
                     secure: get(f, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole,
                     selected: !((get(f, kAXSelectedTextAttribute) as? String) ?? "").isEmpty,
                     editable: canSet.boolValue,
                     length: get(f, kAXNumberOfCharactersAttribute) as? Int)
    }
}
