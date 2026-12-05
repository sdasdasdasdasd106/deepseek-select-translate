// 运行：node test/usage.test.mjs
import assert from "node:assert/strict";
import { isPeak, costOf, addRecord, sumRange, dayKey, estimateTokens, formatYuan } from "../lib/usage.js";
import { normalizeUsage, streamChat } from "../lib/llm.js";

// 北京时间 = UTC+8。2026-12-07 是周一。
const bj = (s) => new Date(s + "+08:00");
assert.equal(isPeak(bj("2026-12-07T09:00:00")), true);
assert.equal(isPeak(bj("2026-12-07T11:59:00")), true);
assert.equal(isPeak(bj("2026-12-07T12:00:00")), false); // 午休
assert.equal(isPeak(bj("2026-12-07T14:30:00")), true);
assert.equal(isPeak(bj("2026-12-07T18:00:00")), false);
assert.equal(isPeak(bj("2026-12-07T08:59:00")), false);
assert.equal(isPeak(bj("2026-12-05T10:00:00")), false); // 周六
assert.equal(isPeak(bj("2026-12-06T10:00:00")), false); // 周日

// 费用：deepseek-flash 高峰 hit 0.04 / miss 2 / out 8 元每百万
const u = { hit: 1_000_000, miss: 1_000_000, out: 1_000_000 };
assert.equal(costOf(u, "deepseek-flash", bj("2026-12-07T10:00:00")).toFixed(4), "10.0400");
assert.equal(costOf(u, "deepseek-flash", bj("2026-12-07T20:00:00")).toFixed(4), "5.0200"); // 空闲半价
assert.equal(costOf(u, "deepseek-v4-pro", bj("2026-12-07T10:00:00")).toFixed(2), "36.30");
assert.equal(costOf(u, "other:glm-4-flash"), null);

// 累加记录
const d1 = bj("2026-12-07T10:00:00");
let days = {};
days = addRecord(days, { scene: "selection", model: "deepseek-flash", usage: { hit: 200, miss: 300, out: 100 }, date: d1 });
days = addRecord(days, { scene: "input", model: "deepseek-flash", usage: { hit: 0, miss: 400, out: 50 }, estimated: true, date: d1 });
days = addRecord(days, { scene: "selection", localHit: true, date: d1 });
days = addRecord(days, { scene: "selection", model: "other:glm", usage: { hit: 0, miss: 10, out: 10 }, date: d1 });
const k = dayKey(d1);
const day = days[k];
assert.equal(day.calls, 3);
assert.equal(day.localHits, 1);
assert.equal(day.hit, 200);
assert.equal(day.miss, 710);
assert.equal(day.out, 160);
assert.equal(day.estimated, 1);
assert.equal(day.unpriced, 1);
assert.equal(day.scenes.selection.calls, 2);
assert.equal(day.scenes.input.calls, 1);
const expected = (200 * 0.04 + 300 * 2 + 100 * 8 + 400 * 2 + 50 * 8) / 1e6;
assert.ok(Math.abs(day.cost - expected) < 1e-12);

// 原对象不被修改
assert.deepEqual(addRecord({}, { scene: "input", localHit: true, date: d1 })[k].localHits, 1);

// 汇总区间、清理 400 天前的数据
days = addRecord(days, { scene: "input", model: "deepseek-flash", usage: { hit: 0, miss: 100, out: 0 }, date: bj("2026-11-01T10:00:00") });
assert.equal(sumRange(days, "2026-12-01", "2026-12-31").calls, 3);
assert.equal(sumRange(days, "0000-00-00", "9999-99-99").calls, 4);
const old = addRecord({ "2020-01-01": { calls: 1 } }, { scene: "input", localHit: true, date: d1 });
assert.equal(old["2020-01-01"], undefined);

// 估算与格式化
assert.equal(estimateTokens("你好"), 2); // 0.6 * 2 = 1.2 → 2
assert.equal(estimateTokens("hello"), 2); // 0.3 * 5 = 1.5 → 2
assert.equal(formatYuan(0), "¥0");
assert.equal(formatYuan(0.00123), "¥0.0012");
assert.equal(formatYuan(0.456), "¥0.456");
assert.equal(formatYuan(12.3), "¥12.30");

// 接口 usage 字段统一
assert.deepEqual(normalizeUsage({ prompt_tokens: 50, prompt_cache_hit_tokens: 30, prompt_cache_miss_tokens: 20, completion_tokens: 9 }), { hit: 30, miss: 20, out: 9 });
assert.deepEqual(normalizeUsage({ prompt_tokens: 50, prompt_tokens_details: { cached_tokens: 10 }, completion_tokens: 5 }), { hit: 10, miss: 40, out: 5 });
assert.deepEqual(normalizeUsage({ prompt_tokens: 7, completion_tokens: 3 }), { hit: 0, miss: 7, out: 3 });

// 流式最后一块带 usage：onUsage 收到；DeepSeek 官方接口请求带 stream_options
let sent;
let got = null;
const sse =
  'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n' +
  'data: {"choices":[],"usage":{"prompt_tokens":12,"prompt_cache_hit_tokens":8,"prompt_cache_miss_tokens":4,"completion_tokens":2}}\n\n' +
  "data: [DONE]\n\n";
const text = await streamChat({
  baseUrl: "https://api.deepseek.com",
  apiKey: "k",
  model: "deepseek-flash",
  messages: [],
  onUsage: (x) => (got = x),
  fetchImpl: async (_u, init) => ((sent = JSON.parse(init.body)), new Response(sse)),
});
assert.equal(text, "你好");
assert.deepEqual(got, { hit: 8, miss: 4, out: 2 });
assert.deepEqual(sent.stream_options, { include_usage: true });

// 其他兼容接口不发 DeepSeek 专有参数
await streamChat({ baseUrl: "https://example.com/v1", apiKey: "k", model: "m", messages: [], fetchImpl: async (_u, init) => ((sent = JSON.parse(init.body)), new Response("data: [DONE]\n\n")) });
assert.equal(sent.stream_options, undefined);
assert.equal(sent.thinking, undefined);

console.log("usage.js: all tests passed");
