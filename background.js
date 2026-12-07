import { loadSettings } from "./lib/settings.js";
import { buildMessages, buildBatchMessages, extractTagged, streamChat, isDeepSeekApi } from "./lib/llm.js";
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
 * scene: selection / input / playground / test / page / subtitle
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

// ───────────────────────── 网页全文翻译（分批） ─────────────────────────

// 段落级缓存：同一段文字（同样的设置下）翻译过就不再请求
const pageCache = new Map();
const PAGE_CACHE_MAX = 3000;

/**
 * 一批段落：先查缓存，剩下的合成一次请求；模型每输出完一段就立刻回传，网页上逐段出现。
 *   ← { type: "item", i, text } …  { type: "done", missing: [没拿到译文的下标] }
 */
async function handleBatch({ items, to, kind = "page", title = "" }, post, signal) {
  const s = await loadSettings();
  if (!s.apiKey) {
    post({ type: "error", needKey: true, message: "还没有填写 DeepSeek API Key" });
    return;
  }
  const subtitle = kind === "subtitle";
  const scene = subtitle ? "subtitle" : "page";
  const extra = subtitle ? s.subtitleExtraPrompt : s.pageExtraPrompt;
  const persona = s.persona?.useInSelection ? [s.persona.profile, s.persona.glossary] : null;
  const keyOf = (t) => JSON.stringify([s.baseUrl, s.model, to, persona, extra, scene, t]);

  const todo = [];
  items.forEach((t, i) => {
    const hit = pageCache.get(keyOf(t));
    if (hit !== undefined) post({ type: "item", i, text: hit });
    else todo.push(i);
  });
  if (!todo.length) {
    recordUsage({ scene, localHit: true });
    post({ type: "done", missing: [] });
    return;
  }

  const messages = buildBatchMessages({
    items: todo.map((i) => items[i]),
    to,
    persona: s.persona,
    extra,
    kind: scene,
    title,
  });
  let buffer = "";
  const sent = new Set();
  const emit = () => {
    for (const [n, text] of extractTagged(buffer)) {
      if (sent.has(n) || n < 1 || n > todo.length) continue;
      sent.add(n);
      const i = todo[n - 1];
      pageCache.set(keyOf(items[i]), text);
      if (pageCache.size > PAGE_CACHE_MAX) pageCache.delete(pageCache.keys().next().value);
      post({ type: "item", i, text });
    }
  };
  await chatAndRecord({
    s,
    messages,
    scene,
    signal,
    onDelta: (d) => {
      buffer += d;
      if (d.includes(">")) emit(); // 只在可能刚闭合一个标签时解析
    },
  });
  emit();
  post({ type: "done", missing: todo.filter((_, k) => !sent.has(k + 1)) });
}

// ───────────────────────── 翻译 ─────────────────────────

/**
 * 内容脚本 / 设置后台通过 port 发起翻译：
 *   → { type: "translate", text, to, mode, context, source }   source: "page"（默认）或 "playground"
 *   → { type: "batch", items, to, kind, title }   网页全文翻译 / 视频字幕，见 handleBatch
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

  port.onMessage.addListener(async (msg) => {
    if (msg.type === "batch") {
      try {
        await handleBatch(msg, post, controller.signal);
      } catch (err) {
        if (err.name !== "AbortError") post({ type: "error", message: err.message || String(err) });
      }
      return;
    }
    const { type, text, to, mode, context = "", source = "page" } = msg;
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
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "openOptions") {
    // 不用 openOptionsPage()：从网页里的悬浮球调用时偶尔没反应，直接开一个标签页更可靠
    const url = chrome.runtime.getURL("options.html" + (msg.page ? "#" + msg.page : ""));
    chrome.tabs
      .create({ url, ...(sender?.tab ? { windowId: sender.tab.windowId, index: sender.tab.index + 1 } : {}) })
      .then(() => sendResponse({ ok: true }))
      .catch(() => chrome.tabs.create({ url }).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, message: String(e) })));
    return true;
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
