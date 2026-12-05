// 设置后台「用量统计」页的渲染。
import { dayKey, sumRange, formatYuan, PRICE_SOURCE } from "./lib/usage.js";

const $ = (id) => document.getElementById(id);
const SCENE_LABELS = { page: "网页翻译", subtitle: "视频字幕", selection: "划词翻译", input: "输入框翻译", playground: "后台试一试", test: "测试连接" };
const fmtInt = (n) => Math.round(n || 0).toLocaleString("zh-CN");
const daysAgo = (n, from = new Date()) => new Date(from.getFullYear(), from.getMonth(), from.getDate() - n);

let currentDays = {};

/** 读取并渲染整页；options.js 在进入页面和数据变化时调用 */
export async function refreshUsage() {
  const { usage } = await chrome.storage.local.get({ usage: {} });
  currentDays = usage;
  renderCards(usage);
  renderBreakdown(usage);
  renderTable(usage);
  renderChart(usage);
}

/** 本月花费（概览卡片和快捷面板用） */
export function monthSummary(days, now = new Date()) {
  const first = dayKey(new Date(now.getFullYear(), now.getMonth(), 1));
  return sumRange(days, first, dayKey(now));
}

function card(id, sum) {
  $(id).textContent = formatYuan(sum.cost);
  const extra = sum.localHits ? ` · 缓存省 ${fmtInt(sum.localHits)} 次` : "";
  $(id + "Sub").textContent = `${fmtInt(sum.calls)} 次请求${extra}`;
}

function renderCards(days) {
  const today = dayKey();
  card("usToday", sumRange(days, today, today));
  card("usMonth", monthSummary(days));
  card("us30", sumRange(days, dayKey(daysAgo(29)), today));
  card("usAll", sumRange(days, "0000-00-00", "9999-99-99"));
}

function renderBreakdown(days) {
  const m = monthSummary(days);
  const body = $("usScenes");
  body.innerHTML = "";
  const order = ["page", "subtitle", "selection", "input", "playground", "test"];
  const scenes = Object.keys(m.scenes).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (!scenes.length) {
    const tr = body.insertRow();
    const td = tr.insertCell();
    td.colSpan = 3;
    td.textContent = "本月还没有请求";
    td.className = "muted";
  }
  for (const s of scenes) {
    const v = m.scenes[s];
    if (!v.calls) continue;
    const tr = body.insertRow();
    tr.insertCell().textContent = SCENE_LABELS[s] || s;
    Object.assign(tr.insertCell(), { className: "num", textContent: fmtInt(v.calls) });
    Object.assign(tr.insertCell(), { className: "num", textContent: formatYuan(v.cost) });
  }
  $("usLocalHits").textContent = m.localHits
    ? `另有 ${fmtInt(m.localHits)} 次重复的翻译直接用了扩展的本地缓存，没有产生费用。`
    : "";

  $("usHit").textContent = fmtInt(m.hit);
  $("usMiss").textContent = fmtInt(m.miss);
  $("usOut").textContent = fmtInt(m.out);
  const input = m.hit + m.miss;
  $("usCacheRate").textContent = input
    ? `输入缓存命中率 ${Math.round((m.hit / input) * 100)}%。命中的部分只按 1/50 的价格计费。`
    : "";
}

function renderTable(days) {
  const body = $("usDays");
  body.innerHTML = "";
  const keys = Object.keys(days).sort().reverse();
  for (const k of keys) {
    const d = days[k];
    if (!d.calls && !d.localHits) continue;
    const tr = body.insertRow();
    tr.insertCell().textContent = k;
    Object.assign(tr.insertCell(), { className: "num", textContent: fmtInt(d.calls) });
    Object.assign(tr.insertCell(), { className: "num", textContent: fmtInt(d.hit + d.miss) });
    Object.assign(tr.insertCell(), { className: "num", textContent: fmtInt(d.out) });
    Object.assign(tr.insertCell(), { className: "num", textContent: formatYuan(d.cost) });
  }

  const all = sumRange(days, "0000-00-00", "9999-99-99");
  const notes = [`价格按${PRICE_SOURCE}计算；法定节假日也按工作日高峰价算，可能略高于实际。`];
  if (all.estimated) notes.push(`其中 ${fmtInt(all.estimated)} 次请求接口没有返回用量（如中途取消），按字数估算。`);
  if (all.unpriced) notes.push(`${fmtInt(all.unpriced)} 次请求用的不是 DeepSeek 官方接口或模型，只统计次数和 token，没有算钱。`);
  notes.push("只保留最近 400 天的记录。");
  $("usNotes").textContent = notes.join(" ");
}

// ── 柱状图：单一序列（每日花费），悬停显示当天明细 ──

const SVG_NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs) => {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

/** 让 y 轴最大值落在好读的整数上 */
function niceMax(v) {
  if (v <= 0) return 0.01;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

/** 顶部 4px 圆角、底部贴基线的柱子 */
function barPath(x, y, w, h, r = 4) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function renderChart(days) {
  const box = $("usChart");
  const width = box.clientWidth;
  if (!width) return; // 页面隐藏时不画，进入页面时再画
  box.innerHTML = "";

  const series = [];
  for (let i = 29; i >= 0; i--) {
    const date = daysAgo(i);
    const key = dayKey(date);
    series.push({ key, date, ...{ calls: 0, cost: 0, hit: 0, miss: 0, out: 0, localHits: 0 }, ...days[key] });
  }
  const hasData = series.some((d) => d.calls || d.localHits);
  $("usEmpty").hidden = hasData;
  box.hidden = !hasData;
  if (!hasData) return;

  const H = 200;
  const pad = { top: 10, right: 4, bottom: 22, left: 52 };
  const innerW = width - pad.left - pad.right;
  const innerH = H - pad.top - pad.bottom;
  const max = niceMax(Math.max(...series.map((d) => d.cost)));
  const y = (v) => pad.top + innerH - (v / max) * innerH;
  const step = innerW / series.length;
  const barW = Math.max(2, step - 2); // 柱子之间留 2px

  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${H}`, role: "img", "aria-label": "最近 30 天每日花费柱状图" });
  // 柱子用品牌色渐变（上紫下蓝）
  const defs = svgEl("defs", {});
  const grad = svgEl("linearGradient", { id: "usBarGrad", x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(svgEl("stop", { offset: "0%", "stop-color": "#8b5cf6" }), svgEl("stop", { offset: "100%", "stop-color": "#4d6bfe" }));
  defs.append(grad);
  svg.append(defs);

  // 网格线和 y 轴刻度（3 条）
  for (const f of [0, 0.5, 1]) {
    const v = max * f;
    svg.append(svgEl("line", { class: "grid-line", x1: pad.left, x2: width - pad.right, y1: y(v), y2: y(v) }));
    const t = svgEl("text", { class: "axis-text", x: pad.left - 6, y: y(v) + 4, "text-anchor": "end" });
    t.textContent = formatYuan(v);
    svg.append(t);
  }

  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;

  series.forEach((d, i) => {
    const x = pad.left + i * step + (step - barW) / 2;
    if (d.cost > 0) {
      const h = Math.max(2, pad.top + innerH - y(d.cost));
      svg.append(svgEl("path", { class: "bar", d: barPath(x, pad.top + innerH - h, barW, h) }));
    }
    // x 轴：每 5 天标一次日期，最后一天总是标
    if (i % 5 === 4 || i === series.length - 1) {
      const t = svgEl("text", { class: "axis-text", x: x + barW / 2, y: H - 6, "text-anchor": "middle" });
      t.textContent = `${d.date.getMonth() + 1}/${d.date.getDate()}`;
      svg.append(t);
    }
    // 整列透明热区，比柱子本身好指
    const hit = svgEl("rect", { class: "hit", x: pad.left + i * step, y: pad.top, width: step, height: innerH });
    hit.addEventListener("mouseenter", () => {
      tip.innerHTML = "";
      const title = document.createElement("strong");
      title.textContent = `${d.key}  ${formatYuan(d.cost)}`;
      const line = document.createElement("div");
      line.textContent = `${fmtInt(d.calls)} 次请求 · 输入 ${fmtInt(d.hit + d.miss)} · 输出 ${fmtInt(d.out)} token`;
      tip.append(title, line);
      tip.hidden = false;
      const left = Math.min(pad.left + i * step + step / 2, width - tip.offsetWidth / 2);
      tip.style.left = Math.max(tip.offsetWidth / 2, left) - tip.offsetWidth / 2 + "px";
      tip.style.top = Math.max(0, y(d.cost) - tip.offsetHeight - 8) + "px";
    });
    hit.addEventListener("mouseleave", () => (tip.hidden = true));
    svg.append(hit);
  });

  box.append(svg, tip);
}

// 窗口宽度变化时重画
new ResizeObserver(() => renderChart(currentDays)).observe($("usChart"));

$("usClear").addEventListener("click", async () => {
  if (!confirm("清空全部用量统计？只删除这里的记录，不影响 DeepSeek 账户和扣费，删除后无法恢复。")) return;
  await chrome.storage.local.set({ usage: {} });
});
