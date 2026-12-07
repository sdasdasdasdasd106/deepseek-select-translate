// 内容脚本：划词翻译 + 连按空格翻译输入框 + 网页全文翻译。
// 输入框识别与文本回填部分改写自 KISS Translator（https://github.com/fishjar/kiss-translator，GPL-3.0）。
(() => {
  if (window.__dstTranslatorLoaded) return;
  window.__dstTranslatorLoaded = true;

  // 与 lib/settings.js 保持一致（内容脚本不能用 import）
  const DEFAULTS = {
    selectionEnabled: true,
    selectionTarget: "zh-CN",
    selectionSecondary: "en",
    selectionAutoTranslate: false,
    selectionShortcut: true,
    selectionContext: true,
    inputEnabled: true,
    inputTarget: "en",
    inputTriggerCount: 3,
    inputTriggerInterval: 300,
    pageTarget: "zh-CN",
    pageDisplay: "bilingual",
    pageStyle: "plain",
    pageShortcut: true,
    pageAutoSites: "",
    ballEnabled: true,
    ballHiddenSites: "",
    subtitleEnabled: true,
    subtitleTarget: "zh-CN",
    subtitleDisplay: "bilingual",
    subtitleUseOfficial: true,
    subtitleFontScale: 100,
    subtitleTrColor: "#ffffff",
    subtitleSrcColor: "#e6e6e6",
    subtitleBgOpacity: 75,
    subtitleBold: false,
  };
  const LANG_LABELS = {
    "zh-CN": "简体中文", "zh-TW": "繁體中文", en: "English", ja: "日本語", ko: "한국어",
    fr: "Français", de: "Deutsch", es: "Español", ru: "Русский", pt: "Português",
    it: "Italiano", vi: "Tiếng Việt", th: "ไทย", ar: "العربية",
  };
  const MAX_SELECTION = 4000;

  let settings = { ...DEFAULTS };
  // 当前人设（只用来在界面上显示名字，提示词由后台拼）
  let personaState = { personas: [], activePersonaId: "" };
  const settingsListeners = []; // 设置变化时需要立即响应的功能（如网页翻译切换显示方式）
  let settingsReady = Promise.resolve();
  try {
    settingsReady = new Promise((resolve) =>
      chrome.storage.sync.get(DEFAULTS, (s) => {
        settings = { ...DEFAULTS, ...s };
        resolve();
      })
    );
    chrome.storage.local.get(personaState, (s) => (personaState = s));
    chrome.storage.onChanged.addListener((changes, area) => {
      for (const [k, { newValue }] of Object.entries(changes)) {
        if (area === "sync") settings[k] = newValue ?? DEFAULTS[k];
        else if (area === "local" && k in personaState) personaState[k] = newValue;
      }
      if (area === "sync") settingsListeners.forEach((fn) => fn(changes));
    });
  } catch {
    // 扩展上下文失效（扩展刚被重新加载），使用默认值
  }

  /** 当前场景生效的人设名字，没有就返回空字符串 */
  function personaLabel(mode) {
    const p = personaState.personas?.find((x) => x.id === personaState.activePersonaId);
    if (!p || !(mode === "input" ? p.useInInput : p.useInSelection)) return "";
    return p.name || "未命名";
  }

  // ───────────────────────── 与后台通信 ─────────────────────────

  /** 发起一次翻译。返回 { promise, cancel }，onDelta 收到流式片段。 */
  function requestTranslation({ text, to, mode, context = "", onDelta = () => {} }) {
    let port;
    let settled = false;
    const promise = new Promise((resolve, reject) => {
      try {
        port = chrome.runtime.connect({ name: "translate" });
      } catch {
        settled = true;
        reject(new Error("扩展已更新，请刷新页面后再用"));
        return;
      }
      port.onMessage.addListener((msg) => {
        if (settled) return;
        if (msg.type === "delta") onDelta(msg.text);
        else if (msg.type === "done") {
          settled = true;
          resolve(msg.text);
          port.disconnect();
        } else if (msg.type === "error") {
          settled = true;
          reject(Object.assign(new Error(msg.message), { needKey: msg.needKey }));
          port.disconnect();
        }
      });
      port.onDisconnect.addListener(() => {
        if (settled) return;
        settled = true;
        reject(new Error("与扩展的连接中断，请刷新页面后重试"));
      });
      port.postMessage({ type: "translate", text, to, mode, context });
    });
    const cancel = () => {
      if (settled) return;
      settled = true;
      try {
        port?.disconnect();
      } catch {}
    };
    return { promise, cancel };
  }

  function openOptions(page) {
    const stale = () => showPill("扩展刚更新过，请刷新这个网页后再打开设置");
    try {
      if (!chrome.runtime?.id) return stale();
      chrome.runtime.sendMessage({ type: "openOptions", page: typeof page === "string" ? page : "" }, (res) => {
        if (chrome.runtime.lastError) stale();
        else if (!res?.ok) showPill("打不开设置页，请点浏览器工具栏里的扩展图标进入设置", { error: true });
      });
    } catch {
      stale();
    }
  }

  // ───────────────────────── 语言判断 ─────────────────────────

  /** 文本主要是不是 lang 这种语言（只需粗略判断，用来决定翻译方向）。 */
  function looksLike(text, lang) {
    const count = (re) => (text.match(re) || []).length;
    const han = count(/[一-鿿]/g);
    const kana = count(/[぀-ヿ]/g);
    const hangul = count(/[가-힯]/g);
    const latin = count(/[A-Za-z]/g);
    const total = han + kana + hangul + latin || 1;
    if (lang.startsWith("zh")) return kana === 0 && han / total > 0.4;
    if (lang === "ja") return kana > 0;
    if (lang === "ko") return hangul / total > 0.4;
    if (lang === "en") return latin / total > 0.8;
    return false;
  }

  function selectionTargetFor(text) {
    const { selectionTarget, selectionSecondary } = settings;
    return looksLike(text, selectionTarget) ? selectionSecondary : selectionTarget;
  }

  // ───────────────────────── 界面根节点（Shadow DOM 隔离页面样式） ─────────────────────────

  const STYLE = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .layer { position: fixed; z-index: 2147483647; font: 14px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
    .icon {
      width: 28px; height: 28px; border-radius: 9px; border: 0;
      background: var(--grad); color: #fff; cursor: pointer; display: flex;
      align-items: center; justify-content: center; box-shadow: 0 4px 12px rgba(77, 107, 254, .4), inset 0 1px 0 rgba(255,255,255,.25);
      font-weight: 700; font-size: 13px; padding: 0; transition: transform .12s, box-shadow .15s;
    }
    .icon:hover { transform: translateY(-1px); box-shadow: 0 6px 16px rgba(77, 107, 254, .5), inset 0 1px 0 rgba(255,255,255,.25); }
    .panel {
      width: min(400px, calc(100vw - 16px)); max-height: min(420px, 70vh); display: flex; flex-direction: column;
      background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 14px;
      box-shadow: 0 2px 6px rgba(20, 28, 70, .06), 0 14px 40px rgba(20, 28, 70, .18); overflow: hidden;
      animation: pop .14s ease-out;
    }
    @keyframes pop { from { transform: translateY(4px) scale(.98); } }
    .head { display: flex; align-items: center; gap: 6px; padding: 7px 8px 7px 12px; border-bottom: 1px solid var(--line); font-size: 12px; color: var(--muted); background: var(--soft); }
    .head .title { flex: 1; display: flex; align-items: center; gap: 7px; min-width: 0; }
    .head .title::before {
      content: "译"; flex: none; width: 18px; height: 18px; border-radius: 6px; background: var(--grad); color: #fff;
      display: inline-grid; place-items: center; font-size: 11px; font-weight: 700;
    }
    .btn { border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: 12px; padding: 3px 8px; border-radius: 7px; font-family: inherit; }
    .btn:hover { background: var(--hover); color: var(--accent); }
    .body { padding: 12px 14px; overflow: auto; white-space: pre-wrap; word-break: break-word; line-height: 1.7; }
    .status { color: var(--muted); }
    .error { color: var(--err); }
    .link { color: var(--accent); cursor: pointer; text-decoration: underline; margin-left: 4px; }
    .toast {
      padding: 5px 12px; border-radius: 999px; background: var(--bg); color: var(--fg); border: 1px solid var(--line);
      box-shadow: 0 6px 20px rgba(20, 28, 70, .16); font-size: 12px; white-space: nowrap; max-width: 90vw; overflow: hidden; text-overflow: ellipsis;
    }
    .toast.error { color: var(--err); }
    .pill {
      right: 16px; bottom: 16px; display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px;
      background: var(--bg); color: var(--fg); border: 1px solid var(--line); box-shadow: 0 8px 24px rgba(20, 28, 70, .18);
      font-size: 12px; max-width: min(420px, calc(100vw - 32px));
    }
    .pill.error { color: var(--err); }
    .pill .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--line); border-top-color: var(--accent); animation: spin .8s linear infinite; flex: none; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .ball-wrap { right: 0; width: 44px; height: 40px; user-select: none; -webkit-user-select: none; }
    .ball {
      position: relative; width: 44px; height: 40px; padding: 0 0 0 2px; border: 0;
      border-radius: 20px 0 0 20px; background: var(--grad); color: #fff; box-shadow: 0 4px 14px rgba(77, 107, 254, .4), inset 0 1px 0 rgba(255,255,255,.25);
      cursor: pointer; display: flex; align-items: center; justify-content: center;
      font-family: inherit; font-size: 17px; font-weight: 700; line-height: 1; touch-action: none;
      opacity: .92; transition: opacity .15s, background .15s, box-shadow .15s;
    }
    .ball-wrap:hover .ball, .ball-wrap.open .ball, .ball:focus-visible, .ball.busy, .ball.dragging { opacity: 1; box-shadow: 0 4px 16px rgba(40, 70, 200, .45); }
    .ball:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    /* 已翻译：深一点的底色 + 左上角绿点 */
    .ball.on { background: var(--grad-strong); }
    .ball.on::after {
      content: ""; position: absolute; top: 5px; left: 8px; width: 8px; height: 8px; border-radius: 50%;
      background: #22c55e; box-shadow: 0 0 0 2px #fff;
    }
    .ball.dragging { cursor: grabbing; }
    .ball .ring {
      position: absolute; left: 7px; top: 4px; width: 32px; height: 32px; border-radius: 50%;
      border: 2px solid rgba(255, 255, 255, .35); border-top-color: #fff; animation: spin .8s linear infinite; display: none;
    }
    .ball.busy .ring { display: block; }
    .ball-menu {
      position: absolute; right: 52px; width: 212px; padding: 6px; display: flex; flex-direction: column; gap: 2px;
      background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 14px;
      box-shadow: 0 2px 6px rgba(20, 28, 70, .06), 0 14px 40px rgba(20, 28, 70, .18); font-size: 13px;
    }
    .ball-menu[hidden] { display: none; }
    .mi {
      display: flex; align-items: center; gap: 8px; width: 100%; border: 0; background: transparent; color: var(--fg);
      font: inherit; padding: 7px 9px; border-radius: 8px; cursor: pointer; text-align: left;
    }
    .mi:hover { background: var(--hover); }
    .ball-status:empty { display: none; }
    .mi.primary { background: var(--grad); color: #fff; box-shadow: 0 4px 12px rgba(77, 107, 254, .3); justify-content: space-between; font-weight: 600; }
    .mi.primary:hover { filter: brightness(1.08); }
    .mi kbd { font: inherit; font-size: 11px; font-weight: 400; opacity: .85; }
    .mi input { margin: 0; accent-color: var(--accent); flex: none; }
    .mi .site { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mi .site b { font-weight: 600; }
    .ball-status { color: var(--muted); font-size: 12px; padding: 2px 8px 0; }
    .seg { display: flex; gap: 2px; padding: 3px; margin: 4px 0 2px; background: var(--hover); border-radius: 9px; }
    .seg button {
      flex: 1; border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 12px;
      padding: 4px 0; border-radius: 7px; cursor: pointer;
    }
    .seg button.sel { background: var(--bg); color: var(--accent); box-shadow: 0 1px 2px rgba(0,0,0,.12); }
    .sep { height: 1px; background: var(--line); margin: 4px 0; }
    .foot { display: flex; gap: 2px; }
    .foot .mi { justify-content: center; color: var(--muted); font-size: 12px; padding: 5px 4px; }
    @media print { .ball-wrap { display: none !important; } }
    .root {
      --bg: #fff; --soft: #f7f8fc; --fg: #1a1d2e; --muted: #6b7186; --line: #e5e8f0; --hover: #eef1ff; --accent: #4d6bfe; --accent-strong: #3550e0; --err: #dc2626;
      --grad: linear-gradient(135deg, #4d6bfe 0%, #7b61ff 55%, #a855f7 100%);
      --grad-strong: linear-gradient(135deg, #3550e0 0%, #6346f0 55%, #9333ea 100%);
    }
    @media (prefers-color-scheme: dark) {
      .root { --bg: #161a24; --soft: #11141c; --fg: #e8ebf4; --muted: #9aa1b6; --line: #2a3040; --hover: rgba(125, 149, 255, .14); --accent: #8ea2ff; --accent-strong: #3550e0; --err: #f87171; }
    }
  `;

  let host = null;
  let root = null;
  function ui() {
    if (root && host.isConnected) return root;
    host = document.createElement("dst-translator-ui");
    host.setAttribute("data-kiss-ui", ""); // 让输入框识别逻辑跳过我们自己的界面
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>${STYLE}</style><div class="root"></div>`;
    root = shadow.querySelector(".root");
    document.documentElement.appendChild(host);
    return root;
  }
  const isOurs = (e) => !!host && e.composedPath().includes(host);

  function el(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }

  /** 把浮层放在锚点矩形下方（放不下就放上方），并限制在视口内。 */
  function placeNear(node, rect) {
    const m = 8;
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    let left = Math.min(Math.max(m, rect.left), window.innerWidth - w - m);
    let top = rect.bottom + m;
    if (top + h > window.innerHeight - m && rect.top - h - m > m) top = rect.top - h - m;
    top = Math.min(Math.max(m, top), window.innerHeight - h - m);
    node.style.left = left + "px";
    node.style.top = top + "px";
  }

  // ───────────────────────── 划词翻译 ─────────────────────────

  let iconEl = null;
  let panelEl = null;
  let panelJob = null;
  let panelObserver = null;
  let pendingText = "";

  function getSelectedText() {
    const active = getDeepActiveElement();
    let text = "";
    if (active && (active.nodeName === "TEXTAREA" || active.nodeName === "INPUT")) {
      try {
        text = active.value.substring(active.selectionStart, active.selectionEnd);
      } catch {}
    }
    if (!text) {
      const sel = window.getSelection();
      // 选中的是我们自己弹窗里的文字，不再翻译
      if (selectionInOurUI(sel)) return "";
      text = sel?.toString() || "";
    }
    return text.trim().slice(0, MAX_SELECTION);
  }

  /** 选区是否落在我们的 Shadow DOM 界面里（普通 Selection API 会把它重定向到 host 外面） */
  function selectionInOurUI(sel) {
    if (!host || !sel || sel.rangeCount === 0) return false;
    if (sel.getComposedRanges) {
      try {
        const [r] = sel.getComposedRanges({ shadowRoots: [host.shadowRoot] });
        if (r) return r.startContainer.getRootNode() === host.shadowRoot;
      } catch {}
    }
    const a = sel.anchorNode;
    return a === host || host.contains(a) || (a === host.parentNode && a.childNodes[sel.anchorOffset] === host);
  }

  const BLOCK_SELECTOR = "p,li,td,th,dd,dt,blockquote,h1,h2,h3,h4,h5,h6,pre,figcaption,caption,article,section,div";

  /** 选中文字所在的段落，作为上下文帮助模型判断多义词（长度由后台再截取） */
  function getSelectionContext(text) {
    if (!settings.selectionContext) return "";
    const active = getDeepActiveElement();
    if (active && (active.nodeName === "TEXTAREA" || active.nodeName === "INPUT")) {
      return (active.value || "").slice(0, 5000);
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return "";
    let node = sel.getRangeAt(0).commonAncestorContainer;
    if (node.nodeType !== 1) node = node.parentElement;
    let block = node?.closest?.(BLOCK_SELECTOR);
    // 段落太短（比如选中的就是整段）就往上再找一层
    for (let i = 0; i < 2 && block && (block.innerText || "").length < text.length + 30; i++) {
      block = block.parentElement?.closest(BLOCK_SELECTOR);
    }
    const ctx = (block?.innerText || node?.innerText || "").trim();
    // 整个页面级别的大容器没有参考价值，退回到最近的元素
    return (ctx.length > 5000 ? node?.innerText || "" : ctx).slice(0, 5000);
  }

  function selectionRect(fallback) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r.width || r.height) return r;
    }
    const active = getDeepActiveElement();
    if (active && active !== document.body) return active.getBoundingClientRect();
    return fallback;
  }

  function hideIcon() {
    iconEl?.remove();
    iconEl = null;
  }

  function hidePanel() {
    panelJob?.cancel();
    panelJob = null;
    panelObserver?.disconnect();
    panelObserver = null;
    panelEl?.remove();
    panelEl = null;
  }

  function showIcon(x, y, text) {
    hideIcon();
    pendingText = text;
    iconEl = el("button", "layer icon", "译");
    iconEl.title = "翻译选中文字";
    // mousedown 阻止默认行为，点击图标时不会丢失页面上的选区
    iconEl.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    iconEl.addEventListener("click", (e) => {
      e.stopPropagation();
      const anchor = selectionRect({ left: x, right: x, top: y, bottom: y });
      hideIcon();
      openPanel(pendingText, anchor);
    });
    ui().appendChild(iconEl);
    placeNear(iconEl, { left: x + 6, right: x + 6, top: y, bottom: y + 4 });
  }

  function openPanel(text, anchorRect) {
    hidePanel();
    const to = selectionTargetFor(text);
    const context = getSelectionContext(text);

    panelEl = el("div", "layer panel");
    const head = el("div", "head");
    const who = personaLabel("selection");
    const title = el("span", "title", `${who ? `人设：${who} · ` : "DeepSeek "}→ ${LANG_LABELS[to] || to}`);
    const copyBtn = el("button", "btn", "复制");
    const closeBtn = el("button", "btn", "关闭");
    head.append(title, copyBtn, closeBtn);
    const body = el("div", "body");
    const status = el("span", "status", "翻译中…");
    body.appendChild(status);
    panelEl.append(head, body);
    ui().appendChild(panelEl);
    placeNear(panelEl, anchorRect);

    // 内容变多时重新定位，避免超出屏幕
    panelObserver = new ResizeObserver(() => panelEl && placeNear(panelEl, anchorRect));
    panelObserver.observe(panelEl);

    closeBtn.addEventListener("click", hidePanel);
    copyBtn.addEventListener("click", async () => {
      const out = body.dataset.result || "";
      if (!out) return;
      try {
        await navigator.clipboard.writeText(out);
        copyBtn.textContent = "已复制";
      } catch {
        copyBtn.textContent = "复制失败";
      }
      setTimeout(() => (copyBtn.textContent = "复制"), 1200);
    });

    let shown = "";
    const thisPanel = panelEl;
    panelJob = requestTranslation({
      text,
      to,
      mode: "selection",
      context,
      onDelta: (d) => {
        if (thisPanel !== panelEl) return;
        shown += d;
        body.textContent = shown;
      },
    });
    panelJob.promise
      .then((full) => {
        if (thisPanel !== panelEl) return;
        body.textContent = full.trim();
        body.dataset.result = full.trim();
      })
      .catch((err) => {
        if (thisPanel !== panelEl) return;
        body.textContent = "";
        body.appendChild(el("span", "error", err.message));
        if (err.needKey) {
          const link = el("span", "link", "去设置");
          link.addEventListener("click", openOptions);
          body.appendChild(link);
        }
      });
  }

  document.addEventListener(
    "mouseup",
    (e) => {
      if (!settings.selectionEnabled || e.button !== 0 || isOurs(e)) return;
      const { clientX: x, clientY: y } = e;
      // 等浏览器更新完选区再读取
      setTimeout(() => {
        if (panelEl) return; // 弹窗刚被快捷键打开
        const text = getSelectedText();
        if (!text) return hideIcon();
        if (settings.selectionAutoTranslate) {
          openPanel(text, selectionRect({ left: x, right: x, top: y, bottom: y }));
        } else {
          showIcon(x, y, text);
        }
      }, 10);
    },
    true
  );

  document.addEventListener(
    "mousedown",
    (e) => {
      if (isOurs(e)) return;
      hideIcon();
      hidePanel();
    },
    true
  );

  window.addEventListener("scroll", hideIcon, true);

  // ───────────────────────── 输入框翻译（改写自 KISS Translator） ─────────────────────────

  /** 递归找到 Shadow DOM 深处真正获得焦点的元素 */
  function getDeepActiveElement() {
    let element = document.activeElement;
    while (element && element.shadowRoot && element.shadowRoot.activeElement) {
      element = element.shadowRoot.activeElement;
    }
    return element;
  }

  const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel"]);

  /** 是否为可编辑区域：input / textarea / contenteditable */
  function isEditableTarget(node) {
    if (!node) return false;
    for (let cur = node; cur; cur = cur.parentNode || cur.host) {
      if (cur.hasAttribute?.("data-kiss-ui")) return false;
    }
    if (node.disabled || node.readOnly) return false;
    const name = node.nodeName?.toUpperCase();
    if (name === "INPUT") return TEXT_INPUT_TYPES.has(node.type);
    if (name === "TEXTAREA") return true;
    return node.isContentEditable || node.getAttribute?.("contenteditable") === "true";
  }

  function getNodeText(node) {
    const name = node.nodeName?.toUpperCase();
    if (name === "INPUT" || name === "TEXTAREA") return node.value || "";
    return node.innerText || node.textContent || "";
  }

  /** React 等框架重写了 value setter，需要调用原型链上的原生 setter */
  function setNativeValue(element, value) {
    const own = Object.getOwnPropertyDescriptor(element, "value")?.set;
    const proto = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set;
    if (proto && own !== proto) proto.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const checkSuccess = (node, target) => getNodeText(node).includes(target.trim());

  /** 把译文写回输入框：富文本先试粘贴事件，再试 insertText（可 Ctrl/Cmd+Z 撤销），最后直接赋值 */
  async function smartReplaceText(node, newText) {
    node.focus();
    await sleep(10);
    const isRich = node.isContentEditable || node.getAttribute?.("contenteditable") === "true";

    if (typeof node.select === "function") node.select();
    else {
      try {
        document.execCommand("selectAll", false, null);
      } catch {
        const sel = window.getSelection();
        sel.removeAllRanges();
        const range = document.createRange();
        range.selectNodeContents(node);
        sel.addRange(range);
      }
    }
    await sleep(50);

    if (isRich) {
      try {
        const dt = new DataTransfer();
        dt.setData("text/plain", newText);
        node.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true, composed: true })
        );
        await sleep(100);
        if (checkSuccess(node, newText)) return true;
      } catch {}
    }

    try {
      if (document.execCommand("insertText", false, newText)) {
        await sleep(20);
        if (checkSuccess(node, newText)) return true;
      }
    } catch {}

    if (node.nodeName === "INPUT" || node.nodeName === "TEXTAREA") {
      setNativeValue(node, newText);
      return true;
    }
    return false;
  }

  let toastEl = null;
  let toastTimer = null;
  function showToast(node, message, { error = false, needKey = false, sticky = false } = {}) {
    hideToast();
    toastEl = el("div", "layer toast" + (error ? " error" : ""), message);
    if (needKey) {
      const link = el("span", "link", "去设置");
      link.addEventListener("mousedown", (e) => e.preventDefault());
      link.addEventListener("click", openOptions);
      toastEl.appendChild(link);
    }
    ui().appendChild(toastEl);
    const r = node.getBoundingClientRect();
    // 放在输入框上方右侧
    const w = toastEl.offsetWidth;
    const h = toastEl.offsetHeight;
    toastEl.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + "px";
    toastEl.style.top = Math.max(8, r.top - h - 6) + "px";
    if (!sticky) toastTimer = setTimeout(hideToast, error ? 5000 : 1500);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    toastEl?.remove();
    toastEl = null;
  }

  let inputJob = null;

  async function translateInput(node) {
    if (inputJob) return;
    const text = getNodeText(node).replace(/[\s 　]+$/, "");
    if (!text.trim()) return;

    const to = settings.inputTarget;
    const who = personaLabel("input");
    showToast(node, `${who ? `以「${who}」` : ""}翻译成 ${LANG_LABELS[to] || to} 中…（Esc 取消）`, { sticky: true });
    inputJob = requestTranslation({ text, to, mode: "input" });
    try {
      const result = (await inputJob.promise).trim();
      // 等待期间焦点离开了这个输入框，就不再改动它
      if (getDeepActiveElement() !== node) return hideToast();
      if (!result || result === text.trim()) return hideToast();
      const ok = await smartReplaceText(node, result);
      if (ok) hideToast();
      else showToast(node, "这个输入框不支持自动替换，译文已复制到剪贴板", { error: true });
      if (!ok) navigator.clipboard.writeText(result).catch(() => {});
    } catch (err) {
      if (inputJob) showToast(node, err.message, { error: true, needKey: err.needKey });
    } finally {
      inputJob = null;
    }
  }

  let spaceCount = 0;
  let lastSpaceAt = 0;

  window.addEventListener(
    "keydown",
    (e) => {
      // Esc：取消正在进行的输入框翻译 / 关闭划词弹窗
      if (e.key === "Escape") {
        if (inputJob) {
          const job = inputJob;
          inputJob = null;
          job.cancel();
          hideToast();
        }
        hideIcon();
        hidePanel();
        return;
      }

      // Alt/Option + S：翻译当前选中文字
      if (settings.selectionEnabled && settings.selectionShortcut && e.altKey && e.code === "KeyS" && !e.ctrlKey && !e.metaKey) {
        const text = getSelectedText();
        if (text) {
          e.preventDefault();
          e.stopPropagation();
          hideIcon();
          const r = selectionRect({ left: 100, right: 100, top: 100, bottom: 100 });
          openPanel(text, r);
          return;
        }
      }

      if (!settings.inputEnabled) return;
      if (e.code !== "Space") {
        spaceCount = 0;
        return;
      }
      // 输入法组字时按空格是选词，不算；按住不放的连发也不算
      if (e.isComposing || e.keyCode === 229 || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) {
        spaceCount = 0;
        return;
      }
      const node = getDeepActiveElement();
      if (!isEditableTarget(node)) {
        spaceCount = 0;
        return;
      }
      const now = performance.now();
      spaceCount = now - lastSpaceAt <= settings.inputTriggerInterval ? spaceCount + 1 : 1;
      lastSpaceAt = now;
      if (spaceCount >= settings.inputTriggerCount) {
        spaceCount = 0;
        e.preventDefault(); // 最后一下空格不输入
        translateInput(node);
      }
    },
    true
  );
  // ───────────────────────── 网页全文翻译 ─────────────────────────
  // 思路：找出页面上的「段落」（离文字最近的块级元素），进入视口附近才排队翻译；
  // 每批最多 15 段合成一次请求，译文逐段回来就插到段落末尾（双语对照）或替换显示（仅译文）。

  const IS_TOP = window === window.top; // 只翻译顶层页面，避免和 iframe 各翻各的
  const SKIP_SELECTOR = [
    "script", "style", "noscript", "template", "code", "pre", "kbd", "samp", "var",
    "textarea", "input", "select", "option", "button", "svg", "math", "canvas", "iframe", "object",
    "[contenteditable='']", "[contenteditable='true']", ".notranslate", "[translate='no']",
    "dst-translator-ui", "dst-trans",
  ].join(",");
  const INLINE_TAGS = new Set([
    "a", "abbr", "b", "bdi", "bdo", "br", "cite", "data", "dfn", "em", "font", "i", "img", "ins", "del",
    "label", "mark", "q", "s", "small", "span", "strong", "sub", "sup", "time", "u", "wbr", "tt", "big",
  ]);
  const BATCH_MAX_ITEMS = 15;
  const BATCH_MAX_CHARS = 3000;
  const MAX_INFLIGHT = 4;

  const page = {
    active: false,
    blocks: new Set(), // 已登记的段落（还原时用）
    records: new WeakMap(), // 段落 → { source, el, state, inline, attempts }
    queue: [], // 等待翻译的段落
    inflight: 0,
    jobs: new Set(), // 进行中的请求，还原时取消
    io: null,
    mo: null,
    flushTimer: null,
    stopped: false, // 出错（如没填 Key）后停止继续发请求
    done: 0,
    total: 0,
  };

  const inlineCache = new WeakMap();
  /** 元素是否是行内元素（行内元素里的文字属于外层的段落） */
  function isInlineEl(el) {
    if (inlineCache.has(el)) return inlineCache.get(el);
    const tag = el.localName;
    let inline = false;
    if (INLINE_TAGS.has(tag) || tag.includes("-")) {
      const d = getComputedStyle(el).display;
      inline = d.startsWith("inline") || d === "contents";
    }
    inlineCache.set(el, inline);
    return inline;
  }

  /** 文字所属的段落：往上找第一个不是行内元素的祖先 */
  function blockOf(el) {
    while (el && el !== document.body && el !== document.documentElement) {
      if (!isInlineEl(el)) return el;
      el = el.parentElement;
    }
    return null;
  }

  const normalize = (t) => t.replace(/\s+/g, " ").trim();

  /** 段落文字是否值得翻译 */
  function shouldTranslate(text) {
    if (text.length < 2 || text.length > 5000) return false;
    if (!/\p{L}/u.test(text)) return false; // 纯数字、符号
    if (/^(https?:\/\/|www\.)\S+$/i.test(text)) return false; // 纯网址
    if (/^[\w.+-]+@[\w-]+\.[\w.]+$/.test(text)) return false; // 纯邮箱
    return !looksLike(text, settings.pageTarget); // 本来就是目标语言
  }

  /** 文字节点所在的「小块」：链接或 inline-block 元素（如导航栏里挨着的几个链接） */
  function segmentOf(n, b) {
    for (let e = n.parentElement; e && e !== b; e = e.parentElement) {
      if (e.localName === "a" || getComputedStyle(e).display.startsWith("inline-")) return e;
    }
    return b;
  }
  /** 拼接段落文字：相邻文字分属不同链接/小块、交界处两边都是字母数字时补一个空格，避免 "HomeBlog" 粘在一起 */
  function joinNodes(b, nodes) {
    let out = "";
    let prevSeg = null;
    for (const n of nodes) {
      const seg = segmentOf(n, b);
      const v = n.nodeValue;
      if (seg !== prevSeg && /[\p{L}\p{N}]$/u.test(out) && /^[\p{L}\p{N}]/u.test(v)) out += " ";
      out += v;
      prevSeg = seg;
    }
    return out;
  }

  /** 扫描一块区域，登记新段落；已登记但文字变了的段落重新翻译 */
  function scan(rootEl) {
    if (!rootEl || !rootEl.isConnected) return;
    if (rootEl.nodeType !== 1) rootEl = rootEl.parentElement;
    if (rootEl && isInlineEl(rootEl)) rootEl = blockOf(rootEl); // 从段落开始扫，才能拿到完整的段落文字
    if (!rootEl || rootEl.closest(SKIP_SELECTOR)) return;

    const owned = new Map(); // 段落 → 属于它的文字节点
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.nodeValue.trim() && !n.parentElement?.closest(SKIP_SELECTOR) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const b = blockOf(n.parentElement);
      if (!b) continue;
      if (!owned.has(b)) owned.set(b, []);
      owned.get(b).push(n);
    }

    // 里面还套着其他段落的「混合块」：只取它自己的文字
    const mixed = new Set();
    for (const b of owned.keys()) {
      for (let a = b.parentElement; a && a !== document.body; a = a.parentElement) {
        if (owned.has(a)) mixed.add(a);
      }
    }

    for (const [b, nodes] of owned) {
      // 只拼接属于这个段落的文字节点（不含我们插入的译文），这样插入译文后段落「原文」不会变
      const text = normalize(joinNodes(b, nodes));
      if (mixed.has(b) && text.length < 20) continue;
      const rec = page.records.get(b);
      if (rec) {
        if (rec.source === text) continue;
        resetBlock(b); // 网页自己改了这段文字（如动态刷新），重新翻译
      }
      if (!shouldTranslate(text)) continue;
      // 译文插在这段最后一个文字节点后面（混合块里不能插到子段落后面去）
      let anchor = nodes.at(-1);
      while (anchor.parentNode !== b) anchor = anchor.parentNode;
      page.records.set(b, {
        source: text,
        el: null,
        state: "waiting",
        inline: text.length <= 25,
        mixed: mixed.has(b),
        anchor,
        attempts: 0,
      });
      page.blocks.add(b);
      page.io.observe(b);
    }
  }

  function resetBlock(b) {
    const rec = page.records.get(b);
    if (rec?.el) rec.el.remove();
    unhide(b);
    page.records.delete(b);
    page.io?.unobserve(b);
  }

  // ── 译文元素与样式 ──

  const PAGE_CSS = `
    dst-trans { display: block; margin: .3em 0 .1em; }
    dst-trans[data-inline] { display: inline; margin: 0 0 0 .45em; }
    dst-trans.dst-loading { opacity: .45; }
    dst-trans.dst-failed { opacity: .7; cursor: pointer; text-decoration: underline dotted; }
    dst-trans.dst-s-gray { opacity: .7; }
    dst-trans.dst-s-underline { text-decoration: underline dashed; text-decoration-thickness: 1px; text-underline-offset: .25em; }
    dst-trans.dst-s-highlight { background: rgba(255, 214, 0, .28); border-radius: 2px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    .dst-only { font-size: 0 !important; }
    .dst-only > :not(dst-trans, img, picture) { display: none !important; }
    .dst-only > dst-trans { display: inline !important; margin: 0 !important; font-size: var(--dst-fs); line-height: var(--dst-lh); }
    .dst-only::marker { font-size: var(--dst-fs); }
  `;
  function ensurePageStyle() {
    if (document.getElementById("dst-page-style")) return;
    const st = document.createElement("style");
    st.id = "dst-page-style";
    st.textContent = PAGE_CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  /** 按当前设置（样式、双语/仅译文）装饰一个段落的译文 */
  function applyLook(b, rec) {
    const el = rec.el;
    if (!el) return;
    el.className = el.className.replace(/\bdst-s-\w+/g, "").trim();
    if (settings.pageStyle !== "plain") el.classList.add(`dst-s-${settings.pageStyle}`);
    // 混合块里还有别的段落，隐藏原文会连它们一起藏掉，所以始终双语显示
    const only = settings.pageDisplay === "translationOnly" && rec.state === "done" && !rec.mixed;
    if (only && !b.classList.contains("dst-only")) {
      // 父元素字号设为 0 来隐藏原文里的裸文字，所以译文（和列表的圆点）要带上原来的字号和行高
      const cs = getComputedStyle(b);
      b.style.setProperty("--dst-fs", cs.fontSize);
      b.style.setProperty("--dst-lh", cs.lineHeight);
      b.classList.add("dst-only");
    } else if (!only && b.classList.contains("dst-only")) {
      unhide(b);
    }
  }
  function unhide(b) {
    b.classList.remove("dst-only");
    b.style.removeProperty("--dst-fs");
    b.style.removeProperty("--dst-lh");
    if (b.getAttribute("style") === "") b.removeAttribute("style"); // 还原时不留下空的 style 属性
  }

  function placeholder(b, rec) {
    if (!rec.el) {
      rec.el = document.createElement("dst-trans");
      rec.el.className = "notranslate";
      rec.el.setAttribute("translate", "no");
      if (rec.inline) rec.el.setAttribute("data-inline", "");
      if (rec.anchor?.parentNode === b) rec.anchor.after(rec.el);
      else b.appendChild(rec.el);
    }
    rec.el.classList.add("dst-loading");
    rec.el.classList.remove("dst-failed");
    rec.el.textContent = "⋯";
    applyLook(b, rec);
  }

  function renderDone(b, text) {
    const rec = page.records.get(b);
    if (!rec || !rec.el) return;
    if (!text || normalize(text) === rec.source) {
      // 不需要翻译（模型原样返回）
      rec.el.remove();
      rec.el = null;
      rec.state = "skipped";
    } else {
      rec.el.textContent = text;
      rec.el.classList.remove("dst-loading", "dst-failed");
      rec.state = "done";
      applyLook(b, rec);
    }
    page.done++;
    updatePill();
  }

  function renderFailed(b) {
    const rec = page.records.get(b);
    if (!rec || !rec.el) return;
    rec.state = "failed";
    rec.el.classList.remove("dst-loading");
    rec.el.classList.add("dst-failed");
    rec.el.textContent = "⚠ 翻译失败，点击重试";
    rec.el.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      rec.el.onclick = null;
      page.stopped = false; // 比如刚填好 Key，点重试就恢复发送
      enqueue(b);
    };
    page.done++;
    updatePill();
  }

  // ── 排队与分批请求 ──

  function enqueue(b) {
    const rec = page.records.get(b);
    if (!rec || !page.active) return;
    rec.state = "queued";
    placeholder(b, rec);
    page.queue.push(b);
    page.total++;
    updatePill();
    scheduleFlush();
  }

  function scheduleFlush() {
    if (page.flushTimer) return;
    page.flushTimer = setTimeout(() => {
      page.flushTimer = null;
      flush();
    }, 60);
  }

  function flush() {
    while (page.active && !page.stopped && page.inflight < MAX_INFLIGHT && page.queue.length) {
      const batch = [];
      let chars = 0;
      while (page.queue.length && batch.length < BATCH_MAX_ITEMS) {
        const b = page.queue[0];
        const rec = page.records.get(b);
        if (!rec || !b.isConnected) {
          page.queue.shift();
          page.done++;
          continue;
        }
        if (batch.length && chars + rec.source.length > BATCH_MAX_CHARS) break;
        page.queue.shift();
        batch.push(b);
        chars += rec.source.length;
      }
      if (batch.length) sendBatch(batch);
    }
  }

  function sendBatch(batch) {
    let port;
    try {
      port = chrome.runtime.connect({ name: "translate" });
    } catch {
      return stopWithError("扩展已更新，请刷新页面后再用");
    }
    page.inflight++;
    page.jobs.add(port);
    const got = new Set();
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      page.inflight--;
      page.jobs.delete(port);
      try {
        port.disconnect();
      } catch {}
      if (page.active) flush();
      updatePill();
    };
    port.onMessage.addListener((msg) => {
      if (!page.active) return;
      if (msg.type === "item") {
        got.add(msg.i);
        renderDone(batch[msg.i], msg.text);
      } else if (msg.type === "done") {
        // 模型漏掉的段落：单独重试一次，还不行就标记失败
        for (const i of msg.missing || []) {
          const b = batch[i];
          const rec = page.records.get(b);
          if (!rec) continue;
          if (rec.attempts++ < 1) {
            page.done++;
            enqueue(b);
          } else renderFailed(b);
        }
        finish();
      } else if (msg.type === "error") {
        batch.forEach((b, i) => !got.has(i) && renderFailed(b));
        finish();
        if (msg.needKey) stopWithError(msg.message, true);
        else showPill(`部分段落翻译失败：${msg.message}`, { error: true });
      }
    });
    port.onDisconnect.addListener(() => {
      if (finished) return;
      batch.forEach((b, i) => !got.has(i) && page.records.get(b)?.state === "queued" && renderFailed(b));
      finish();
    });
    port.postMessage({ type: "batch", items: batch.map((b) => page.records.get(b).source), to: settings.pageTarget });
  }

  function stopWithError(message, needKey = false) {
    page.stopped = true;
    for (const b of page.queue) renderFailed(b);
    page.queue = [];
    showPill(message, { error: true, needKey });
  }

  // ── 右下角进度提示 ──

  let pillEl = null;
  let pillTimer = null;
  function showPill(text, { error = false, needKey = false, spin = false, sticky = false } = {}) {
    clearTimeout(pillTimer);
    if (!pillEl) {
      pillEl = el("div", "layer pill");
      ui().appendChild(pillEl);
    }
    pillEl.className = "layer pill" + (error ? " error" : "");
    pillEl.textContent = "";
    if (spin) pillEl.appendChild(el("span", "spin"));
    pillEl.appendChild(el("span", "", text));
    if (needKey) {
      const link = el("span", "link", "去设置");
      link.addEventListener("click", openOptions);
      pillEl.appendChild(link);
    }
    if (!sticky && !spin) pillTimer = setTimeout(hidePill, error ? 6000 : 1500);
  }
  function hidePill() {
    clearTimeout(pillTimer);
    pillEl?.remove();
    pillEl = null;
  }
  function updatePill() {
    updateBall();
    if (!page.active || page.stopped || ballEl) return; // 有悬浮球时进度显示在悬浮球上
    if (page.inflight || page.queue.length) {
      showPill(`网页翻译中 ${Math.min(page.done, page.total)}/${page.total}`, { spin: true });
    } else if (pillEl && !pillEl.classList.contains("error")) {
      showPill(`已翻译 ${page.done} 段`);
    }
  }

  // ── 开始 / 还原 ──

  function startPage() {
    if (page.active || !IS_TOP || !document.body) return;
    Object.assign(page, { active: true, stopped: false, queue: [], done: 0, total: 0 });
    ensurePageStyle();
    page.io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          page.io.unobserve(e.target);
          if (page.records.get(e.target)?.state === "waiting") enqueue(e.target);
        }
      },
      { rootMargin: "600px 0px 600px 0px" } // 提前一屏开始翻译，滚动时基本看不到等待
    );
    scan(document.body);

    // 跟进网页动态加载/修改的内容
    let pending = new Set();
    let timer = null;
    page.mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        if (!t || t.closest("dst-trans, dst-translator-ui")) continue;
        if (m.type === "childList") {
          const ours = [...m.addedNodes, ...m.removedNodes].every((n) => n.localName === "dst-trans");
          if (ours && (m.addedNodes.length || m.removedNodes.length)) continue;
          m.addedNodes.forEach((n) => {
            if (n.nodeType === 1) pending.add(isInlineEl(n) ? blockOf(n) : n);
            else if (n.nodeType === 3 && n.parentElement) pending.add(blockOf(n.parentElement));
          });
        }
        pending.add(blockOf(t) || t);
      }
      if (!timer)
        timer = setTimeout(() => {
          timer = null;
          const roots = pending;
          pending = new Set();
          if (!page.active) return;
          for (const b of page.blocks) if (!b.isConnected) (page.blocks.delete(b), page.records.delete(b));
          roots.forEach((r) => scan(r));
        }, 400);
    });
    page.mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    updatePill();
    if (!page.total && !ballEl) showPill("网页翻译已开启，滚动时自动翻译");
  }

  function restorePage() {
    if (!page.active) return;
    page.active = false;
    page.io?.disconnect();
    page.mo?.disconnect();
    clearTimeout(page.flushTimer);
    page.flushTimer = null;
    for (const port of page.jobs) {
      try {
        port.disconnect();
      } catch {}
    }
    page.jobs.clear();
    page.inflight = 0;
    page.queue = [];
    for (const b of page.blocks) resetBlock(b);
    page.blocks.clear();
    updateBall();
    if (ballEl) hidePill();
    else showPill("已显示原文");
  }

  const togglePage = () => (page.active ? restorePage() : startPage());

  // 设置变化：显示方式、样式立即生效；目标语言变了就重新翻译
  settingsListeners.push((changes) => {
    if (changes.ballEnabled || changes.ballHiddenSites) syncBall();
    if (ballMenu && !ballMenu.hidden && (changes.pageDisplay || changes.pageAutoSites)) renderMenu();
    if (!page.active) return;
    if (changes.pageTarget) {
      restorePage();
      startPage();
      return;
    }
    if (changes.pageDisplay || changes.pageStyle) {
      for (const b of page.blocks) {
        const rec = page.records.get(b);
        if (rec) applyLook(b, rec);
      }
    }
  });

  if (IS_TOP) {
    // 快捷面板发来的指令
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === "page:state") {
        sendResponse({ active: page.active, host: location.hostname });
      } else if (msg?.type === "page:toggle") {
        togglePage();
        sendResponse({ active: page.active, host: location.hostname });
      }
    });

    // 自动翻译的网站
    settingsReady.then(() => {
      if (siteMatches(settings.pageAutoSites)) startPage();
      syncBall();
    });

    // Alt/Option + A：翻译 / 还原当前网页
    window.addEventListener(
      "keydown",
      (e) => {
        if (!settings.pageShortcut || !e.altKey || e.code !== "KeyA" || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (isEditableTarget(getDeepActiveElement())) return; // 在输入框里不抢快捷键
        e.preventDefault();
        e.stopPropagation();
        togglePage();
      },
      true
    );
  }

  // ───────────────────────── 悬浮球 ─────────────────────────
  // 网页右侧的小按钮：点一下翻译 / 还原；鼠标移上去展开菜单；按住可以上下拖动换位置。

  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  const SHORTCUT_LABEL = IS_MAC ? "⌥A" : "Alt+A";
  const BALL_H = 40;

  let ballWrap = null;
  let ballEl = null;
  let ballMenu = null;
  let ballStatus = null;
  let ballTop = 0.62; // 球心在视口高度上的比例，存在 chrome.storage.local
  let menuOpenTimer = null;
  let menuCloseTimer = null;
  let justDragged = false;

  /** 把「每行一个域名」的设置拆成列表（去掉协议、路径和 www.） */
  const siteList = (str) =>
    (str || "")
      .split(/[\s,]+/)
      .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, ""))
      .filter(Boolean);
  const currentSite = () => location.hostname.toLowerCase().replace(/^www\./, "");
  /** 当前网站是否在列表里（包括子域名） */
  function siteMatches(str) {
    const h = location.hostname.toLowerCase();
    return siteList(str).some((s) => h === s || h.endsWith("." + s));
  }
  /** 把当前网站加进 / 移出某个域名列表设置 */
  function setSiteInList(key, include) {
    const site = currentSite();
    const list = siteList(settings[key]).filter((s) => s !== site);
    if (include) list.push(site);
    settings[key] = list.join("\n");
    try {
      chrome.storage.sync.set({ [key]: settings[key] });
    } catch {}
  }

  const ballWanted = () =>
    IS_TOP && !!document.body && settings.ballEnabled && !siteMatches(settings.ballHiddenSites) && !document.fullscreenElement;

  /** 按设置显示或移除悬浮球 */
  function syncBall() {
    if (!ballWanted()) {
      ballWrap?.remove();
      ballWrap = ballEl = ballMenu = ballStatus = null;
      return;
    }
    if (!ballWrap || !ballWrap.isConnected || !root?.contains(ballWrap)) buildBall();
    updateBall();
  }

  function placeBall() {
    if (!ballWrap) return;
    const max = window.innerHeight - BALL_H - 8;
    const top = Math.min(Math.max(8, ballTop * window.innerHeight - BALL_H / 2), Math.max(8, max));
    ballWrap.style.top = top + "px";
  }

  function buildBall() {
    ballWrap = el("div", "layer ball-wrap");
    ballMenu = el("div", "ball-menu");
    ballMenu.hidden = true;
    ballEl = el("button", "ball");
    ballEl.type = "button";
    ballEl.append(el("span", "ring"), el("span", "", "译"));
    ballWrap.append(ballMenu, ballEl);
    ui().appendChild(ballWrap);
    placeBall();

    // 点击：翻译 / 还原（键盘 Enter、空格也会触发 click）
    ballEl.addEventListener("click", () => {
      if (justDragged) return (justDragged = false);
      togglePage();
      if (!ballMenu.hidden) renderMenu();
    });

    // 上下拖动
    let drag = null;
    ballEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      drag = { y: e.clientY, top: ballWrap.offsetTop, moved: false };
      try {
        ballEl.setPointerCapture(e.pointerId);
      } catch {}
    });
    ballEl.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dy) < 5) return;
      drag.moved = true;
      ballEl.classList.add("dragging");
      closeMenu();
      ballTop = (drag.top + dy + BALL_H / 2) / window.innerHeight;
      placeBall();
    });
    const endDrag = () => {
      if (!drag) return;
      if (drag.moved) {
        justDragged = true; // 松手时浏览器还会发一次 click，忽略它
        setTimeout(() => (justDragged = false), 0);
        ballTop = Math.min(Math.max(ballTop, 0), 1);
        try {
          chrome.storage.local.set({ ballTop });
        } catch {}
      }
      drag = null;
      ballEl.classList.remove("dragging");
    };
    ballEl.addEventListener("pointerup", endDrag);
    ballEl.addEventListener("pointercancel", endDrag);

    // 悬停展开菜单（稍微延迟，鼠标只是路过页面右边缘时不弹出）
    ballWrap.addEventListener("mouseenter", () => {
      clearTimeout(menuCloseTimer);
      if (ballMenu.hidden) menuOpenTimer = setTimeout(openMenu, 200);
    });
    ballWrap.addEventListener("mouseleave", () => {
      clearTimeout(menuOpenTimer);
      menuCloseTimer = setTimeout(closeMenu, 300);
    });
    // 键盘：Tab 到悬浮球上也能打开菜单
    ballWrap.addEventListener("focusin", () => {
      clearTimeout(menuCloseTimer);
      openMenu();
    });
    ballWrap.addEventListener("focusout", (e) => {
      if (!ballWrap.contains(e.relatedTarget)) menuCloseTimer = setTimeout(closeMenu, 150);
    });
    ballWrap.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeMenu();
        ballEl.blur();
      }
    });
  }

  function openMenu() {
    if (!ballMenu || ballEl.classList.contains("dragging")) return;
    renderMenu();
    ballMenu.hidden = false;
    ballWrap.classList.add("open");
    // 菜单与球竖直居中，但不超出视口
    const h = ballMenu.offsetHeight;
    const wrapTop = ballWrap.offsetTop;
    const want = wrapTop + BALL_H / 2 - h / 2;
    const top = Math.min(Math.max(8, want), window.innerHeight - h - 8);
    ballMenu.style.top = top - wrapTop + "px";
  }

  function closeMenu() {
    clearTimeout(menuOpenTimer);
    if (!ballMenu) return;
    ballMenu.hidden = true;
    ballWrap.classList.remove("open");
  }

  function menuItem(cls, label, onClick) {
    const b = el("button", cls, label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  function renderMenu() {
    if (!ballMenu) return;
    ballMenu.textContent = "";

    const main = menuItem("mi primary", "", () => {
      togglePage();
      renderMenu();
    });
    main.append(el("span", "", page.active ? "显示原文" : "翻译此页"), el("kbd", "", SHORTCUT_LABEL));
    ballStatus = el("div", "ball-status");
    ballMenu.append(main, ballStatus);
    updateBall();

    // 双语 / 只看译文
    const seg = el("div", "seg");
    for (const [value, label] of [["bilingual", "双语对照"], ["translationOnly", "只看译文"]]) {
      const b = menuItem(settings.pageDisplay === value ? "sel" : "", label, () => {
        if (settings.pageDisplay === value) return;
        settings.pageDisplay = value;
        try {
          chrome.storage.sync.set({ pageDisplay: value });
        } catch {}
        renderMenu();
      });
      b.setAttribute("aria-pressed", String(settings.pageDisplay === value));
      seg.append(b);
    }
    ballMenu.append(seg);

    // 总是翻译这个网站
    const site = currentSite();
    if (site) {
      const row = el("label", "mi");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = siteMatches(settings.pageAutoSites);
      cb.addEventListener("change", () => {
        setSiteInList("pageAutoSites", cb.checked);
        if (cb.checked && !page.active) togglePage(); // 勾上时顺便翻译当前页
        renderMenu();
      });
      const text = el("span", "site", "总是翻译 ");
      text.append(el("b", "", site));
      text.title = site;
      row.append(cb, text);
      ballMenu.append(row);
    }

    ballMenu.append(
      el("div", "sep"),
      menuItem("mi", "设置", () => {
        closeMenu();
        openOptions();
      })
    );

    const foot = el("div", "foot");
    if (site) {
      foot.append(
        menuItem("mi", "在此网站隐藏", () => {
          setSiteInList("ballHiddenSites", true);
          syncBall();
          showPill("悬浮球已在这个网站隐藏，可以在快捷面板里恢复");
        })
      );
    }
    foot.append(
      menuItem("mi", "全部隐藏", () => {
        settings.ballEnabled = false;
        try {
          chrome.storage.sync.set({ ballEnabled: false });
        } catch {}
        syncBall();
        showPill("悬浮球已隐藏，可以在快捷面板里重新打开");
      })
    );
    ballMenu.append(foot);
  }

  /** 按网页翻译的状态更新悬浮球：已翻译时高亮，翻译中转圈 */
  function updateBall() {
    if (!ballEl) return;
    const busy = page.active && !page.stopped && (page.inflight > 0 || page.queue.length > 0);
    ballEl.classList.toggle("on", page.active);
    ballEl.classList.toggle("busy", busy);
    let status = "";
    if (page.active) {
      if (page.stopped) status = "翻译已停止，请看右下角的提示";
      else if (busy) status = `翻译中 ${Math.min(page.done, page.total)}/${page.total} 段`;
      else {
        let ok = 0;
        let failed = 0;
        for (const b of page.blocks) {
          const st = page.records.get(b)?.state;
          if (st === "done") ok++;
          else if (st === "failed") failed++;
        }
        status = ok || failed ? `已翻译 ${ok} 段${failed ? ` · ${failed} 段失败可点击重试` : ""}` : "滚动时自动翻译";
      }
    }
    const label = (page.active ? "显示原文" : "翻译此页") + `（${SHORTCUT_LABEL}）`;
    ballEl.title = status ? `${label}\n${status}` : label;
    ballEl.setAttribute("aria-label", label);
    if (ballStatus) {
      ballStatus.textContent = status;
      ballStatus.hidden = !status;
    }
  }

  if (IS_TOP) {
    try {
      chrome.storage.local.get({ ballTop }, (s) => {
        if (typeof s?.ballTop === "number") ballTop = s.ballTop;
        placeBall();
      });
    } catch {}
    window.addEventListener("resize", placeBall);
    document.addEventListener("fullscreenchange", syncBall); // 全屏看视频时藏起来
    // 少数网站会整个替换 <html> 下的节点，把悬浮球弄丢，定期检查一下
    setInterval(() => {
      if (ballWanted() && !ballWrap?.isConnected) syncBall();
    }, 3000);
  }

  // 给同一扩展的其他内容脚本（youtube.js）共用设置
  window.__dst = {
    settings: () => settings,
    onSettings: (fn) => settingsListeners.push(fn),
    settingsReady,
    looksLike,
  };
  window.dispatchEvent(new Event("dst-ready"));
})();
