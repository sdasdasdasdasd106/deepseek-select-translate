// 字幕解析与断句：不依赖浏览器 API，YouTube 脚本和 node 测试共用。
// 结果挂在 globalThis.DSTSubtitles 上（内容脚本不能用 import）。
(() => {
  const SENTENCE_END = /[.!?。！？…♪]["'”’)\]]*$/;
  const ABBREV = /\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|No)\.$/i;

  const decode = (s) =>
    s
      .replace(/<[^>]+>/g, "")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
      .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&");

  /** 从字幕请求地址里读出视频、语言等信息 */
  function trackInfo(url) {
    let q;
    try {
      q = new URL(url, "https://www.youtube.com").searchParams;
    } catch {
      q = new URLSearchParams();
    }
    return {
      videoId: q.get("v") || "",
      lang: q.get("tlang") || q.get("lang") || "", // tlang：YouTube 自动翻译后的语言
      asr: q.get("kind") === "asr", // 自动生成的字幕
    };
  }

  /**
   * 把字幕文件拆成「片段」：手动字幕一条一个，自动字幕一个词一个（带各自的时间）。
   * 支持 json3（网页播放器默认）、srv3（<p t d>）和 srv1（<text start dur>）。
   */
  function parseTokens(text, asr) {
    const tokens = [];
    const t = (text || "").trim();
    if (t.startsWith("{")) {
      let data;
      try {
        data = JSON.parse(t);
      } catch {
        return [];
      }
      const events = (data.events || []).filter((e) => e.segs && !e.aAppend);
      events.forEach((ev, k) => {
        const start = ev.tStartMs || 0;
        const end = start + (ev.dDurationMs || 0);
        if (asr && ev.segs.length) {
          // 自动字幕：每个 seg 是一个词，tOffsetMs 是相对这一条的偏移
          const nextEventStart = events[k + 1]?.tStartMs ?? end;
          ev.segs.forEach((s, i) => {
            const word = (s.utf8 || "").replace(/\n/g, " ");
            if (!word.trim()) return;
            const ws = start + (s.tOffsetMs || 0);
            const next = ev.segs[i + 1];
            // 这一行的最后一个词：按正常语速估一个结束时间，不能拉到整行结束（那样会把停顿藏掉）
            const we = next ? start + (next.tOffsetMs || 0) : Math.min(ws + 700, Math.max(ws + 200, Math.min(end, nextEventStart)));
            tokens.push({ start: ws, end: Math.max(we, ws + 100), text: word, lineEnd: !next });
          });
        } else {
          const line = ev.segs.map((s) => s.utf8 || "").join("").replace(/\s*\n\s*/g, " ").trim();
          if (line) tokens.push({ start, end, text: line });
        }
      });
    } else if (t.startsWith("<")) {
      for (const m of t.matchAll(/<p\b[^>]*\bt="(\d+)"[^>]*\bd="(\d+)"[^>]*>([\s\S]*?)<\/p>/g)) {
        const line = decode(m[3]).replace(/\s+/g, " ").trim();
        if (line) tokens.push({ start: +m[1], end: +m[1] + +m[2], text: line });
      }
      if (!tokens.length) {
        for (const m of t.matchAll(/<text\b[^>]*\bstart="([\d.]+)"[^>]*\bdur="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g)) {
          const line = decode(decode(m[3])).replace(/\s+/g, " ").trim();
          if (line) tokens.push({ start: Math.round(+m[1] * 1000), end: Math.round((+m[1] + +m[2]) * 1000), text: line });
        }
      }
    }
    return tokens.sort((a, b) => a.start - b.start);
  }

  function joinText(a, b) {
    if (!a) return b.trim();
    const cjk = /[　-鿿가-힯]$/.test(a) && /^[　-鿿가-힯]/.test(b.trim());
    const sep = /\s$/.test(a) || /^\s/.test(b) || cjk ? "" : " ";
    return (a + sep + b).replace(/\s+/g, " ");
  }

  /**
   * 把片段合成完整的句子，翻译和显示都按句子来：
   * 遇到句末标点、停顿较长、句子太长或太久时断开。自动字幕通常没有标点，主要靠停顿和长度断句。
   */
  function buildSegments(tokens, { asr = false } = {}) {
    const MAX_CHARS = asr ? 100 : 160;
    const MAX_MS = asr ? 7000 : 10000;
    const GAP = asr ? 800 : 1500;
    const out = [];
    let cur = null;
    tokens.forEach((tk, i) => {
      if (!cur) cur = { start: tk.start, end: tk.end, text: "" };
      cur.text = joinText(cur.text, tk.text);
      cur.end = Math.max(cur.end, tk.end);
      const next = tokens[i + 1];
      const text = cur.text.trim();
      const sentenceDone =
        (SENTENCE_END.test(text) && !ABBREV.test(text) && text.length >= 6) || /^\[[^\]]*\]$/.test(tk.text.trim()); // [Music] 这类音效标注单独一句
      const gap = next ? next.start - tk.end : Infinity;
      // 自动字幕没有标点：一行结束、而且已经攒了足够长的话，就在这里断开
      const lineBreak = asr && tk.lineEnd && text.length >= 50;
      if (!next || sentenceDone || lineBreak || gap > GAP || text.length >= MAX_CHARS || (next && next.end - cur.start > MAX_MS)) {
        cur.text = text;
        out.push(cur);
        cur = null;
      }
    });
    // 显示时间不和下一句重叠；太短的句子至少显示 1 秒
    out.forEach((s, i) => {
      const next = out[i + 1];
      if (next) s.end = Math.min(Math.max(s.end, s.start + 1000), next.start);
      else s.end = Math.max(s.end, s.start + 1000);
    });
    return out.filter((s) => /\p{L}/u.test(s.text));
  }

  /** 二分查找：time（毫秒）时应该显示第几句，没有返回 -1 */
  function segmentAt(segments, time) {
    let lo = 0;
    let hi = segments.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segments[mid].start <= time) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found >= 0 && time < segments[found].end ? found : -1;
  }

  /** 解析一次字幕请求：{ videoId, lang, asr, segments } */
  function parseTrack(url, text) {
    const info = trackInfo(url);
    const segments = buildSegments(parseTokens(text, info.asr), { asr: info.asr });
    return { ...info, segments };
  }

  // ── 视频自带的目标语言字幕 ──
  const HANS = ["zh-cn", "zh-hans", "zh-sg", "zh-hans-cn"];
  const HANT = ["zh-tw", "zh-hant", "zh-hk", "zh-mo", "zh-hant-tw", "zh-hant-hk"];

  /**
   * 从播放器的字幕列表 [{ lang, kind }] 里挑出可以直接用的目标语言字幕，按优先级返回语言代码。
   * 只要人工字幕（kind 不是 asr）。中文分简繁：只标「zh」的字幕简繁都有可能，排在最后，下载后再看字形。
   */
  function officialCandidates(tracks, target, sourceLang = "") {
    const to = (target || "").toLowerCase();
    const src = (sourceLang || "").toLowerCase();
    const langs = [...new Set((tracks || []).filter((t) => t && t.kind !== "asr" && t.lang).map((t) => t.lang))].filter((l) => l.toLowerCase() !== src);
    const rank = (l) => {
      const x = l.toLowerCase();
      if (to.startsWith("zh")) {
        const want = to === "zh-tw" || to === "zh-hk" || to.includes("hant") ? HANT : HANS;
        const i = want.indexOf(x);
        if (i >= 0) return i;
        return x === "zh" ? 50 : -1;
      }
      if (x === to) return 0;
      return x.split("-")[0] === to.split("-")[0] ? 10 : -1;
    };
    return langs
      .map((l) => [l, rank(l)])
      .filter(([, r]) => r >= 0)
      .sort((a, b) => a[1] - b[1])
      .map(([l]) => l);
  }

  // 只在一种字形里出现的常用字，用来分辨简体和繁体
  const TRAD_ONLY = "們個這來說時會為對後過還種開關於與從點現動實問題應讓長頭電話語號機東車門間學經網體處當無進樣認讀寫聽買賣錢變邊運遠選";
  const SIMP_ONLY = "们个这来说时会为对后过还种开关于与从点现动实问题应让长头电话语号机东车门间学经网体处当无进样认读写听买卖钱变边运远选";
  /** 判断中文是简体（hans）还是繁体（hant），看不出来返回 "" */
  function chineseScript(text) {
    let t = 0;
    let s = 0;
    for (const ch of text || "") {
      if (TRAD_ONLY.includes(ch)) t++;
      else if (SIMP_ONLY.includes(ch)) s++;
    }
    if (t + s < 5) return "";
    return t > s * 2 ? "hant" : s > t * 2 ? "hans" : "";
  }

  /** 自带字幕直接按原来的每一条显示（不合并），用于和原文分别按时间对齐 */
  function parseLines(text) {
    return parseTokens(text, false).filter((l) => /\p{L}/u.test(l.text));
  }

  globalThis.DSTSubtitles = { trackInfo, parseTokens, buildSegments, segmentAt, parseTrack, joinText, officialCandidates, chineseScript, parseLines };
})();
