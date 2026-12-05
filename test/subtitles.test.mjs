// 运行：node test/subtitles.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildBatchMessages } from "../lib/llm.js";
await import("../subtitles-core.js");
const S = globalThis.DSTSubtitles;

// 地址里的信息
assert.deepEqual(S.trackInfo("https://www.youtube.com/api/timedtext?v=abcdefghijk&lang=en&kind=asr&fmt=json3"), { videoId: "abcdefghijk", lang: "en", asr: true });
assert.equal(S.trackInfo("/api/timedtext?v=x&lang=en&tlang=zh-Hans").lang, "zh-Hans");

// 自动字幕：一个词一个，按停顿断句
const asr = S.parseTrack("/api/timedtext?v=abc&lang=en&kind=asr&fmt=json3", readFileSync(new URL("./api/timedtext", import.meta.url), "utf8"));
assert.equal(asr.asr, true);
assert.deepEqual(asr.segments.map((s) => s.text), [
  "so today we are going to talk about how large language models actually work",
  "and why they sometimes make things up",
  "let's start with the basics",
]);
assert.equal(asr.segments[0].start, 500);
assert.ok(asr.segments[0].end <= asr.segments[1].start);

// 手动字幕：跨行的句子合并，句号处断开
const manual = JSON.stringify({
  events: [
    { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "When I was a kid," }] },
    { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: "I wanted to be\nan astronaut." }] },
    { tStartMs: 4000, dDurationMs: 1500, segs: [{ utf8: "Mr. Smith said no." }] },
    { tStartMs: 9000, dDurationMs: 1500, segs: [{ utf8: "[Music]" }] },
    { tStartMs: 12000, dDurationMs: 1500, segs: [{ utf8: "♪ ♪" }] },
  ],
});
const m = S.parseTrack("/api/timedtext?v=abc&lang=en&fmt=json3", manual);
assert.deepEqual(m.segments.map((s) => s.text), ["When I was a kid, I wanted to be an astronaut.", "Mr. Smith said no.", "[Music]"]);
assert.equal(m.segments[0].end, 4000);

// 很长且没有标点：按长度断开
const long = { events: Array.from({ length: 40 }, (_, i) => ({ tStartMs: i * 400, dDurationMs: 400, segs: [{ utf8: "word" + i }] })) };
const l = S.parseTrack("/api/timedtext?v=abc&lang=en&fmt=json3", JSON.stringify(long));
assert.ok(l.segments.length >= 2 && l.segments.every((s) => s.text.length <= 170));

// srv3 / srv1 XML
assert.deepEqual(S.parseTokens('<timedtext><body><p t="1000" d="2000">Hello &amp; <s>welcome</s></p></body></timedtext>'), [{ start: 1000, end: 3000, text: "Hello & welcome" }]);
assert.deepEqual(S.parseTokens('<transcript><text start="1.5" dur="2">It&amp;#39;s fine</text></transcript>'), [{ start: 1500, end: 3500, text: "It's fine" }]);
assert.deepEqual(S.parseTokens("garbage"), []);

// 按时间找句子
const segs = [{ start: 0, end: 1000 }, { start: 2000, end: 3000 }];
assert.equal(S.segmentAt(segs, 500), 0);
assert.equal(S.segmentAt(segs, 1500), -1);
assert.equal(S.segmentAt(segs, 2999), 1);
assert.equal(S.segmentAt(segs, 3000), -1);
assert.equal(S.segmentAt([], 10), -1);

// 字幕提示词
const msgs = buildBatchMessages({ items: ["hello there", "general kenobi"], to: "zh-CN", kind: "subtitle", title: "Star Wars" });
assert.match(msgs[0].content, /视频字幕/);
assert.match(msgs[0].content, /视频标题：Star Wars/);
assert.match(msgs[0].content, /自动生成的字幕/);
assert.equal(msgs[1].content, "<t1>hello there</t1>\n<t2>general kenobi</t2>");
assert.doesNotMatch(buildBatchMessages({ items: ["a"], to: "zh-CN" })[0].content, /视频字幕/);


// 视频自带的目标语言字幕：挑哪条
const tracks = [
  { lang: "en", kind: "" },
  { lang: "en", kind: "asr" },
  { lang: "zh", kind: "" },
  { lang: "zh-TW", kind: "" },
  { lang: "zh-CN", kind: "" },
  { lang: "ja", kind: "" },
];
assert.deepEqual(S.officialCandidates(tracks, "zh-CN", "en"), ["zh-CN", "zh"]);
assert.deepEqual(S.officialCandidates(tracks, "zh-TW", "en"), ["zh-TW", "zh"]);
assert.deepEqual(S.officialCandidates(tracks, "ja", "en"), ["ja"]);
assert.deepEqual(S.officialCandidates([{ lang: "zh-Hans", kind: "" }, { lang: "zh-Hant", kind: "" }], "zh-CN", "en"), ["zh-Hans"]);
assert.deepEqual(S.officialCandidates([{ lang: "zh-CN", kind: "asr" }], "zh-CN", "en"), []); // 自动生成的不算
assert.deepEqual(S.officialCandidates([{ lang: "en-GB", kind: "" }, { lang: "en", kind: "" }], "en", "fr"), ["en", "en-GB"]);
assert.deepEqual(S.officialCandidates([{ lang: "en", kind: "" }], "en", "en"), []); // 就是原文本身
assert.deepEqual(S.officialCandidates([], "zh-CN", "en"), []);

// 简繁判断
assert.equal(S.chineseScript("也就是神經網絡學習的核心算法，這個問題我們後來會說"), "hant");
assert.equal(S.chineseScript("也就是神经网络学习的核心算法，这个问题我们后来会说"), "hans");
assert.equal(S.chineseScript("你好"), "");

// 自带字幕按原来的每一条，不合并
const zh = JSON.stringify({ events: [
  { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "我小时候，" }] },
  { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: "想当宇航员。" }] },
  { tStartMs: 5000, dDurationMs: 1000, segs: [{ utf8: "♪ ♪" }] },
] });
const zl = S.parseLines(zh);
assert.deepEqual(zl.map((l) => l.text), ["我小时候，", "想当宇航员。"]);
assert.equal(S.segmentAt(zl, 2500), 1);
assert.equal(S.segmentAt(zl, 4500), -1);
console.log("subtitles tests passed");
