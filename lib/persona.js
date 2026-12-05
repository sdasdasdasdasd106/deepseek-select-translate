// 人设：描述「我是谁、做什么、读者是谁、有什么偏好」，加上一份术语表。
// 启用后会加进每次翻译的提示词里。纯函数，不依赖 chrome.*，方便测试。

export const PERSONA_TEMPLATE = `身份：
专业领域：
常打交道的人：
写作习惯：
其他偏好：`;

/** 去掉模板里没填的空项（如「身份：」后面什么都没写） */
export function cleanProfile(profile = "") {
  return profile
    .split("\n")
    .filter((line) => !/^\s*[^：:\n]{1,15}[：:]\s*$/.test(line))
    .join("\n")
    .trim();
}

/** 新建一个空人设 */
export function newPersona(name = "新人设") {
  return {
    id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    profile: "",
    glossary: "",
    useInSelection: true,
    useInInput: true,
  };
}

/**
 * 解析术语表。每行一条，支持这些分隔写法：
 *   Kubernetes = K8s 集群
 *   API Gateway => API 网关
 *   latency → 延迟
 *   churn rate	流失率        （Tab 分隔，可以直接从表格粘贴）
 * 以 # 开头的行是注释。
 */
export function parseGlossary(text = "") {
  const entries = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(.+?)\s*(?:=>|->|→|⇄|=|\t|：|:)\s*(.+)$/);
    if (!m) continue;
    const [, a, b] = m;
    if (a.trim() && b.trim()) entries.push([a.trim(), b.trim()]);
  }
  return entries;
}

/** 只挑出在原文里出现过的术语（任一侧出现即可），避免浪费 token、干扰模型 */
export function matchGlossary(entries, text, max = 80) {
  const lower = text.toLowerCase();
  const hit = entries.filter(([a, b]) => lower.includes(a.toLowerCase()) || lower.includes(b.toLowerCase()));
  return hit.slice(0, max);
}

/**
 * 生成要加进系统提示词的人设段落。没有可用内容时返回空字符串。
 * mode: "selection" | "input"，决定人设是否启用以及措辞。
 */
export function personaBlock(persona, { text, mode }) {
  if (!persona) return "";
  if (mode === "input" ? !persona.useInInput : !persona.useInSelection) return "";

  const profile = cleanProfile(persona.profile).slice(0, 3000);
  const terms = matchGlossary(parseGlossary(persona.glossary), text);
  if (!profile && terms.length === 0) return "";

  let out = "";
  if (profile) {
    const howToUse =
      mode === "input"
        ? "这是写这段话的用户本人。用符合用户身份和专业领域的说法和口吻来写，就像用户自己用目标语言写的一样。"
        : "这是阅读译文的用户。按用户的专业领域理解原文、选择术语和译法，释义优先给出与用户领域相关的意思。";
    out += `\n\n【用户人设】${howToUse}\n${profile}`;
  }
  if (terms.length) {
    out +=
      "\n\n【术语表】下面每行是一对固定译法（左右两种语言互为对应）。原文出现其中一侧时，译文必须使用另一侧的说法：\n" +
      terms.map(([a, b]) => `${a} ⇄ ${b}`).join("\n");
  }
  return out;
}
