// 只用于云端测试：像普通 App 那样注册 ⌥⇧T，验证冲突检测能发现它。
import AppKit
import Carbon.HIToolbox

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
var ref: EventHotKeyRef?
let status = RegisterEventHotKey(UInt32(kVK_ANSI_T), UInt32(optionKey | shiftKey),
                                 EventHotKeyID(signature: 1, id: 1), GetApplicationEventTarget(), 0, &ref)
print("holder registered:", status)
fflush(stdout)
app.run()
