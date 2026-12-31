import AppKit
import Carbon.HIToolbox
import DSCore
import SwiftUI

struct SettingsView: View {
    var body: some View {
        TabView {
            GeneralTab().tabItem { Text("常用") }
            KeysTab().tabItem { Text("快捷键") }
            AppsTab().tabItem { Text("应用") }
            LogTab().tabItem { Text("运行记录") }
        }
        .padding(12)
        .frame(width: 540, height: 620)
    }
}

private struct GeneralTab: View {
    @ObservedObject var s = Settings.shared
    @State private var testing = false
    @State private var result = ""

    var body: some View {
        Form {
            Section("权限") {
                HStack {
                    Label(s.trusted ? "辅助功能已授权" : "还没有授权辅助功能",
                          systemImage: s.trusted ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                        .foregroundStyle(s.trusted ? .green : .orange)
                    Spacer()
                    if !s.trusted {
                        Button("去授权") {
                            NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
                        }
                    }
                }
            }
            Section("DeepSeek") {
                SecureField("API Key", text: $s.apiKey)
                TextField("模型", text: $s.model)
                TextField("接口地址", text: $s.baseURL)
                HStack {
                    Button(testing ? "翻译中…" : "测试翻译", action: test).disabled(testing)
                    Text(result).foregroundStyle(.secondary).textSelection(.enabled)
                }
            }
            Section("翻译") {
                Picker("语气", selection: $s.style) { ForEach(LLM.styles) { Text($0.name).tag($0.id) } }
                TextField("补充要求", text: $s.extra, prompt: Text("比如：称呼对方用 bro"))
            }
        }
        .formStyle(.grouped)
    }

    private func test() {
        guard !s.cleanKey.isEmpty else { result = "请先填写 API Key"; return }
        testing = true
        result = ""
        Task {
            do {
                result = try await LLM.translate(
                    "你好，很高兴认识你",
                    system: LLM.inputSystemPrompt(to: s.target, style: s.style, extra: s.extra),
                    apiKey: s.cleanKey, model: s.model, baseURL: s.baseURL)
            } catch { result = error.localizedDescription }
            testing = false
        }
    }
}

// MARK: 快捷键

private struct KeysTab: View {
    @ObservedObject var s = Settings.shared
    @State private var checking = false
    @State private var report: ConflictReport?

    var body: some View {
        Form {
            Section("三下空格") {
                Toggle("打完字连按三下空格翻译", isOn: $s.tripleSpace)
                Picker("翻译成", selection: $s.target) { ForEach(LLM.langs) { Text($0.name).tag($0.id) } }
            }
            Section("看消息") {
                Toggle("划词直接翻译", isOn: $s.autoReadOn)
                if s.autoReadOn {
                    Picker("在哪里生效", selection: $s.autoRead) { ForEach(AutoRead.allCases) { Text($0.name).tag($0) } }
                }
                Text("用鼠标选中外文就翻译成中文，选中中文不会弹。选中的文字会发给 DeepSeek。点别的地方弹窗就关闭。关掉后，仍然可以用下面「看消息」的快捷键。")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Section("快捷键") {
                ForEach(LLM.actions) { KeyRow(lang: $0) }
                Text("点按钮后直接按下想要的组合键，按 Esc 取消。「看消息」会翻译你选中或刚复制的消息，之后 15 分钟内在同一个 App 里回复，会参考它来翻译。").font(.caption).foregroundStyle(.secondary)
            }
            Section("快捷键冲突检测") {
                Button(checking ? "检测中…" : "开始检测", action: check).disabled(checking)
                Text("会模拟按一下正在用的快捷键和几个备选。如果被别的 App 占用，那个 App 的功能可能会弹出来，关掉就行。检测时请不要打字。")
                    .font(.caption).foregroundStyle(.secondary)
                if let report {
                    ForEach(report.spaceNotes, id: \.self) { Text("注意：" + $0).font(.caption).foregroundStyle(.orange) }
                    ForEach(report.results) { row($0) }
                    Text(report.footnote).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
    }

    private func check() {
        checking = true
        Task {
            report = await ConflictChecker.run(s)
            checking = false
        }
    }

    private func row(_ r: ConflictResult) -> some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text(r.hotKey.name).fontWeight(.medium)
                    Text(LLM.actionName(r.lang)).font(.caption).foregroundStyle(.secondary)
                }
                if r.conflicts.isEmpty && r.notes.isEmpty {
                    Text("没发现冲突").font(.caption).foregroundStyle(.green)
                }
                ForEach(r.conflicts, id: \.self) { Text("冲突：" + $0).font(.caption).foregroundStyle(.red) }
                ForEach(r.notes, id: \.self) { Text("注意：" + $0).font(.caption).foregroundStyle(.orange) }
            }
            Spacer()
            if s.hotKeys[r.lang] == r.hotKey {
                Text("使用中").foregroundStyle(.secondary)
            } else {
                Button("改用这个") { s.hotKeys[r.lang] = r.hotKey }
                    .disabled(s.hotKeys.contains { $0.key != r.lang && $0.value == r.hotKey })
            }
        }
    }
}

/// 一种语言一行：点按钮，按下组合键就录进去
private struct KeyRow: View {
    let lang: DSCore.Option
    @ObservedObject var s = Settings.shared
    @State private var recording = false
    @State private var monitor: Any?
    @State private var message = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(LLM.actionName(lang.id))
                Spacer()
                Button(recording ? "请按下组合键…" : (s.hotKeys[lang.id]?.name ?? "点这里设置")) {
                    recording ? stop() : start()
                }
                if s.hotKeys[lang.id] != nil, !recording {
                    Button("清除") {
                        s.hotKeys[lang.id] = nil
                        message = ""
                    }
                }
            }
            if !message.isEmpty { Text(message).font(.caption).foregroundStyle(.red) }
            if let k = s.hotKeys[lang.id], s.failedKeys.contains(k) {
                Text("系统不让用这个快捷键，请换一个").font(.caption).foregroundStyle(.red)
            }
        }
        .onDisappear { stop() }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResignKeyNotification)) { _ in stop() }
    }

    private func start() {
        message = ""
        recording = true
        // 录的时候先放开自己的快捷键，否则按旧的组合键会直接触发翻译
        (NSApp.delegate as? AppDelegate)?.suspendHotKeys()
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
            MainActor.assumeIsolated { record(e) }
            return nil
        }
    }

    private func stop() {
        guard recording else { return }
        recording = false
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        (NSApp.delegate as? AppDelegate)?.registerHotKey()
    }

    private func record(_ e: NSEvent) {
        if Int(e.keyCode) == kVK_Escape { stop(); return }
        let k = HotKey(Int(e.keyCode), HotKeyProbe.carbonModifiers(e.modifierFlags))
        if let problem = k.problem { message = problem; return }
        if let other = LLM.actions.first(where: { $0.id != lang.id && s.hotKeys[$0.id] == k }) {
            message = "\(k.name) 已经用来\(LLM.actionName(other.id))"
            return
        }
        if HotKeyProbe.systemShortcuts().contains(where: { $0.keyCode == k.keyCode && $0.modifiers == k.modifiers }) {
            message = "\(k.name) 是系统快捷键，换一个吧"
            return
        }
        message = ""
        s.hotKeys[lang.id] = k
        stop()
    }
}

// MARK: 应用

private struct AppsTab: View {
    @ObservedObject var s = Settings.shared

    private struct Item: Identifiable { let id: String; let name: String }

    /// 正在运行的 App，加上改过设置的 App
    private var items: [Item] {
        var out: [String: String] = [:]
        for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
            if let id = app.bundleIdentifier, id != AppRules.own { out[id] = app.localizedName ?? id }
        }
        for id in s.appModes.keys where out[id] == nil {
            out[id] = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id)
                .map { FileManager.default.displayName(atPath: $0.path) } ?? id
        }
        return out.map { Item(id: $0.key, name: $0.value) }.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        Form {
            Section("生效范围") {
                Toggle("只在微信里生效", isOn: $s.wechatOnly)
                Text("聊天软件默认翻译整个输入框。文档、邮件和浏览器默认只翻译选中的文字，三下空格不触发，免得把整篇换掉，也不会和浏览器插件冲突。终端和代码编辑器默认不使用。")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if !s.wechatOnly {
                Section("每个 App 怎么用（正在运行的和改过的）") {
                    ForEach(items) { item in
                        Picker(item.name, selection: Binding(
                            get: { s.mode(for: item.id) },
                            set: { s.setMode($0, for: item.id) }
                        )) { ForEach(AppMode.allCases) { Text($0.name).tag($0) } }
                    }
                }
            }
        }
        .formStyle(.grouped)
    }
}

// MARK: 运行记录

private struct LogTab: View {
    @ObservedObject var s = Settings.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("只记录步骤和字数，不记录聊天内容。").font(.caption).foregroundStyle(.secondary)
            ScrollView {
                Text(s.log.isEmpty ? "还没有记录" : s.log.joined(separator: "\n"))
                    .font(.system(size: 11, design: .monospaced))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
            }
            Button("检测能否自动读取微信聊天") {
                Task { s.addLog(await ChatReadability.check()) }
            }
            .disabled(!s.trusted)
            Text("先在微信里打开一个聊天。检测只统计控件和字数，不保存也不发送内容。").font(.caption).foregroundStyle(.secondary)
            Button("复制运行记录") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(s.log.joined(separator: "\n"), forType: .string)
            }
            .disabled(s.log.isEmpty)
        }
        .padding()
    }
}
