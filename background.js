import { loadSettings } from "./lib/settings.js";
import { buildMessages, streamChat, isDeepSeekApi } from "./lib/llm.js";
import { addRecord, estimateTokens } from "./lib/usage.js";

// 点击工具栏图标会弹出 popup.html（快捷面板），设置后台是 options.html

// 第一次安装时打开设置页，提醒填写 API Key
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.runtime.openOptionsPage();
});

// 简单的内存缓存：同一段文字重复划词不再花钱
const cache = new Map();
const CACHE_MAX = 200;
const cacheKey = (...parts) => JSON.stringify(parts);

// ───────────────────────── 用量统计 ─────────────────────────

// 多个翻译可能同时结束，排队写入，避免互相覆盖
let usageQueue = Promise.resolve();
function recordUsage(record) {
  usageQueue = usageQueue
    .then(async () => {
      const { usage } = await chrome.storage.local.get({ usage: {} });
      await chrome.storage.local.set({ usage: addRecord(usage, { ...record, date: new Date() }) });
    })
    .catch((err) => console.warn("用量统计写入失败", err));
  return usageQueue;
}

/**
 * 发一次请求并记账。接口返回了用量就用真实数字，没返回（中途取消、其他兼容服务）就按字数估算。
 * scene: selection / input / playground / test
 */
async function chatAndRecord({ s, messages, scene, signal, onDelta }) {
  let usage = null;
  let partial = "";
  // 非 DeepSeek 官方接口不按 DeepSeek 价目算钱
  const model = isDeepSeekApi(s.baseUrl) ? s.model : `other:${s.model}`;
  const estimate = () => ({
    hit: 0,
    miss: estimateTokens(messages.map((m) => m.content).join("\n")),
    out: estimateTokens(partial),
  });
  try {
    const full = await streamChat({
      baseUrl: s.baseUrl,
      apiKey: s.apiKey,
      model: s.model,
      messages,
      signal,
      onDelta: (d) => {
        partial += d;
        onDelta?.(d);
      },
      onUsage: (u) => (usage = u),
    });
    recordUsage({ scene, model, usage: usage || estimate(), estimated: !usage });
    return full;
  } catch (err) {
    // 中途取消的请求已经产生了费用，按已收到的字数估算
    if (err.name === "AbortError") recordUsage({ scene, model, usage: estimate(), estimated: true });
    throw err;
  }
}

// ───────────────────────── 翻译 ─────────────────────────

/**
 * 内容脚本 / 设置后台通过 port 发起翻译：
 *   → { type: "translate", text, to, mode, context, source }   source: "page"（默认）或 "playground"
 *   ← { type: "delta", text } …  { type: "done", text }  或  { type: "error", message, needKey }
 * 页面关掉弹窗时 port 断开，请求随之取消。
 */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "translate") return;
  const controller = new AbortController();
  port.onDisconnect.addListener(() => controller.abort());

  const post = (msg) => {
    try {
      port.postMessage(msg);
    } catch {
      // 页面那边已经断开
    }
  };

  port.onMessage.addListener(async ({ type, text, to, mode, context = "", source = "page" }) => {
    if (type !== "translate") return;
    const scene = source === "playground" ? "playground" : mode;
    try {
      const s = await loadSettings();
      if (!s.apiKey) {
        post({ type: "error", needKey: true, message: "还没有填写 DeepSeek API Key" });
        return;
      }
      const isInput = mode === "input";
      const messages = buildMessages({
        text,
        to,
        mode,
        context: !isInput && s.selectionContext ? context : "",
        style: s.inputStyle,
        extra: isInput ? s.inputExtraPrompt : s.selectionExtraPrompt,
        persona: s.persona,
      });
      const key = cacheKey(s.baseUrl, s.model, messages);
      if (cache.has(key)) {
        recordUsage({ scene, localHit: true });
        post({ type: "done", text: cache.get(key) });
        return;
      }
      const full = await chatAndRecord({
        s,
        messages,
        scene,
        signal: controller.signal,
        onDelta: (d) => post({ type: "delta", text: d }),
      });
      cache.set(key, full);
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      post({ type: "done", text: full });
    } catch (err) {
      if (err.name === "AbortError") return;
      post({ type: "error", message: err.message || String(err) });
    }
  });
});

// 设置页的“测试连接”和打开设置页
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "openOptions") {
    chrome.runtime.openOptionsPage();
    return;
  }
  if (msg?.type === "test") {
    (async () => {
      try {
        const s = await loadSettings();
        const text = await chatAndRecord({
          s,
          scene: "test",
          messages: buildMessages({ text: "Hello, how are you today?", to: "zh-CN", mode: "selection" }),
        });
        sendResponse({ ok: true, text });
      } catch (err) {
        sendResponse({ ok: false, message: err.message || String(err) });
      }
    })();
    return true; // 异步回复
  }
});
