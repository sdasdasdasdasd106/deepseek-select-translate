// 运行：node test/background.test.mjs
// 用模拟的 chrome.* 和 fetch 加载真实的 background.js，走一遍「翻译 → 记账」流程。
import assert from "node:assert/strict";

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

let requests = 0;
globalThis.fetch = async (_url, init) => {
  requests++;
  const body = JSON.parse(init.body);
  assert.equal(body.model, "deepseek-flash");
  assert.deepEqual(body.thinking, { type: "disabled" });
  return new Response(
    'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":300,"prompt_cache_hit_tokens":200,"prompt_cache_miss_tokens":100,"completion_tokens":20}}\n\n' +
      "data: [DONE]\n\n"
  );
};

await import("../background.js");

/** 模拟一次内容脚本的 port 翻译请求，返回收到的消息 */
function translate(msg) {
  return new Promise((resolve) => {
    const got = [];
    const listeners = [];
    const port = {
      name: "translate",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => listeners.push(fn) },
      postMessage: (m) => {
        got.push(m);
        if (m.type === "done" || m.type === "error") resolve(got);
      },
    };
    onConnect(port);
    listeners.forEach((fn) => fn({ type: "translate", ...msg }));
  });
}

const waitWrites = () => new Promise((r) => setTimeout(r, 30));

let out = await translate({ text: "hello", to: "zh-CN", mode: "selection", context: "" });
assert.equal(out.at(-1).text, "你好");
// 同样的文字再来一次：走本地缓存，不再请求
out = await translate({ text: "hello", to: "zh-CN", mode: "selection", context: "" });
assert.equal(out.at(-1).text, "你好");
await translate({ text: "你好", to: "en", mode: "input" });
await translate({ text: "试试", to: "en", mode: "input", source: "playground" });
await waitWrites();

assert.equal(requests, 3);
const days = Object.values(store.local.usage);
assert.equal(days.length, 1);
const d = days[0];
assert.equal(d.calls, 3);
assert.equal(d.localHits, 1);
assert.equal(d.hit, 600);
assert.equal(d.miss, 300);
assert.equal(d.out, 60);
assert.equal(d.estimated, 0);
assert.equal(d.scenes.selection.calls, 1);
assert.equal(d.scenes.input.calls, 1);
assert.equal(d.scenes.playground.calls, 1);
assert.ok(d.cost > 0);

// 没填 Key：报错且不记账
store.local.apiKey = "";
out = await translate({ text: "x", to: "en", mode: "input" });
assert.equal(out.at(-1).needKey, true);
await waitWrites();
assert.equal(Object.values(store.local.usage)[0].calls, 3);

console.log("background.js: all tests passed");
