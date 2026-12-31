import XCTest
@testable import DSCore

final class CoreTests: XCTestCase {
    func testPrompt() {
        let p = LLM.inputSystemPrompt(to: "en", style: "casual", extra: " 称呼用 bro ")
        XCTAssertTrue(p.contains("翻译成English"))
        XCTAssertTrue(p.contains("轻松口语化"))
        XCTAssertTrue(p.hasSuffix("称呼用 bro"))
        XCTAssertFalse(LLM.inputSystemPrompt(to: "en", style: "x", extra: " ").contains("补充要求"))
    }

    func testMalay() {
        XCTAssertEqual(LLM.langs.map(\.id), ["en", "ms", "zh-CN"])
        XCTAssertTrue(LLM.inputSystemPrompt(to: "ms", style: "casual", extra: "").contains("不要用印尼语"))
        XCTAssertFalse(LLM.inputSystemPrompt(to: "en", style: "casual", extra: "").contains("印尼语"))
    }

    func testRequest() throws {
        let r = try LLM.request(text: "你好", system: "s", apiKey: "k", model: "m", baseURL: "https://api.deepseek.com/")
        XCTAssertEqual(r.url?.absoluteString, "https://api.deepseek.com/chat/completions")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer k")
        let b = try JSONSerialization.jsonObject(with: r.httpBody!) as! [String: Any]
        XCTAssertNotNil(b["thinking"])
        XCTAssertThrowsError(try LLM.request(text: "x", system: "s", apiKey: "k", model: "m", baseURL: "http://a.com"))
    }

    func testParse() throws {
        func d(_ s: String) -> Data { Data(s.utf8) }
        XCTAssertEqual(try LLM.parse(status: 200, data: d(#"{"choices":[{"message":{"content":" Hi \n"}}]}"#)), "Hi")
        XCTAssertThrowsError(try LLM.parse(status: 200, data: d(#"{"choices":[{"finish_reason":"length","message":{"content":"Hi"}}]}"#)))
        XCTAssertThrowsError(try LLM.parse(status: 200, data: d("{}")))
        XCTAssertThrowsError(try LLM.parse(status: 401, data: d(""))) {
            XCTAssertTrue($0.localizedDescription.contains("API Key"))
        }
    }

    func testTripleSpace() {
        var t = TripleSpace()
        XCTAssertFalse(t.press(isSpace: true, at: 0))
        XCTAssertFalse(t.press(isSpace: true, at: 0.2))
        XCTAssertTrue(t.press(isSpace: true, at: 0.4))
        XCTAssertTrue(t.press(isSpace: true, at: 0.6)) // 第一下被输入法用来选词
        XCTAssertFalse(t.press(isSpace: false, at: 0.7))
        XCTAssertFalse(t.press(isSpace: true, at: 0.8))
        XCTAssertFalse(t.press(isSpace: true, at: 1.0))
        XCTAssertFalse(t.press(isSpace: true, at: 2.0)) // 隔太久，重新数
    }

    func testStripTriggerSpaces() {
        XCTAssertEqual(stripTriggerSpaces("abc.  "), "abc")
        XCTAssertEqual(stripTriggerSpaces("你好。 "), "你好")
        XCTAssertEqual(stripTriggerSpaces("abc.   "), "abc.")
        XCTAssertEqual(stripTriggerSpaces("abc   "), "abc")
        XCTAssertEqual(stripTriggerSpaces("等等..  "), "等等..")
        XCTAssertEqual(stripTriggerSpaces("abc."), "abc.")
    }

    func testWorthReading() {
        XCTAssertTrue(worthReading("boleh hantar esok?"))
        XCTAssertFalse(worthReading("明天可以送吗 ok"))
        XCTAssertFalse(worthReading("12:30"))
    }

    func testUndoWithSpaces() {
        var u = UndoMemory()
        u.remember(original: "你好", output: "Hello", target: "en")
        XCTAssertEqual(u.original(for: "Hello   ")?.text, "你好")
        XCTAssertEqual(u.original(for: "Hello.  ")?.text, "你好") // 系统把两下空格变成句号
    }

    func testUndo() {
        var u = UndoMemory()
        XCTAssertNil(u.original(for: ""))
        let t = Date()
        u.remember(original: "你好\n吗", output: "How are\nyou", target: "en", now: t)
        XCTAssertEqual(u.original(for: "How are\r\nyou ", now: t)?.text, "你好\n吗")
        XCTAssertEqual(u.original(for: "How are\nyou", now: t)?.target, "en")
        XCTAssertNil(u.original(for: "How are you!", now: t))
        XCTAssertNil(u.original(for: "How are\nyou", now: t.addingTimeInterval(301)))
    }
}
