import http from "node:http";
import assert from "node:assert/strict";
import { streamChat, buildMessages, trimContext, isEnglishTerm, isDeepSeekApi } from "../lib/llm.js";
import { migrateModel } from "../lib/settings.js";

let lastBody, lastAuth;
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    lastBody = JSON.parse(body); lastAuth = req.headers.authorization;
    if (req.headers.authorization === "Bearer bad") { res.writeHead(401); return res.end('{"error":{"message":"invalid key"}}'); }
    if (req.headers.authorization === "Bearer poor") { res.writeHead(402); return res.end("{}"); }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const parts = ["你好", "，今天", "过得怎么样？"];
    // 故意把一条 data 行拆到两个 chunk 里，测试缓冲拼接
    const lines = parts.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`).join("") + ": keep-alive\n\ndata: [DONE]\n\n";
    res.write(lines.slice(0, 30)); setTimeout(() => { res.write(lines.slice(30)); res.end(); }, 20);
  });
});
await new Promise((r) => server.listen(0, r));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

const deltas = [];
const full = await streamChat({ baseUrl, apiKey: "k", model: "deepseek-chat", messages: buildMessages({ text: "Hello", to: "zh-CN", mode: "selection" }), onDelta: (d) => deltas.push(d) });
assert.equal(full, "你好，今天过得怎么样？");
assert.deepEqual(deltas, ["你好", "，今天", "过得怎么样？"]);
assert.equal(lastAuth, "Bearer k");
assert.equal(lastBody.model, "deepseek-chat");
assert.equal(lastBody.stream, true);
assert.match(lastBody.messages[0].content, /简体中文/);

await assert.rejects(streamChat({ baseUrl, apiKey: "bad", model: "m", messages: [] }), /API Key 无效/);
await assert.rejects(streamChat({ baseUrl, apiKey: "poor", model: "m", messages: [] }), /余额不足/);

// ── 提示词场景 ──
// 词典模式：单词和 3 个词以内的短语
assert.ok(isEnglishTerm("serendipity") && isEnglishTerm("give up") && isEnglishTerm("state-of-the-art"));
assert.ok(!isEnglishTerm("the quick brown fox") && !isEnglishTerm("你好") && !isEnglishTerm("hello."));
assert.match(buildMessages({ text: "give up", to: "zh-CN", mode: "selection" })[0].content, /词典/);
// 翻成英文时不进入词典模式
assert.doesNotMatch(buildMessages({ text: "bank", to: "en", mode: "selection" })[0].content, /词典/);

// 词典 + 上下文：要求给出语境义，上下文放进用户消息
const para = "We sat on the bank of the river and watched the boats go by.";
const dict = buildMessages({ text: "bank", to: "zh-CN", mode: "selection", context: para });
assert.match(dict[0].content, /语境/);
assert.match(dict[1].content, /【上下文】[\s\S]*river[\s\S]*【要处理的文字】\nbank$/);
// 没有上下文时不要求语境义
assert.doesNotMatch(buildMessages({ text: "bank", to: "zh-CN", mode: "selection" })[0].content, /语境/);

// 普通划词翻译 + 上下文 + 补充要求
const sel = buildMessages({ text: "watched the boats go by", to: "zh-CN", mode: "selection", context: para, extra: "术语保留英文" });
assert.match(sel[0].content, /翻译引擎[\s\S]*结合【上下文】[\s\S]*补充要求[\s\S]*术语保留英文/);
assert.match(sel[1].content, /【要处理的文字】\nwatched the boats go by$/);
// 上下文和选中文字一样时不附带
assert.equal(buildMessages({ text: para, to: "zh-CN", mode: "selection", context: para })[1].content, para);
// 输入框模式忽略上下文
assert.equal(buildMessages({ text: "你好", to: "en", mode: "input", context: para })[1].content, "你好");

// 输入框：风格、润色、补充要求
const inp = buildMessages({ text: "你好", to: "en", mode: "input", style: "formal", extra: "用美式英语" });
assert.match(inp[0].content, /English[\s\S]*正式、礼貌[\s\S]*润色[\s\S]*用美式英语/);
assert.match(buildMessages({ text: "你好", to: "en", mode: "input" })[0].content, /自然地道/);
assert.match(buildMessages({ text: "你好", to: "en", mode: "input", style: "不存在" })[0].content, /自然地道/);
assert.doesNotMatch(buildMessages({ text: "你好", to: "en", mode: "input", extra: "   " })[0].content, /补充要求/);

// 上下文截取：长文本只留选中文字附近 800 字左右
const long = "a".repeat(3000) + " TARGET " + "b".repeat(3000);
const cut = trimContext(long, "TARGET");
assert.ok(cut.includes("TARGET") && cut.length <= 802 && cut.startsWith("…") && cut.endsWith("…"));
assert.equal(trimContext("short", "short"), "");

// ── 思考模式：只对 DeepSeek 官方接口发送 thinking=disabled ──
assert.equal(lastBody.thinking, undefined); // 上面请求的是本地假服务器（模拟其他兼容服务）
assert.ok(isDeepSeekApi("https://api.deepseek.com") && isDeepSeekApi("https://api.deepseek.com/v1/"));
assert.ok(!isDeepSeekApi("https://open.bigmodel.cn/api/paas/v4") && !isDeepSeekApi("not a url"));
let sentBody;
const fakeFetch = async (_url, init) => {
  sentBody = JSON.parse(init.body);
  return new Response("data: [DONE]\n\n", { status: 200 });
};
await streamChat({ baseUrl: "https://api.deepseek.com", apiKey: "k", model: "deepseek-flash", messages: [], fetchImpl: fakeFetch });
assert.deepEqual(sentBody.thinking, { type: "disabled" });
assert.equal(sentBody.model, "deepseek-flash");

// 已停用的模型名自动迁移
assert.equal(migrateModel("deepseek-chat"), "deepseek-flash");
assert.equal(migrateModel("deepseek-v4-pro"), "deepseek-v4-pro");

console.log("llm.js: all tests passed");
server.close();
