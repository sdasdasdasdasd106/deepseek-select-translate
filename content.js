// 内容脚本：划词翻译 + 连按空格翻译输入框。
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
  try {
    chrome.storage.sync.get(DEFAULTS, (s) => (settings = { ...DEFAULTS, ...s }));
    chrome.storage.local.get(personaState, (s) => (personaState = s));
    chrome.storage.onChanged.addListener((changes, area) => {
      for (const [k, { newValue }] of Object.entries(changes)) {
        if (area === "sync") settings[k] = newValue;
        else if (area === "local" && k in personaState) personaState[k] = newValue;
      }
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

  function openOptions() {
    try {
      chrome.runtime.sendMessage({ type: "openOptions" });
    } catch {}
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
      width: 28px; height: 28px; border-radius: 8px; border: 1px solid var(--line);
      background: var(--bg); color: var(--accent); cursor: pointer; display: flex;
      align-items: center; justify-content: center; box-shadow: 0 2px 8px rgba(0,0,0,.15);
      font-weight: 700; font-size: 13px; padding: 0;
    }
    .icon:hover { background: var(--hover); }
    .panel {
      width: min(400px, calc(100vw - 16px)); max-height: min(420px, 70vh); display: flex; flex-direction: column;
      background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 10px;
      box-shadow: 0 8px 28px rgba(0,0,0,.18); overflow: hidden;
    }
    .head { display: flex; align-items: center; gap: 6px; padding: 6px 8px 6px 12px; border-bottom: 1px solid var(--line); font-size: 12px; color: var(--muted); }
    .head .title { flex: 1; }
    .btn { border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: 12px; padding: 3px 7px; border-radius: 6px; font-family: inherit; }
    .btn:hover { background: var(--hover); color: var(--fg); }
    .body { padding: 10px 12px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
    .status { color: var(--muted); }
    .error { color: var(--err); }
    .link { color: var(--accent); cursor: pointer; text-decoration: underline; margin-left: 4px; }
    .toast {
      padding: 4px 10px; border-radius: 8px; background: var(--bg); color: var(--fg); border: 1px solid var(--line);
      box-shadow: 0 2px 10px rgba(0,0,0,.15); font-size: 12px; white-space: nowrap; max-width: 90vw; overflow: hidden; text-overflow: ellipsis;
    }
    .toast.error { color: var(--err); }
    .root { --bg: #fff; --fg: #1f2328; --muted: #656d76; --line: #d8dee4; --hover: #f3f4f6; --accent: #4d6bfe; --err: #cf222e; }
    @media (prefers-color-scheme: dark) {
      .root { --bg: #1f2328; --fg: #e6edf3; --muted: #9198a1; --line: #3d444d; --hover: #2d333b; --accent: #7d95ff; --err: #ff7b72; }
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
})();
