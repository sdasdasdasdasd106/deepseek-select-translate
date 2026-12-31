import XCTest
@testable import DSCore

final class AppRulesTests: XCTestCase {
    func testDefaults() {
        XCTAssertEqual(AppRules.defaultMode(AppRules.wechat), .whole)
        XCTAssertEqual(AppRules.defaultMode("net.whatsapp.WhatsApp"), .whole)
        XCTAssertEqual(AppRules.defaultMode("com.google.Chrome"), .selection)
        XCTAssertEqual(AppRules.defaultMode("com.apple.iWork.Pages"), .selection)
        XCTAssertEqual(AppRules.defaultMode("com.jetbrains.intellij"), .off)
        XCTAssertEqual(AppRules.defaultMode("com.apple.Terminal"), .off)
    }

    func testCustomAndScope() {
        let custom = ["com.google.Chrome": "whole", "a.b": "坏数据"]
        XCTAssertEqual(AppRules.mode("com.google.Chrome", custom: custom, wechatOnly: false), .whole)
        XCTAssertEqual(AppRules.mode("com.google.Chrome", custom: custom, wechatOnly: true), .off)
        XCTAssertEqual(AppRules.mode(AppRules.wechat, custom: [:], wechatOnly: true), .whole)
        XCTAssertEqual(AppRules.mode("a.b", custom: custom, wechatOnly: false), .whole)
        XCTAssertEqual(AppRules.mode(nil, custom: [:], wechatOnly: false), .off)
        XCTAssertEqual(AppRules.mode(AppRules.own, custom: [:], wechatOnly: false), .off)
    }

    func testFocus() {
        XCTAssertTrue(FocusCheck.isText(role: nil))
        XCTAssertTrue(FocusCheck.isText(role: "AXTextArea"))
        XCTAssertFalse(FocusCheck.isText(role: "AXTable"))
    }
}
