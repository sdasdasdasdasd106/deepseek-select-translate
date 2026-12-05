// 运行：node test/page.test.mjs
// 网页全文翻译：分批提示词、标签解析，以及 background.js 的分批流程（缓存、漏段、记账）。
import assert from "node:assert/strict";
import { buildBatchMessages, extractTagged } from "../lib/llm.js";

// ── 提示词 ──
const msgs = buildBatchMessages({ items: ["Hello", "World <b>"], to: "zh-CN", extra: "保留 API 名称" });
assert.equal(msgs.length, 2);
assert.match(msgs[0].content, /简体中文/);
assert.match(msgs[0].content, /<t1>译文<\/t1>/);
assert.match(msgs[0].content, /保留 API 名称/);
assert.equal(msgs[1].content, "<t1>Hello</t1>\n<t2>World <b></t2>");

// 人设的术语表只带上本批出现的词
const persona = { name: "x", profile: "我是前端工程师", glossary: "commit = 提交\nmerge = 合并", useInSelection: true };
const withPersona = buildBatchMessages({ items: ["Please commit it"], to: "zh-CN", persona })[0].content;
assert.match(withPersona, /前端工程师/);
assert.match(withPersona, /commit/);
assert.doesNotMatch(withPersona, /merge/);

// ── 标签解析：流式输出时只取完整的段 ──
assert.deepEqual(extractTagged("<t1> 你好 </t1>\n<t2>世"), [[1, "你好"]]);
assert.deepEqual(extractTagged("<t1>你好</t1><t2>世界</t2>"), [[1, "你好"], [2, "世界"]]);
assert.deepEqual(extractTagged("<t1>多\n行</t1>"), [[1, "多\n行"]]);
assert.deepEqual(extractTagged("<t1>a</t2>"), []); // 编号对不上不算
assert.deepEqual(extractTagged("<t10>十</t10><t1>一</t1>"), [[10, "十"], [1, "一"]]);

// ── background.js 分批流程 ──
const store = { sync: {}, local: { apiKey: "sk-test" } };
const area = (name) => ({
  get: async (defaults) => structuredClone({ ...defaults, ...store[name] }),
  set: async (obj) => Object.assign(store[name], structuredClone(obj)),
});
let onConnect;
globalThis.chrome = {
  storage: { sync: area("sync"), local: area("local") },
  runtime: {
    onInstalled: { addListener: () => {} },
    onConnect: { addListener: (fn) => (onConnect = fn) },
    onMessage: { addListener: () => {} },
    openOptionsPage: () => {},
  },
};

const sentBodies = [];
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  sentBodies.push(body);
  // 模型回复：按收到的编号逐段翻译，但故意漏掉文字为 "skip me" 的那段；输出拆成小片段模拟流式
  const user = body.messages.at(-1).content;
  let reply = "";
  for (const [n, t] of extractTagged(user)) if (t !== "skip me") reply += `<t${n}>译:${t}</t${n}>\n`;
  const pieces = reply.match(/[\s\S]{1,5}/g) || [];
  const sse =
    pieces.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`).join("") +
    'data: {"choices":[],"usage":{"prompt_cache_hit_tokens":0,"prompt_cache_miss_tokens":100,"completion_tokens":40}}\n\n' +
    "data: [DONE]\n\n";
  return new Response(sse);
};

await import("../background.js");

function batch(items, to = "zh-CN", extra = {}) {
  return new Promise((resolve) => {
    const got = [];
    const listeners = [];
    onConnect({
      name: "translate",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => listeners.push(fn) },
      postMessage: (m) => {
        got.push(m);
        if (m.type === "done" || m.type === "error") resolve(got);
      },
    });
    listeners.forEach((fn) => fn({ type: "batch", items, to, ...extra }));
  });
}
const itemsOf = (got) => Object.fromEntries(got.filter((m) => m.type === "item").map((m) => [m.i, m.text]));

// 第一批：逐段回传，漏掉的段在 done.missing 里
let got = await batch(["One", "skip me", "Three"]);
assert.deepEqual(itemsOf(got), { 0: "译:One", 2: "译:Three" });
assert.deepEqual(got.at(-1), { type: "done", missing: [1] });
assert.equal(sentBodies.length, 1);
// 段落是一段一段到的，不是最后一起到
assert.ok(got.findIndex((m) => m.i === 0) < got.findIndex((m) => m.i === 2));

// 第二批：One 走缓存，只请求新段落，编号重新从 1 开始
got = await batch(["Four", "One"]);
assert.deepEqual(itemsOf(got), { 0: "译:Four", 1: "译:One" });
assert.equal(sentBodies.length, 2);
assert.equal(sentBodies[1].messages.at(-1).content, "<t1>Four</t1>");

// 全部命中缓存：不请求，记一次本地命中
got = await batch(["One", "Three"]);
assert.deepEqual(got.at(-1), { type: "done", missing: [] });
assert.equal(sentBodies.length, 2);

// 换目标语言不能用中文的缓存
await batch(["One"], "ja");
assert.equal(sentBodies.length, 3);
assert.match(sentBodies[2].messages[0].content, /日本語/);

// 视频字幕：用字幕提示词，单独记账；和网页的缓存分开
got = await batch(["One"], "zh-CN", { kind: "subtitle", title: "Demo video" });
assert.deepEqual(itemsOf(got), { 0: "译:One" });
assert.equal(sentBodies.length, 4);
assert.match(sentBodies[3].messages[0].content, /视频字幕/);
assert.match(sentBodies[3].messages[0].content, /Demo video/);

// 没填 Key
store.local.apiKey = "";
got = await batch(["Five"]);
assert.equal(got.at(-1).type, "error");
assert.equal(got.at(-1).needKey, true);

await new Promise((r) => setTimeout(r, 30));
const d = Object.values(store.local.usage)[0];
assert.equal(d.scenes.page.calls, 3);
assert.equal(d.scenes.subtitle.calls, 1);
assert.equal(d.localHits, 1);
assert.equal(d.miss, 400);

console.log("page tests passed");
