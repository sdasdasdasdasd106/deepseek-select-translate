import AppKit
import ApplicationServices
import DSCore

/// 检查微信有没有把聊天内容公开给辅助功能接口，决定能不能自动读取上文。只统计数量，不记录内容。
enum ChatReadability {
    static func check() async -> String {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: AppRules.wechat).first else { return "微信没有打开" }
        let pid = app.processIdentifier
        return await Task.detached {
            let root = AXUIElementCreateApplication(pid)
            AXUIElementSetMessagingTimeout(root, 0.5)
            let end = Date().addingTimeInterval(8)
            var roles: [String: Int] = [:], withText = 0, chars = 0, total = 0
            var queue = (get(root, kAXWindowsAttribute) as? [AXUIElement]) ?? []
            let windows = queue.count
            while !queue.isEmpty, Date() < end, total < 5000 {
                let el = queue.removeFirst()
                total += 1
                roles[get(el, kAXRoleAttribute) as? String ?? "未知", default: 0] += 1
                let text = [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute].compactMap { get(el, $0) as? String }.first { !$0.isEmpty }
                if let text {
                    withText += 1
                    chars += text.count
                }
                queue += (get(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
            }
            let top = roles.sorted { $0.value > $1.value }.prefix(8).map { "\($0.key)×\($0.value)" }.joined(separator: " ")
            return "微信自动读取检测：窗口 \(windows)，控件 \(total)，有文字的 \(withText)，共 \(chars) 字；\(top)"
        }.value
    }

    private static func get(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
    }
}
