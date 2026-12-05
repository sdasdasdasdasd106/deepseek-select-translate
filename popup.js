// 工具栏图标弹出的快捷面板：开关功能、切换人设和输入框语气，或者进入设置后台。
import { LANGS, loadSettings } from "./lib/settings.js";
import { dayKey, sumRange, formatYuan } from "./lib/usage.js";

const $ = (id) => document.getElementById(id);

for (const [code, label] of Object.entries(LANGS)) $("inputTarget").add(new Option(label, code));

/** 打开设置后台的某一页（options.html#页面） */
function openDashboard(page) {
  chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#${page}`) });
  window.close();
}
for (const el of document.querySelectorAll("[data-open]")) {
  el.addEventListener("click", (e) => {
    e.preventDefault();
    openDashboard(el.dataset.open);
  });
}

async function init() {
  const s = await loadSettings();
  const { personas, activePersonaId } = await chrome.storage.local.get({ personas: [], activePersonaId: "" });

  $("keyWarn").hidden = !!s.apiKey;

  // 今天 / 本月花费（估算）
  const { usage } = await chrome.storage.local.get({ usage: {} });
  const now = new Date();
  const today = dayKey(now);
  $("costToday").textContent = formatYuan(sumRange(usage, today, today).cost);
  $("costMonth").textContent = formatYuan(sumRange(usage, dayKey(new Date(now.getFullYear(), now.getMonth(), 1)), today).cost);

  // 开关和下拉框：改动立即写入，网页上马上生效
  for (const key of ["selectionEnabled", "inputEnabled", "ballEnabled"]) {
    $(key).checked = s[key];
    $(key).addEventListener("change", () => chrome.storage.sync.set({ [key]: $(key).checked }));
  }
  for (const key of ["inputTarget", "inputStyle"]) {
    $(key).value = s[key];
    $(key).addEventListener("change", () => chrome.storage.sync.set({ [key]: $(key).value }));
  }

  const select = $("persona");
  select.add(new Option("不使用人设", ""));
  for (const p of personas) select.add(new Option(p.name || "未命名", p.id));
  select.value = personas.some((p) => p.id === activePersonaId) ? activePersonaId : "";
  select.addEventListener("change", () => chrome.storage.local.set({ activePersonaId: select.value }));
}

// ── 网页全文翻译：给当前标签页的顶层页面发指令 ──

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}
function sendToPage(tab, msg) {
  return chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => null);
}
function renderPageState(state) {
  const btn = $("pageToggle");
  if (!state) {
    btn.disabled = true;
    $("pageHint").hidden = false;
    $("pageHint").textContent = "这个页面不能翻译（浏览器内置页面），或者需要先刷新一下页面。";
    return;
  }
  btn.disabled = false;
  $("pageToggleText").textContent = state.active ? "显示原文" : "翻译此页";
  btn.classList.toggle("on", state.active);
  $("pageHint").hidden = false;
  $("pageHint").replaceChildren("快捷键 ", Object.assign(document.createElement("kbd"), { textContent: "Alt/Option" }), " + ", Object.assign(document.createElement("kbd"), { textContent: "A" }));
}

async function initPage() {
  const tab = await activeTab();
  const state = tab ? await sendToPage(tab, { type: "page:state" }) : null;
  renderPageState(state);
  if (!state) return;

  $("pageToggle").addEventListener("click", async () => {
    renderPageState(await sendToPage(tab, { type: "page:toggle" }));
  });

  // 「总是翻译这个网站」：写进设置里的自动翻译列表
  const host = state.host.replace(/^www\./, "");
  if (!host) return;
  initBallHidden(host);
  $("autoRow").hidden = false;
  $("pageHost").textContent = host;
  const { pageAutoSites = "" } = await chrome.storage.sync.get({ pageAutoSites: "" });
  const list = () => pageAutoSites.split(/[\s,]+/).filter(Boolean);
  $("pageAuto").checked = list().includes(host);
  $("pageAuto").addEventListener("change", async () => {
    const { pageAutoSites: cur = "" } = await chrome.storage.sync.get({ pageAutoSites: "" });
    let sites = cur.split(/[\s,]+/).filter(Boolean).filter((h) => h !== host);
    if ($("pageAuto").checked) sites.push(host);
    await chrome.storage.sync.set({ pageAutoSites: sites.join("\n") });
    // 勾上时顺便翻译当前页
    if ($("pageAuto").checked) {
      const st = await sendToPage(tab, { type: "page:state" });
      if (st && !st.active) renderPageState(await sendToPage(tab, { type: "page:toggle" }));
    }
  });
}

/** 悬浮球在这个网站被隐藏了：给一个恢复入口 */
async function initBallHidden(host) {
  const split = (str) => str.split(/[\s,]+/).map((h) => h.toLowerCase().replace(/^www\./, "")).filter(Boolean);
  const { ballHiddenSites = "" } = await chrome.storage.sync.get({ ballHiddenSites: "" });
  if (!split(ballHiddenSites).includes(host)) return;
  $("ballHiddenRow").hidden = false;
  $("ballShowHere").addEventListener("click", async (e) => {
    e.preventDefault();
    const { ballHiddenSites: cur = "" } = await chrome.storage.sync.get({ ballHiddenSites: "" });
    await chrome.storage.sync.set({ ballHiddenSites: split(cur).filter((h) => h !== host).join("\n") });
    $("ballHiddenRow").hidden = true;
  });
}

init();
initPage();
