import AppKit
import DSCore

/// 划词翻译：发现用鼠标拖选或双击选中了文字，就通知翻译。只看鼠标动作，不读内容。
@MainActor
final class SelectionWatcher {
    var onSelect: ((NSRunningApplication) -> Void)?
    var onMouseDown: (() -> Void)?
    private var monitor: Any?
    private var start = NSPoint.zero
    private var dragged = false
    private var windowFrame: CGRect?
    private var pending: Task<Void, Never>?

    func update(enabled: Bool) {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        pending?.cancel()
        guard enabled else { return }
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .leftMouseDragged, .leftMouseUp]) { [weak self] e in
            let type = e.type, clicks = type == .leftMouseDragged ? 0 : e.clickCount
            MainActor.assumeIsolated { self?.handle(type, clicks) }
        }
    }

    private func handle(_ type: NSEvent.EventType, _ clicks: Int) {
        let mouse = NSEvent.mouseLocation
        switch type {
        case .leftMouseDown:
            pending?.cancel()
            onMouseDown?()
            start = mouse
            dragged = false
            windowFrame = frontWindowFrame()
        case .leftMouseDragged:
            if hypot(mouse.x - start.x, mouse.y - start.y) > 8 { dragged = true }
        case .leftMouseUp where dragged || clicks >= 2:
            // 稍等一下：三连击会接着双击来，双击不该抢先触发
            pending = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 350_000_000)
                guard !Task.isCancelled, let self, let app = NSWorkspace.shared.frontmostApplication else { return }
                // 窗口位置变了，说明是在拖窗口或改大小，不是选文字
                guard self.frontWindowFrame() == self.windowFrame else { return }
                self.onSelect?(app)
            }
        default: break
        }
    }

    private func frontWindowFrame() -> CGRect? {
        guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
              let w = list.first(where: { ($0[kCGWindowOwnerPID as String] as? pid_t) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }),
              let b = w[kCGWindowBounds as String] as? NSDictionary else { return nil }
        return CGRect(dictionaryRepresentation: b)
    }
}
