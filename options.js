import { DEFAULT_SETTINGS, LANGS, loadSettings } from "./lib/settings.js";
import { PERSONA_TEMPLATE, newPersona, parseGlossary } from "./lib/persona.js";
import { formatYuan } from "./lib/usage.js";
import { refreshUsage, monthSummary } from "./usage-view.js";

const $ = (id) => document.getElementById(id);

// 语言下拉框
for (const select of document.querySelectorAll("select[data-langs]")) {
  for (const [code, label] of Object.entries(LANGS)) {
    select.add(new Option(label, code));
  }
}

const savedEl = $("saved");
let savedTimer;
function flashSaved(text = "已保存", isErr = false) {
  savedEl.textContent = text;
  savedEl.classList.toggle("err", isErr);
  savedEl.classList.add("show");
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => savedEl.classList.remove("show"), isErr ? 3000 : 1200);
}

// ───────────────────────── 侧边栏导航（按 #hash 切换页面） ─────────────────────────

const PAGES = [...document.querySelectorAll("[data-page]")].map((el) => el.dataset.page);
function showPage() {
  const id = location.hash.slice(1);
  const page = PAGES.includes(id) ? id : "overview";
  for (const el of document.querySelectorAll("[data-page]")) el.hidden = el.dataset.page !== page;
  for (const a of document.querySelectorAll("[data-nav]")) a.classList.toggle("active", a.dataset.nav === page);
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", showPage);
showPage();

const clampNum = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

async function init() {
  const s = await loadSettings();
  $("apiKey").value = s.apiKey;

  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    const input = $(key);
    if (!input) continue;
    if (input.type === "checkbox") input.checked = s[key];
    else input.value = s[key];

    // 补充要求边打字边保存（停顿 0.6 秒后），不用等失焦
    if (input.tagName === "TEXTAREA") {
      let t;
      input.addEventListener("input", () => {
        clearTimeout(t);
        t = setTimeout(() => input.dispatchEvent(new Event("change")), 600);
      });
    }

    input.addEventListener("change", async () => {
      let value;
      if (input.type === "checkbox") value = input.checked;
      else if (key === "inputTriggerCount") value = clampNum(input.value, 2, 5, DEFAULT_SETTINGS[key]);
      else if (key === "inputTriggerInterval") value = clampNum(input.value, 100, 1000, DEFAULT_SETTINGS[key]);
      else if (key === "subtitleFontScale") value = clampNum(input.value, 60, 200, DEFAULT_SETTINGS[key]);
      else if (key === "subtitleBgOpacity") value = clampNum(input.value, 0, 100, DEFAULT_SETTINGS[key]);
      else if (input.tagName === "TEXTAREA") value = input.value.trim();
      else value = input.value.trim() || DEFAULT_SETTINGS[key];

      if (key === "baseUrl" && !(await ensureHostPermission(value))) {
        input.value = (await chrome.storage.sync.get({ baseUrl: DEFAULT_SETTINGS.baseUrl })).baseUrl;
        flashSaved("没有获得访问该地址的权限，未保存", true);
        return;
      }
      if (input.type !== "checkbox") input.value = value;
      await chrome.storage.sync.set({ [key]: value });
      flashSaved();
    });
  }

  $("apiKey").addEventListener("change", async () => {
    await chrome.storage.local.set({ apiKey: $("apiKey").value.trim() });
    flashSaved();
  });

  setupSubtitleStyle();
}

// ───────── 字幕样式：预览、色块、拖动时实时保存 ─────────
const SUB_STYLE_KEYS = ["subtitleFontScale", "subtitleBgOpacity", "subtitleTrColor", "subtitleSrcColor", "subtitleBold"];

function renderSubPreview() {
  const box = $("subPreview");
  const scale = Number($("subtitleFontScale").value) / 100;
  const bg = Number($("subtitleBgOpacity").value) / 100;
  box.style.setProperty("--scale", scale);
  box.style.setProperty("--tr", $("subtitleTrColor").value);
  box.style.setProperty("--src", $("subtitleSrcColor").value);
  box.style.setProperty("--bg", `rgba(8, 8, 8, ${bg})`);
  box.style.setProperty("--weight", $("subtitleBold").checked ? 700 : 400);
  box.style.setProperty("--shadow", bg < 0.35 ? "0 0 2px #000, 0 0 3px #000, 1px 1px 2px #000" : "none");
  $("subtitleFontScaleVal").textContent = Math.round(scale * 100) + "%";
  $("subtitleBgOpacityVal").textContent = Math.round(bg * 100) + "%";
  for (const wrap of document.querySelectorAll(".swatches")) {
    const cur = $(wrap.dataset.for).value.toLowerCase();
    let preset = false;
    for (const b of wrap.querySelectorAll(".sw")) {
      const on = b.dataset.color === cur;
      preset ||= on;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
    const custom = wrap.querySelector(".sw-custom");
    custom.classList.toggle("on", !preset);
    custom.style.setProperty("--c", cur);
  }
}

function setupSubtitleStyle() {
  for (const key of SUB_STYLE_KEYS) {
    const input = $(key);
    input.addEventListener("change", renderSubPreview);
    if (input.type === "checkbox") continue;
    // 拖动滑块、在取色器里挑颜色时就实时保存（停顿 0.25 秒后），视频里的字幕跟着变
    let t;
    input.addEventListener("input", () => {
      renderSubPreview();
      clearTimeout(t);
      t = setTimeout(() => input.dispatchEvent(new Event("change")), 250);
    });
  }
  for (const b of document.querySelectorAll(".swatches .sw")) {
    b.addEventListener("click", () => {
      const input = $(b.closest(".swatches").dataset.for);
      input.value = b.dataset.color;
      input.dispatchEvent(new Event("change"));
    });
  }
  $("subtitleStyleReset").addEventListener("click", async () => {
    const d = Object.fromEntries(SUB_STYLE_KEYS.map((k) => [k, DEFAULT_SETTINGS[k]]));
    for (const [k, v] of Object.entries(d)) {
      if ($(k).type === "checkbox") $(k).checked = v;
      else $(k).value = v;
    }
    await chrome.storage.sync.set(d);
    renderSubPreview();
    flashSaved();
  });
  renderSubPreview();
}

/** 非 DeepSeek 官方地址需要额外申请访问权限 */
async function ensureHostPermission(url) {
  let origin;
  try {
    origin = new URL(url).origin;
  } catch {
    return false;
  }
  if (origin === "https://api.deepseek.com") return true;
  return chrome.permissions.request({ origins: [origin + "/*"] });
}

$("toggleKey").addEventListener("click", () => {
  const input = $("apiKey");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  $("toggleKey").textContent = show ? "隐藏" : "显示";
});

$("test").addEventListener("click", async () => {
  const btn = $("test");
  const out = $("testResult");
  // 确保刚输入还没失焦的 Key 也被保存
  await chrome.storage.local.set({ apiKey: $("apiKey").value.trim() });
  if (!$("apiKey").value.trim()) {
    out.className = "result err";
    out.textContent = "请先填写 API Key";
    return;
  }
  btn.disabled = true;
  out.className = "result";
  out.textContent = "测试中…";
  const res = await chrome.runtime.sendMessage({ type: "test" });
  btn.disabled = false;
  if (res?.ok) {
    out.className = "result ok";
    out.textContent = `连接成功：“Hello, how are you today?” → ${res.text.trim()}`;
  } else {
    out.className = "result err";
    out.textContent = res?.message || "连接失败";
  }
});

// ───────────────────────── 人设 ─────────────────────────

let personas = [];
let activeId = "";

const savePersonas = async () => {
  await chrome.storage.local.set({ personas, activePersonaId: activeId });
  flashSaved();
};
const activePersona = () => personas.find((p) => p.id === activeId);

function renderPersonaSelect() {
  const select = $("personaSelect");
  select.innerHTML = "";
  select.add(new Option("不使用人设", ""));
  for (const p of personas) select.add(new Option(p.name || "未命名", p.id));
  select.value = activeId;
  $("personaDelete").disabled = !activeId;
}

function renderPersonaEditor() {
  const p = activePersona();
  $("personaEditor").hidden = !p;
  if (!p) return;
  $("personaName").value = p.name;
  $("personaProfile").value = p.profile;
  $("personaGlossary").value = p.glossary;
  $("personaUseInSelection").checked = p.useInSelection;
  $("personaUseInInput").checked = p.useInInput;
  updateCounts();
}

function updateCounts() {
  $("profileCount").textContent = $("personaProfile").value.trim().length;
  $("glossaryCount").textContent = parseGlossary($("personaGlossary").value).length;
}

async function initPersonas() {
  const local = await chrome.storage.local.get({ personas: [], activePersonaId: "" });
  personas = local.personas;
  activeId = personas.some((p) => p.id === local.activePersonaId) ? local.activePersonaId : "";
  renderPersonaSelect();
  renderPersonaEditor();
}

$("personaSelect").addEventListener("change", async () => {
  activeId = $("personaSelect").value;
  renderPersonaSelect();
  renderPersonaEditor();
  await savePersonas();
});

$("personaNew").addEventListener("click", async () => {
  const p = newPersona(`人设 ${personas.length + 1}`);
  personas.push(p);
  activeId = p.id;
  renderPersonaSelect();
  renderPersonaEditor();
  await savePersonas();
  $("personaName").select();
});

$("personaDelete").addEventListener("click", async () => {
  const p = activePersona();
  if (!p || !confirm(`删除人设「${p.name || "未命名"}」？描述和术语表都会被删除，无法恢复。`)) return;
  personas = personas.filter((x) => x.id !== p.id);
  activeId = "";
  renderPersonaSelect();
  renderPersonaEditor();
  await savePersonas();
});

$("personaTemplate").addEventListener("click", () => {
  const box = $("personaProfile");
  if (box.value.trim() && !confirm("用模板替换当前的人设描述？")) return;
  box.value = PERSONA_TEMPLATE;
  box.dispatchEvent(new Event("input"));
  box.focus();
});

// 编辑框：边打字边保存（停顿 0.5 秒）
const personaFields = {
  personaName: "name",
  personaProfile: "profile",
  personaGlossary: "glossary",
  personaUseInSelection: "useInSelection",
  personaUseInInput: "useInInput",
};
for (const [id, field] of Object.entries(personaFields)) {
  const input = $(id);
  let timer;
  input.addEventListener(input.type === "checkbox" ? "change" : "input", () => {
    const p = activePersona();
    if (!p) return;
    let value = input.type === "checkbox" ? input.checked : input.value;
    if (field === "profile") value = value.slice(0, 3000);
    p[field] = value;
    updateCounts();
    if (field === "name") {
      const opt = $("personaSelect").selectedOptions[0];
      if (opt) opt.textContent = value || "未命名";
    }
    clearTimeout(timer);
    timer = setTimeout(savePersonas, input.type === "checkbox" ? 0 : 500);
  });
}

// ───────────────────────── 概览 ─────────────────────────

const STYLE_LABELS = { natural: "自然地道", formal: "正式礼貌", casual: "轻松口语", concise: "简洁有力" };

function setCard(id, text, cls) {
  const el = $(id);
  el.textContent = text;
  el.className = cls || "";
}

async function refreshOverview() {
  const s = await loadSettings();
  setCard("ovKey", s.apiKey ? "已填写" : "未填写，点这里去填", s.apiKey ? "ok" : "warn");
  setCard("ovPersona", s.persona ? s.persona.name || "未命名" : "不使用", s.persona ? "" : "off");
  setCard(
    "ovSelection",
    s.selectionEnabled ? `开 · 翻成${LANGS[s.selectionTarget] || s.selectionTarget}` : "已关闭",
    s.selectionEnabled ? "" : "off"
  );
  const { usage } = await chrome.storage.local.get({ usage: {} });
  const month = monthSummary(usage);
  setCard("ovCost", `${formatYuan(month.cost)} · ${month.calls} 次`, "");
  setCard(
    "ovInput",
    s.inputEnabled ? `开 · ${LANGS[s.inputTarget] || s.inputTarget} · ${STYLE_LABELS[s.inputStyle] || ""}` : "已关闭",
    s.inputEnabled ? "" : "off"
  );
  return s;
}
chrome.storage.onChanged.addListener((changes, area) => {
  refreshOverview();
  if (area === "local" && changes.usage) refreshUsage();
});

// ───────────────────────── 试一试 ─────────────────────────

let pgMode = "selection";
let pgPort = null;

async function setPgMode(mode) {
  pgMode = mode;
  for (const b of document.querySelectorAll("[data-pg-mode]")) b.classList.toggle("active", b.dataset.pgMode === mode);
  const s = await loadSettings();
  $("pgTarget").value = mode === "input" ? s.inputTarget : s.selectionTarget;
  $("pgLabel").textContent = mode === "input" ? "在输入框里写的内容" : "选中的文字";
}
for (const b of document.querySelectorAll("[data-pg-mode]")) {
  b.addEventListener("click", () => setPgMode(b.dataset.pgMode));
}

$("pgRun").addEventListener("click", () => {
  const text = $("pgText").value.trim();
  const out = $("pgOut");
  if (!text) return $("pgText").focus();
  pgPort?.disconnect();
  out.hidden = false;
  out.className = "output pending";
  out.textContent = "翻译中…";
  let got = "";
  const port = chrome.runtime.connect({ name: "translate" });
  pgPort = port;
  port.onMessage.addListener((msg) => {
    if (port !== pgPort) return;
    if (msg.type === "delta") {
      got += msg.text;
      out.className = "output";
      out.textContent = got;
    } else if (msg.type === "done") {
      out.className = "output";
      out.textContent = msg.text.trim();
      port.disconnect();
    } else if (msg.type === "error") {
      out.className = "output err";
      out.textContent = msg.message + (msg.needKey ? "（到「DeepSeek 接口」页填写）" : "");
      port.disconnect();
    }
  });
  port.postMessage({ type: "translate", text, to: $("pgTarget").value, mode: pgMode, context: "", source: "playground" });
});

init();
initPersonas();
refreshOverview();
refreshUsage();
setPgMode("selection");
