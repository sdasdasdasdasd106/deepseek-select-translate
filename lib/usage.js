// 用量统计：按天累计 token 和估算费用。纯函数，不依赖 chrome.*，方便测试。

/**
 * DeepSeek 官方价目（元 / 百万 token，高峰时段），2026-12 查询自
 * https://api-docs.deepseek.com/zh-cn/quick_start/pricing
 * 空闲时段半价。DeepSeek 调价时改这里即可。
 */
export const PRICES = {
  "deepseek-flash": { hit: 0.04, miss: 2, out: 8 },
  "deepseek-v4-pro": { hit: 0.3, miss: 9, out: 27 },
};
export const PRICE_SOURCE = "DeepSeek 官方价目（2026-12）";

/**
 * 是否 DeepSeek 高峰时段：北京时间周一至周五 9:00–12:00、14:00–18:00。
 * （法定节假日也算空闲时段，这里无法判断节假日，按工作日处理，估算会略高。）
 */
export function isPeak(date = new Date()) {
  const bj = new Date(date.getTime() + 8 * 3600 * 1000); // 用 UTC 字段读北京时间
  const day = bj.getUTCDay();
  if (day === 0 || day === 6) return false;
  const h = bj.getUTCHours() + bj.getUTCMinutes() / 60;
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}

/** 粗略估算 token（DeepSeek 文档：中文字符约 0.6、英文字符约 0.3） */
export function estimateTokens(text = "") {
  let t = 0;
  for (const ch of text) t += /[⺀-鿿가-힯＀-￯]/.test(ch) ? 0.6 : 0.3;
  return Math.ceil(t);
}

/**
 * 一次请求的费用（元）。不认识的模型返回 null（比如换成了别家接口）。
 * usage: { hit, miss, out } —— 缓存命中输入、未命中输入、输出 token 数
 */
export function costOf({ hit = 0, miss = 0, out = 0 }, model, date = new Date()) {
  const p = PRICES[model];
  if (!p) return null;
  const factor = isPeak(date) ? 1 : 0.5;
  return ((hit * p.hit + miss * p.miss + out * p.out) / 1e6) * factor;
}

/** 本地日期 YYYY-MM-DD */
export function dayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const emptyDay = () => ({
  calls: 0, // 实际发给模型的请求
  localHits: 0, // 扩展本地缓存直接返回、没花钱的次数
  hit: 0,
  miss: 0,
  out: 0,
  cost: 0,
  estimated: 0, // 接口没返回用量、按字数估算的次数
  unpriced: 0, // 模型不在价目表里、没算钱的次数
  scenes: {}, // { selection: { calls, cost }, input: {...}, test: {...} }
});

const KEEP_DAYS = 400;

/**
 * 把一条记录累加进按天的统计里，返回新的 days 对象（会清理 400 天前的数据）。
 * record: { scene, model, usage: {hit, miss, out} | null, estimated, localHit, date }
 */
export function addRecord(days = {}, record) {
  const date = record.date || new Date();
  const key = dayKey(date);
  const day = { ...emptyDay(), ...days[key] };
  day.scenes = { ...day.scenes };
  const scene = { calls: 0, cost: 0, ...day.scenes[record.scene] };

  if (record.localHit) {
    day.localHits += 1;
  } else {
    const u = record.usage || { hit: 0, miss: 0, out: 0 };
    const cost = costOf(u, record.model, date);
    day.calls += 1;
    day.hit += u.hit;
    day.miss += u.miss;
    day.out += u.out;
    if (cost === null) day.unpriced += 1;
    else day.cost += cost;
    if (record.estimated) day.estimated += 1;
    scene.calls += 1;
    scene.cost += cost || 0;
  }
  day.scenes[record.scene] = scene;

  const next = { ...days, [key]: day };
  const cutoff = dayKey(new Date(date.getTime() - KEEP_DAYS * 86400000));
  for (const k of Object.keys(next)) if (k < cutoff) delete next[k];
  return next;
}

/** 汇总一段日期（含首尾，YYYY-MM-DD 字符串比较） */
export function sumRange(days = {}, from, to) {
  const total = { ...emptyDay(), scenes: {} };
  for (const [k, d] of Object.entries(days)) {
    if (k < from || k > to) continue;
    for (const f of ["calls", "localHits", "hit", "miss", "out", "cost", "estimated", "unpriced"]) total[f] += d[f] || 0;
    for (const [s, v] of Object.entries(d.scenes || {})) {
      const t = (total.scenes[s] ||= { calls: 0, cost: 0 });
      t.calls += v.calls;
      t.cost += v.cost;
    }
  }
  return total;
}

/** 金额显示：小额保留更多小数 */
export function formatYuan(v) {
  if (!v) return "¥0";
  if (v < 0.01) return "¥" + v.toFixed(4);
  if (v < 1) return "¥" + v.toFixed(3);
  return "¥" + v.toFixed(2);
}
