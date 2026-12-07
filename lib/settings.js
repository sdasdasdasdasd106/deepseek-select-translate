// 设置的默认值。API Key 单独放在 chrome.storage.local（不随账号同步），
// 其余设置放在 chrome.storage.sync。
export const DEFAULT_SETTINGS = {
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-flash",

  // 划词翻译
  selectionEnabled: true,
  selectionTarget: "zh-CN", // 选中外文时翻译成这个语言
  selectionSecondary: "en", // 选中的已经是目标语言时，改翻译成这个语言
  selectionAutoTranslate: false, // true：选中后直接弹出译文；false：先显示小图标
  selectionShortcut: true, // Alt/Option + S 翻译当前选中文字
  selectionContext: true, // 把选中文字所在段落一起发给模型，让多义词翻得更准
  selectionExtraPrompt: "", // 划词翻译的补充要求

  // 网页全文翻译
  pageTarget: "zh-CN",
  pageDisplay: "bilingual", // bilingual：原文下方显示译文；translationOnly：只显示译文
  pageStyle: "plain", // 译文样式：plain / gray / underline / highlight
  pageShortcut: true, // Alt/Option + A 翻译或还原当前网页
  pageAutoSites: "", // 自动翻译的网站，每行一个域名
  ballEnabled: true, // 网页右侧显示悬浮球
  ballHiddenSites: "", // 不显示悬浮球的网站，每行一个域名
  pageExtraPrompt: "",

  // YouTube 双语字幕
  subtitleEnabled: true, // 在 YouTube 播放器控制栏显示「译」按钮
  subtitleTarget: "zh-CN",
  subtitleDisplay: "bilingual", // bilingual：译文 + 原文；translationOnly：只显示译文
  subtitleUseOfficial: true, // 视频自带目标语言的人工字幕时直接用，不调用 DeepSeek
  subtitleFontScale: 100, // 字号，百分比（在跟播放器大小自动变化的基础上再放大/缩小）
  subtitleTrColor: "#ffffff", // 译文颜色
  subtitleSrcColor: "#e6e6e6", // 原文颜色
  subtitleBgOpacity: 75, // 字幕背景不透明度，0–100
  subtitleBold: false,
  subtitleExtraPrompt: "",

  // 输入框翻译
  inputEnabled: true,
  inputTarget: "en",
  inputStyle: "natural", // natural / formal / casual / concise
  inputExtraPrompt: "", // 输入框翻译的补充要求
  inputTriggerCount: 3, // 连按几下空格触发
  inputTriggerInterval: 300, // 两次空格之间最长间隔（毫秒）
};

export const LANGS = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  en: "English",
  ja: "日本語",
  ko: "한국어",
  fr: "Français",
  de: "Deutsch",
  es: "Español",
  ru: "Русский",
  pt: "Português",
  it: "Italiano",
  vi: "Tiếng Việt",
  th: "ไทย",
  ar: "العربية",
};

// DeepSeek 已于 2026-07-24 停用的旧模型名，自动换成现在的名字
const RETIRED_MODELS = { "deepseek-chat": "deepseek-flash", "deepseek-v4-flash": "deepseek-flash" };
export const migrateModel = (model) => RETIRED_MODELS[model] || model;

// 人设放在 chrome.storage.local：术语表可能很长，超出 sync 的单项 8KB 限制
export const DEFAULT_LOCAL = { apiKey: "", personas: [], activePersonaId: "" };

export async function loadSettings() {
  const [sync, local] = await Promise.all([
    chrome.storage.sync.get(DEFAULT_SETTINGS),
    chrome.storage.local.get(DEFAULT_LOCAL),
  ]);
  const persona = local.personas.find((p) => p.id === local.activePersonaId) || null;
  return { ...DEFAULT_SETTINGS, ...sync, model: migrateModel(sync.model), apiKey: local.apiKey, persona };
}
