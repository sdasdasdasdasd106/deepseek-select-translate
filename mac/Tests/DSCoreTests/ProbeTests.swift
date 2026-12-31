import Carbon.HIToolbox
import XCTest
@testable import DSCore

final class ProbeTests: XCTestCase {
    func testMenuModifiers() {
        XCTAssertEqual(HotKeyProbe.carbonModifiers(menu: 0), cmdKey)
        XCTAssertEqual(HotKeyProbe.carbonModifiers(menu: 10), optionKey)
        XCTAssertEqual(HotKeyProbe.carbonModifiers(menu: 15), shiftKey | optionKey | controlKey)
    }

    func testSystemShortcuts() {
        let all = HotKeyProbe.systemShortcuts()
        print("system shortcuts:", all.count)
        XCTAssertFalse(all.isEmpty)
    }

    /// 云端打包时由 ci/holder.swift 在另一个进程里占住 ⌥⇧T
    func testTakenByOtherApp() throws {
        guard ProcessInfo.processInfo.environment["HOTKEY_HELD"] == "1" else { throw XCTSkip("没有启动 holder") }
        XCTAssertTrue(HotKeyProbe.takenByOtherApp(keyCode: kVK_ANSI_T, modifiers: optionKey | shiftKey))
        XCTAssertFalse(HotKeyProbe.takenByOtherApp(keyCode: kVK_ANSI_T, modifiers: optionKey | controlKey))
    }
}
