// 在普通网页里模拟扩展用到的 chrome.* API，用来预览设置后台和快捷面板。
// 数据存在内存里；翻译请求不会调用 DeepSeek，而是返回「[目标语言/场景] 原文」。
(() => {
  const store = { sync: {}, local: {} };
  const changeListeners = [];
  const emit = (areaName, obj) => {
    const changes = Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, { newValue: v }]));
    changeListeners.forEach((fn) => fn(changes, areaName));
  };
  const area = (name) => ({
    get: async (defaults) => structuredClone({ ...defaults, ...store[name] }),
    set: async (obj) => {
      Object.assign(store[name], structuredClone(obj));
      emit(name, obj);
    },
  });

  window.__store = store;
  window.__opened = [];
  window.__requests = [];
  window.__seed = (areaName, obj) => Object.assign(store[areaName], obj);
  // 生成最近 30 天的示例用量（用真实的 addRecord 累加）
  window.__seedUsage = async () => {
    const { addRecord } = await import("../lib/usage.js");
    let days = {};
    let seed = 7;
    const rand = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    for (let i = 29; i >= 0; i--) {
      if (i % 9 === 3) continue; // 留几天空白
      const n = Math.round(rand() * 120);
      for (let j = 0; j < n; j++) {
        const date = new Date(Date.now() - i * 86400000);
        date.setHours(8 + Math.floor(rand() * 14));
        const scene = rand() < 0.7 ? "selection" : "input";
        if (rand() < 0.08) days = addRecord(days, { scene, localHit: true, date });
        else days = addRecord(days, { scene, model: "deepseek-flash", usage: { hit: 200, miss: 120 + Math.round(rand() * 200), out: 30 + Math.round(rand() * 150) }, date });
      }
    }
    store.local.usage = days;
  };

  window.chrome = {
    storage: { sync: area("sync"), local: area("local"), onChanged: { addListener: (fn) => changeListeners.push(fn) } },
    permissions: { request: async () => true },
    tabs: {
      create: ({ url }) => window.__opened.push(url),
      // 模拟当前标签页是一个英文网页，内容脚本会回复网页翻译的状态
      query: async () => [{ id: 1, url: "https://www.example.com/article" }],
      sendMessage: async (_id, msg) => {
        window.__pageActive ??= false;
        if (msg.type === "page:toggle") window.__pageActive = !window.__pageActive;
        window.__opened.push("page:" + msg.type);
        return { active: window.__pageActive, host: "www.example.com" };
      },
    },
    runtime: {
      getURL: (p) => "chrome-extension://mock/" + p,
      sendMessage: async () => ({ ok: true, text: "你好，你今天怎么样？" }),
      connect: () => {
        const msgL = [];
        let closed = false;
        return {
          onMessage: { addListener: (fn) => msgL.push(fn) },
          onDisconnect: { addListener: () => {} },
          disconnect: () => (closed = true),
          postMessage: (req) => {
            window.__requests.push(req);
            const send = (m) => !closed && msgL.forEach((fn) => fn(m));
            if (!store.local.apiKey) return setTimeout(() => send({ type: "error", needKey: true, message: "还没有填写 DeepSeek API Key" }), 50);
            const out = `[${req.to}/${req.mode}] ${req.text}`;
            const n = Math.ceil(out.length / 3);
            [0, 1, 2].forEach((i) => setTimeout(() => send({ type: "delta", text: out.slice(i * n, (i + 1) * n) }), 80 * (i + 1)));
            setTimeout(() => send({ type: "done", text: out }), 320);
          },
        };
      },
    },
  };
})();
