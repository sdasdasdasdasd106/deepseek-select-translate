import AppKit

/// 屏幕下方的小提示。不抢焦点，不影响正在输入的窗口。
@MainActor
final class HUD {
    private let label = NSTextField(wrappingLabelWithString: "")
    private let panel: NSPanel
    private var hide: Task<Void, Never>?

    init() {
        panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.level = .statusBar
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let box = NSVisualEffectView()
        box.material = .hudWindow
        box.state = .active
        box.wantsLayer = true
        box.layer?.cornerRadius = 12
        box.layer?.masksToBounds = true
        label.font = .systemFont(ofSize: 14, weight: .medium)
        label.alignment = .center
        label.isSelectable = false
        box.addSubview(label)
        panel.contentView = box
    }

    func hideNow() {
        hide?.cancel()
        panel.orderOut(nil)
    }

    func show(_ text: String, for seconds: Double?) {
        hide?.cancel()
        label.stringValue = text
        let size = label.sizeThatFits(NSSize(width: 380, height: 400))
        label.frame = NSRect(x: 18, y: 12, width: ceil(size.width), height: ceil(size.height))
        let w = ceil(size.width) + 36, h = ceil(size.height) + 24
        let mouse = NSEvent.mouseLocation
        let screen = (NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main)?.visibleFrame ?? .zero
        panel.setFrame(NSRect(x: screen.midX - w / 2, y: screen.minY + 90, width: w, height: h), display: true)
        panel.orderFrontRegardless()
        guard let seconds else { return }
        hide = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            if !Task.isCancelled { self?.panel.orderOut(nil) }
        }
    }
}
