// 运行：node test/persona.test.mjs
import assert from "node:assert/strict";
import { parseGlossary, matchGlossary, personaBlock, newPersona, cleanProfile, PERSONA_TEMPLATE } from "../lib/persona.js";
import { buildMessages } from "../lib/llm.js";

// 术语表：各种分隔符、注释、空行、坏行
const g = parseGlossary(`
# 注释
API Gateway = API 网关
churn rate => 流失率
latency → 延迟
SLA\t服务等级协议
on-call：值班
没有分隔符的一行
 = 左边是空的
`);
assert.deepEqual(g, [
  ["API Gateway", "API 网关"],
  ["churn rate", "流失率"],
  ["latency", "延迟"],
  ["SLA", "服务等级协议"],
  ["on-call", "值班"],
]);

// 只匹配原文中出现的术语，任一侧、不区分大小写
assert.deepEqual(matchGlossary(g, "Our api gateway has high Latency").map((e) => e[0]), ["API Gateway", "latency"]);
assert.deepEqual(matchGlossary(g, "这周的流失率上升了").map((e) => e[0]), ["churn rate"]);
assert.deepEqual(matchGlossary(g, "nothing here"), []);

const p = {
  ...newPersona("工作"),
  profile: "后端工程师，做支付系统。",
  glossary: "API Gateway = API 网关\nchurn rate = 流失率",
};
assert.match(p.id, /^p_/);

// 人设段落：划词与输入框措辞不同；只带命中的术语
const sel = personaBlock(p, { text: "The API Gateway timed out", mode: "selection" });
assert.match(sel, /【用户人设】这是阅读译文的用户[\s\S]*后端工程师/);
assert.match(sel, /【术语表】[\s\S]*API Gateway ⇄ API 网关/);
assert.doesNotMatch(sel, /流失率/);
assert.match(personaBlock(p, { text: "你好", mode: "input" }), /这是写这段话的用户本人/);

// 开关：关闭某个场景就不注入
assert.equal(personaBlock({ ...p, useInInput: false }, { text: "你好", mode: "input" }), "");
assert.notEqual(personaBlock({ ...p, useInInput: false }, { text: "你好", mode: "selection" }), "");
// 空人设、没有人设
assert.equal(personaBlock(newPersona(), { text: "x", mode: "input" }), "");
assert.equal(personaBlock(null, { text: "x", mode: "input" }), "");
// 只有术语表、没有描述：仍然注入命中的术语
const onlyTerms = personaBlock({ ...newPersona(), glossary: "SLA = 服务等级协议" }, { text: "check the SLA", mode: "selection" });
assert.doesNotMatch(onlyTerms, /用户人设/);
assert.match(onlyTerms, /SLA ⇄ 服务等级协议/);

// 接入 buildMessages：三种场景都带上人设，且位于补充要求之前
for (const [text, mode, to] of [["API Gateway", "selection", "zh-CN"], ["The API Gateway is down", "selection", "zh-CN"], ["API 网关挂了", "input", "en"]]) {
  const sys = buildMessages({ text, to, mode, persona: p, extra: "补充X" })[0].content;
  assert.match(sys, /【用户人设】[\s\S]*【术语表】[\s\S]*补充要求[\s\S]*补充X/, `${mode}: ${text}`);
}
// 不传人设时提示词不变
assert.doesNotMatch(buildMessages({ text: "hi", to: "zh-CN", mode: "selection" })[0].content, /人设|术语表/);

// 模板里没填的空项会被忽略；只填了模板没写内容时等于没有人设
assert.equal(cleanProfile("身份：后端工程师\n专业领域：\n其他偏好：金额用 USD"), "身份：后端工程师\n其他偏好：金额用 USD");
assert.equal(personaBlock({ ...newPersona(), profile: PERSONA_TEMPLATE }, { text: "x", mode: "input" }), "");
// 自由书写的普通句子不受影响
assert.equal(cleanProfile("我是一名设计师。\n喜欢简洁的表达。"), "我是一名设计师。\n喜欢简洁的表达。");

console.log("persona.js: all tests passed");
