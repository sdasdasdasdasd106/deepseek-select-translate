import AppKit
import DSCore
import SwiftUI

struct SettingsView: View {
    @ObservedObject var s = Settings.shared
    @State private var testing = false
    @State private var result = ""
    @State private var checking = false
    @State private var report: ConflictReport?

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
                Picker("默认翻译成", selection: $s.target) { ForEach(LLM.langs) { Text($0.name).tag($0.id) } }
                Picker("语气", selection: $s.style) { ForEach(LLM.styles) { Text($0.name).tag($0.id) } }
                TextField("补充要求", text: $s.extra, prompt: Text("比如：称呼对方用 bro"))
            }
            Section("触发方式") {
                Picker("翻译成默认语言", selection: $s.hotKeyID) { ForEach(HotKey.main) { Text($0.id).tag($0.id) } }
                Picker("直接翻译成马来语", selection: $s.malayKeyID) { ForEach(HotKey.malay) { Text($0.id).tag($0.id) } }
                if !s.hotKeyOK { Text("这个快捷键被别的软件占用了，请换一个").foregroundStyle(.red) }
                Toggle("只在微信里生效", isOn: $s.wechatOnly)
            }
            Section("快捷键冲突检测") {
                Button(checking ? "检测中…" : "开始检测", action: check).disabled(checking)
                Text("会模拟按一下每个备选快捷键。如果被别的 App 占用，那个 App 的功能可能会弹出来，关掉就行。检测时请不要打字。")
                    .font(.caption).foregroundStyle(.secondary)
                if let report {
                    ForEach(report.results) { row($0) }
                    Text(report.footnote).font(.caption).foregroundStyle(.secondary)
                }
            }
            Section("运行记录（不含聊天内容）") {
                ScrollView {
                    Text(s.log.isEmpty ? "还没有记录" : s.log.joined(separator: "\n"))
                        .font(.system(size: 11, design: .monospaced))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
                .frame(height: 110)
                Button("复制运行记录") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(s.log.joined(separator: "\n"), forType: .string)
                }
                .disabled(s.log.isEmpty)
            }
        }
        .formStyle(.grouped)
        .frame(width: 480, height: 680)
    }

    private func check() {
        checking = true
        Task {
            report = await ConflictChecker.run(wechatOnly: s.wechatOnly, trusted: s.trusted)
            checking = false
        }
    }

    private func row(_ r: ConflictResult) -> some View {
        let isMalay = HotKey.malay.contains(r.hotKey)
        let inUse = r.id == (isMalay ? s.malayKeyID : s.hotKeyID)
        return HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text(r.hotKey.id).fontWeight(.medium)
                    if isMalay { Text("马来语").font(.caption).foregroundStyle(.secondary) }
                }
                if r.conflicts.isEmpty && r.notes.isEmpty {
                    Text("没发现冲突").font(.caption).foregroundStyle(.green)
                }
                ForEach(r.conflicts, id: \.self) { Text("冲突：" + $0).font(.caption).foregroundStyle(.red) }
                ForEach(r.notes, id: \.self) { Text("注意：" + $0).font(.caption).foregroundStyle(.orange) }
            }
            Spacer()
            if inUse {
                Text("使用中").foregroundStyle(.secondary)
            } else {
                Button("改用这个") { if isMalay { s.malayKeyID = r.id } else { s.hotKeyID = r.id } }
            }
        }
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
