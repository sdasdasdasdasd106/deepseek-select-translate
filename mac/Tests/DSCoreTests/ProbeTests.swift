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
}
