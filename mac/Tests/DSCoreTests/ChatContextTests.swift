import XCTest
@testable import DSCore

final class ChatContextTests: XCTestCase {
    func testFlow() {
        var c = ChatContext()
        let t = Date()
        c.addMine("没有上文", app: "w", now: t)
        XCTAssertTrue(c.lines(app: "w", now: t).isEmpty)
        c.addTheirs("Can ship by Friday?", app: "w", now: t)
        c.addMine("可以", app: "w", now: t)
        XCTAssertEqual(c.lines(app: "w", now: t).map(\.fromMe), [false, true])
        XCTAssertTrue(c.lines(app: "别的", now: t).isEmpty)
        XCTAssertTrue(c.lines(app: "w", now: t.addingTimeInterval(901)).isEmpty)
        c.addTheirs("new app", app: "x", now: t)
        XCTAssertEqual(c.lines(app: "x", now: t).count, 1)
    }

    func testLimits() {
        var c = ChatContext()
        for i in 0..<10 { c.addTheirs("m\(i)", app: "w") }
        XCTAssertEqual(c.lines(app: "w").count, 6)
        c.addTheirs("m9", app: "w")
        XCTAssertEqual(c.lines(app: "w").filter { $0.text == "m9" }.count, 1)
        c.addTheirs(String(repeating: "长", count: 1600), app: "w")
        XCTAssertEqual(c.lines(app: "w").count, 1)
        c.addTheirs("last", app: "w")
        c.keepLatestOnly()
        XCTAssertEqual(c.lines(app: "w").map(\.text), ["last"])
        c.clear()
        XCTAssertTrue(c.lines(app: "w").isEmpty)
    }

    func testPrompts() {
        let lines = [ChatContext.Line(fromMe: false, text: "price?\nthx")]
        let p = LLM.inputSystemPrompt(to: "en", style: "natural", extra: "", context: lines)
        XCTAssertTrue(p.contains("对方：price? thx"))
        XCTAssertFalse(LLM.inputSystemPrompt(to: "en", style: "natural", extra: "").contains("聊天上下文"))
        XCTAssertTrue(LLM.readSystemPrompt(to: "zh-CN", context: []).contains("简体中文"))
        XCTAssertTrue(LLM.looksChinese("你好 ok"))
        XCTAssertFalse(LLM.looksChinese("boleh hantar esok?"))
    }
}
