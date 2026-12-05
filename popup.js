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
  for (const key of ["selectionEnabled", "inputEnabled"]) {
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

init();
