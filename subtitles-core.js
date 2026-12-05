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

  globalThis.DSTSubtitles = { trackInfo, parseTokens, buildSegments, segmentAt, parseTrack, joinText };
})();
