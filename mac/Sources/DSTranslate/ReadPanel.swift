import AppKit
import DSCore
import SwiftUI

/// 看消息的弹窗。不抢焦点，点它也不会离开聊天窗口。
@MainActor
final class ReadPanel {
    private var panel: NSPanel?

    func show(translation: String, source: String, fromClipboard: Bool, contextCount: Int,
              onKeepLatest: @escaping () -> Void) {
        close()
        let view = ReadView(translation: translation, source: source, fromClipboard: fromClipboard, contextCount: contextCount,
                            onKeepLatest: onKeepLatest, onClose: { [weak self] in self?.close() })
        let host = NSHostingController(rootView: view)
        let p = NSPanel(contentRect: .zero, styleMask: [.titled, .closable, .nonactivatingPanel, .utilityWindow], backing: .buffered, defer: false)
        p.title = "看消息"
        p.contentViewController = host
        p.isFloatingPanel = true
        p.becomesKeyOnlyIfNeeded = true
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.setContentSize(host.view.fittingSize)
        let mouse = NSEvent.mouseLocation, size = p.frame.size
        let screen = (NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main)?.visibleFrame ?? .zero
        p.setFrameOrigin(NSPoint(x: max(screen.minX, min(mouse.x + 16, screen.maxX - size.width)),
                                 y: max(screen.minY, min(mouse.y - size.height - 12, screen.maxY - size.height))))
        p.orderFrontRegardless()
        panel = p
    }

    func close() {
        panel?.close()
        panel = nil
    }
}

private struct ReadView: View {
    let translation: String, source: String
    let fromClipboard: Bool
    @State var contextCount: Int
    let onKeepLatest: () -> Void, onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    Text(translation).font(.system(size: 15)).textSelection(.enabled)
                    Text(source).font(.caption).foregroundStyle(.secondary).lineLimit(4)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(height: min(320, max(70, CGFloat(translation.count) * 1.1 + 60)))
            if fromClipboard { Text("没有选中文字，翻译的是剪贴板里的内容").font(.caption).foregroundStyle(.orange) }
            HStack {
                Text("回复时会参考这 \(contextCount) 条").font(.caption).foregroundStyle(.secondary)
                if contextCount > 1 {
                    Button("换人了，只参考这条") {
                        onKeepLatest()
                        contextCount = 1
                    }
                    .controlSize(.small)
                }
                Spacer()
                Button("复制译文") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(translation, forType: .string)
                }
                Button("关闭", action: onClose)
            }
        }
        .padding(14)
        .frame(width: 440)
    }
}
