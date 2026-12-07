// YouTube 双语字幕：播放器控制栏里加一个「译」按钮。
// 打开后：自动打开 YouTube 字幕 → yt-hook.js 截下整条字幕 → 合成完整句子 → 按播放进度提前分批翻译 →
// 在画面上显示「译文 + 原文」，并隐藏 YouTube 自己的字幕。
(() => {
  if (window.__dstYtLoaded) return;
  window.__dstYtLoaded = true;

  const start = () => {
    if (!window.__dst || !globalThis.DSTSubtitles) return false;
    init(window.__dst, globalThis.DSTSubtitles);
    return true;
  };
  if (!start()) window.addEventListener("dst-ready", start, { once: true });

  function init(api, SUB) {
    const BATCH_ITEMS = 25;
    const BATCH_CHARS = 2500;
    const MAX_INFLIGHT = 2;
    const AHEAD_MS = 3 * 60 * 1000; // 提前翻译播放位置之后 3 分钟的字幕
    const settings = () => api.settings();

    const state = {
      on: false, // 用户是否打开了双语字幕（记在 chrome.storage.local，换视频也保持）
      track: null, // { videoId, lang, asr, segments, skip }
      queue: [],
      inflight: 0,
      ports: new Set(),
      stopped: false,
      weTurnedOnCC: false,
      shownIndex: -2,
      shownText: "",
    };

    // ── 样式（加在网页里，因为全屏时只有播放器里的元素可见） ──
    const css = document.createElement("style");
    css.textContent = `
      .dst-yt-on .ytp-caption-window-container { display: none !important; }
      .dst-yt-btn { display: inline-flex !important; align-items: center; justify-content: center; vertical-align: top; }
      .dst-yt-btn .dst-yt-badge {
        display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 20px; padding: 0 3px;
        border: 2px solid #fff; border-radius: 4px; color: #fff; font: 700 13px/1 "PingFang SC", "Microsoft YaHei", sans-serif;
        box-sizing: border-box;
      }
      .dst-yt-btn[aria-pressed="true"] .dst-yt-badge { background: #4d6bfe; border-color: #4d6bfe; }
      .dst-yt-subs {
        position: absolute; left: 0; right: 0; bottom: 6%; z-index: 40; pointer-events: none;
        display: flex; flex-direction: column; align-items: center; gap: 2px; text-align: center;
        font-family: "YouTube Noto", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif; transition: bottom .15s;
      }
      .html5-video-player:not(.ytp-autohide) .dst-yt-subs { bottom: calc(6% + 52px); }
      .ad-showing .dst-yt-subs { display: none; }
      .dst-yt-subs > div { max-width: 88%; }
      .dst-yt-subs span {
        display: inline; padding: .08em .4em; line-height: 1.45; color: var(--dst-yt-tr-color, #fff); background: var(--dst-yt-bg, rgba(8, 8, 8, .75));
        font-weight: var(--dst-yt-weight, 400); text-shadow: var(--dst-yt-shadow, none);
        border-radius: 3px; box-decoration-break: clone; -webkit-box-decoration-break: clone; white-space: pre-wrap;
      }
      .dst-yt-tr { font-size: calc(var(--dst-yt-fs, 20px) * var(--dst-yt-scale, 1)); }
      .dst-yt-src { font-size: calc(var(--dst-yt-fs, 20px) * var(--dst-yt-scale, 1) * .8); }
      .dst-yt-src span { color: var(--dst-yt-src-color, #e6e6e6); }
      .dst-yt-subs [hidden] { display: none; }
      .dst-yt-note {
        position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 70; pointer-events: none;
        padding: 6px 12px; border-radius: 6px; background: rgba(28, 28, 28, .9); color: #fff;
        font: 13px/1.4 "PingFang SC", "Microsoft YaHei", sans-serif; white-space: nowrap;
      }
    `;
    (document.head || document.documentElement).appendChild(css);

    // ── 播放器 ──
    const player = () => document.querySelector("#movie_player") || document.querySelector(".html5-video-player");
    const video = () => player()?.querySelector("video");
    const ccButton = () => player()?.querySelector(".ytp-subtitles-button");
    function currentVideoId() {
      const v = new URLSearchParams(location.search).get("v");
      if (v) return v;
      return location.pathname.match(/\/(?:embed|live|shorts)\/([\w-]{11})/)?.[1] || "";
    }
    const isTargetLang = (lang) => {
      const to = settings().subtitleTarget;
      if (!lang) return false;
      const base = (l) => l.toLowerCase().split("-")[0];
      if (to.startsWith("zh")) return base(lang) === "zh";
      return base(lang) === base(to);
    };

    // ── 提示 ──
    let noteEl = null;
    let noteTimer = null;
    function note(text, ms = 3000) {
      const p = player();
      if (!p) return;
      clearTimeout(noteTimer);
      if (!noteEl || !p.contains(noteEl)) {
        noteEl = document.createElement("div");
        noteEl.className = "dst-yt-note";
        p.appendChild(noteEl);
      }
      noteEl.textContent = text;
      noteEl.hidden = false;
      noteTimer = setTimeout(() => noteEl && (noteEl.hidden = true), ms);
    }

    // ── 控制栏按钮 ──
    function ensureButton() {
      const p = player();
      const bar = p?.querySelector(".ytp-right-controls");
      const existing = p?.querySelector(".dst-yt-btn");
      if (!settings().subtitleEnabled) {
        existing?.remove();
        return;
      }
      if (!bar || existing) return updateButton();
      const btn = document.createElement("button");
      btn.className = "ytp-button dst-yt-btn";
      btn.type = "button";
      const badge = document.createElement("span");
      badge.className = "dst-yt-badge";
      badge.textContent = "译";
      btn.appendChild(badge);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        setOn(!state.on, true);
      });
      bar.insertBefore(btn, bar.firstChild);
      updateButton();
    }
    function updateButton() {
      const btn = player()?.querySelector(".dst-yt-btn");
      if (!btn) return;
      btn.setAttribute("aria-pressed", String(state.on));
      const label = state.on ? "关闭双语字幕（DeepSeek）" : "双语字幕（DeepSeek）";
      btn.setAttribute("aria-label", label);
      btn.title = label;
    }

    // ── 开关 ──
    function setOn(on, byUser = false) {
      state.on = on;
      if (byUser) {
        try {
          chrome.storage.local.set({ ytSubOn: on });
        } catch {}
      }
      updateButton();
      if (on) {
        state.stopped = false;
        if (state.track?.videoId === currentVideoId() || (state.track && !state.track.videoId)) {
          activateTrack();
        } else {
          if (byUser) note("正在加载字幕…", 2000);
          ensureCaptions();
        }
      } else {
        stopRequests();
        player()?.classList.remove("dst-yt-on");
        renderLines("", "");
        // 字幕是我们帮忙打开的，就顺手关掉
        const cc = ccButton();
        if (state.weTurnedOnCC && cc?.getAttribute("aria-pressed") === "true") cc.click();
        state.weTurnedOnCC = false;
      }
    }

    /** 让 YouTube 加载字幕：字幕按钮没开就点一下（播放器加载字幕时 yt-hook.js 会截下来） */
    let captionTimer = null;
    /** 通过 yt-hook.js 读播放器数据：{ videoId, tracks: [{ lang, kind }] }；读不到返回 null（事件是同步分发的） */
    function captionInfo() {
      let info = null;
      const h = (e) => {
        try {
          info = JSON.parse(e.detail);
        } catch {}
      };
      document.addEventListener("dst-yt-info", h);
      document.dispatchEvent(new Event("dst-yt-query"));
      document.removeEventListener("dst-yt-info", h);
      return info;
    }
    function ensureCaptions(attempt = 0) {
      clearTimeout(captionTimer);
      if (!state.on) return;
      if (state.track && state.track.videoId === currentVideoId()) return;
      // 新版播放器在没有字幕的视频上不会把字幕按钮变灰，要看播放器数据里有没有字幕轨道
      const info = captionInfo();
      if (info && info.videoId === currentVideoId() && !info.tracks.length) {
        note("这个视频没有字幕，无法翻译", 4000);
        return;
      }
      const cc = ccButton();
      const unavailable = cc && (cc.getAttribute("aria-disabled") === "true" || getComputedStyle(cc).display === "none");
      if (!cc || unavailable) {
        // 播放器可能还没准备好，多等一会儿；还是没有就是这个视频没有字幕
        if (attempt < 8) captionTimer = setTimeout(() => ensureCaptions(attempt + 1), 600);
        else if (unavailable) note("这个视频没有字幕，无法翻译", 4000);
        return;
      }
      if (cc.getAttribute("aria-pressed") !== "true") {
        cc.click();
        state.weTurnedOnCC = true;
      } else if (attempt === 4) {
        // 字幕开着却没收到（比如在扩展更新前就加载过了）：关掉再打开，让播放器重新请求
        cc.click();
        setTimeout(() => cc.click(), 300);
      }
      if (attempt < 8) captionTimer = setTimeout(() => ensureCaptions(attempt + 1), 800);
    }

    // ── 收到字幕 ──
    document.addEventListener("dst-yt-timedtext", (e) => {
      let item;
      try {
        item = JSON.parse(e.detail);
      } catch {
        return;
      }
      const track = SUB.parseTrack(item.url, item.text);
      if (!track.segments.length) return;
      // 用视频自带的目标语言字幕时，原文也按原来的每一条显示，两边的时间更容易对上（自动字幕没法这样，还是用合成的句子）
      track.rawLines = track.asr ? null : SUB.parseLines(item.text);
      track.official = null; // { lang, lines }：视频自带的目标语言字幕
      track.officialState = ""; // "" 还没找 / pending 正在下载 / done 在用 / none 没有可用的
      const vid = currentVideoId();
      if (track.videoId && vid && track.videoId !== vid) return; // 别的视频（如预览）的字幕
      const same =
        state.track &&
        state.track.videoId === track.videoId &&
        state.track.lang === track.lang &&
        state.track.asr === track.asr &&
        state.track.segments.length === track.segments.length;
      if (same) return;
      stopRequests();
      state.track = track;
      track.skip = isTargetLang(track.lang);
      if (state.on) activateTrack();
    });
    document.dispatchEvent(new CustomEvent("dst-yt-replay"));

    function activateTrack() {
      const p = player();
      const t = state.track;
      if (!p || !t) return;
      if (t.skip) {
        // 字幕本来就是目标语言：用 YouTube 自己的字幕显示
        p.classList.remove("dst-yt-on");
        renderLines("", "");
        note("字幕已经是目标语言，不需要翻译");
        return;
      }
      p.classList.add("dst-yt-on");
      state.shownIndex = -2;
      if (!t.officialState) findOfficial(t);
      schedule();
      tick();
    }

    // ── 视频自带目标语言的人工字幕时直接用（免费，也比机器翻译准） ──
    let officialWait = null;
    document.addEventListener("dst-yt-official", (e) => {
      try {
        officialWait?.(JSON.parse(e.detail));
      } catch {}
    });
    function findOfficial(track) {
      track.officialState = "none";
      if (!settings().subtitleUseOfficial) return;
      const info = captionInfo();
      if (!info || info.videoId !== track.videoId) return;
      const to = settings().subtitleTarget;
      const cands = SUB.officialCandidates(info.tracks, to, track.lang);
      if (!cands.length) return;
      track.officialState = "pending"; // 先不翻译，等下载结果（最多几秒）
      const giveUp = () => {
        officialWait = null;
        clearTimeout(timer);
        if (state.track !== track || track.officialState !== "pending") return;
        track.officialState = "none";
        schedule();
      };
      const timer = setTimeout(giveUp, 5000);
      const tryAt = (k) => {
        if (k >= cands.length || state.track !== track) return giveUp();
        const lang = cands[k];
        officialWait = (res) => {
          if (res.videoId !== track.videoId || res.lang !== lang) return;
          officialWait = null;
          const lines = res.text ? SUB.parseLines(res.text) : [];
          let ok = lines.length >= 3;
          // 中文字幕要看实际是简体还是繁体：只标「zh」的必须对得上；
          // 标了 zh-CN 的也有上传者放的是繁体（如 3Blue1Brown），明显是另一种写法就跳过
          if (ok && to.startsWith("zh")) {
            const want = /^zh-(tw|hk|mo)|hant/i.test(to) ? "hant" : "hans";
            const got = SUB.chineseScript(lines.slice(0, 80).map((l) => l.text).join(""));
            ok = lang.toLowerCase() === "zh" ? got === want : got !== (want === "hans" ? "hant" : "hans");
          }
          if (!ok) return tryAt(k + 1);
          clearTimeout(timer);
          if (state.track !== track) return;
          track.official = { lang, lines };
          track.officialState = "done";
          stopRequests();
          state.shownIndex = -2;
          tick();
          if (state.on) note(to.startsWith("zh") ? "这个视频有官方中文字幕，直接使用（不消耗 API）" : `这个视频有官方字幕（${lang}），直接使用（不消耗 API）`, 3500);
        };
        document.dispatchEvent(new CustomEvent("dst-yt-fetch", { detail: JSON.stringify({ videoId: track.videoId, lang }) }));
      };
      tryAt(0);
    }

    // ── 翻译调度：从当前播放位置开始，往后翻 3 分钟；拖动进度条后从新位置开始 ──
    function schedule() {
      const t = state.track;
      const v = video();
      if (!state.on || !t || t.skip || state.stopped || !v) return;
      if (t.official || t.officialState === "pending") return; // 用视频自带的字幕，或者还在下载
      const now = v.currentTime * 1000;
      const from = Math.max(0, SUB.segmentAt(t.segments, now) >= 0 ? SUB.segmentAt(t.segments, now) : t.segments.findIndex((s) => s.start >= now));
      if (from < 0) return;
      state.queue = [];
      // 当前句往前两句也带上（刚拖动过来时能马上看到）
      for (let i = Math.max(0, from - 2); i < t.segments.length; i++) {
        const s = t.segments[i];
        if (s.start > now + AHEAD_MS) break;
        if (!s.state) state.queue.push(i);
      }
      flush();
    }

    function flush() {
      const t = state.track;
      while (state.on && !state.stopped && state.inflight < MAX_INFLIGHT && state.queue.length) {
        const batch = [];
        let chars = 0;
        while (state.queue.length && batch.length < BATCH_ITEMS) {
          const i = state.queue[0];
          const s = t.segments[i];
          if (s.state) {
            state.queue.shift();
            continue;
          }
          if (batch.length && chars + s.text.length > BATCH_CHARS) break;
          state.queue.shift();
          batch.push(i);
          chars += s.text.length;
        }
        if (batch.length) send(t, batch);
      }
    }

    function send(track, batch) {
      let port;
      try {
        port = chrome.runtime.connect({ name: "translate" });
      } catch {
        state.stopped = true;
        note("扩展已更新，请刷新页面后再用", 5000);
        return;
      }
      batch.forEach((i) => (track.segments[i].state = "loading"));
      state.inflight++;
      state.ports.add(port);
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        state.inflight--;
        state.ports.delete(port);
        try {
          port.disconnect();
        } catch {}
        if (state.track === track) {
          batch.forEach((i) => track.segments[i].state === "loading" && (track.segments[i].state = ""));
          flush();
        }
      };
      port.onMessage.addListener((msg) => {
        if (state.track !== track) return;
        if (msg.type === "item") {
          const s = track.segments[batch[msg.i]];
          if (!s) return;
          s.tr = msg.text;
          s.state = "done";
          if (state.shownIndex === batch[msg.i]) state.shownIndex = -2; // 正在显示的这句，刷新一下
        } else if (msg.type === "done") {
          for (const k of msg.missing || []) {
            const s = track.segments[batch[k]];
            if (!s) continue;
            s.attempts = (s.attempts || 0) + 1;
            s.state = s.attempts >= 2 ? "failed" : "";
            if (!s.state) state.queue.unshift(batch[k]);
          }
          finish();
        } else if (msg.type === "error") {
          finish();
          if (msg.needKey) {
            state.stopped = true;
            note("还没有填写 DeepSeek API Key，请在扩展设置里填写", 6000);
          } else note(`字幕翻译失败：${msg.message}`, 5000);
        }
      });
      port.onDisconnect.addListener(finish);
      port.postMessage({
        type: "batch",
        kind: "subtitle",
        title: document.title.replace(/\s*-\s*YouTube\s*$/, ""),
        items: batch.map((i) => track.segments[i].text),
        to: settings().subtitleTarget,
      });
    }

    function stopRequests() {
      for (const port of state.ports) {
        try {
          port.disconnect();
        } catch {}
      }
      state.ports.clear();
      state.inflight = 0;
      state.queue = [];
      if (state.track) state.track.segments.forEach((s) => s.state === "loading" && (s.state = ""));
    }

    // ── 显示 ──
    let subsEl = null;
    let trLine = null;
    let srcLine = null;
    function ensureOverlay() {
      const p = player();
      if (!p) return null;
      if (subsEl && p.contains(subsEl)) return subsEl;
      subsEl = document.createElement("div");
      subsEl.className = "dst-yt-subs notranslate";
      subsEl.setAttribute("translate", "no");
      trLine = document.createElement("div");
      trLine.className = "dst-yt-tr";
      trLine.appendChild(document.createElement("span"));
      srcLine = document.createElement("div");
      srcLine.className = "dst-yt-src";
      srcLine.appendChild(document.createElement("span"));
      subsEl.append(trLine, srcLine);
      p.appendChild(subsEl);
      applyStyle();
      // 字号跟着播放器大小变（全屏时更大）
      new ResizeObserver(() => {
        const h = p.clientHeight || 360;
        subsEl.style.setProperty("--dst-yt-fs", Math.round(Math.min(36, Math.max(14, h * 0.045))) + "px");
      }).observe(p);
      return subsEl;
    }

    /** 按设置应用字号、颜色、背景、粗细 */
    function applyStyle() {
      if (!subsEl) return;
      const s = settings();
      const color = (v, d) => (/^#[0-9a-f]{6}$/i.test(v || "") ? v : d);
      const num = (v, min, max, d) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
      };
      const bg = num(s.subtitleBgOpacity, 0, 100, 75) / 100;
      subsEl.style.setProperty("--dst-yt-scale", String(num(s.subtitleFontScale, 50, 250, 100) / 100));
      subsEl.style.setProperty("--dst-yt-tr-color", color(s.subtitleTrColor, "#ffffff"));
      subsEl.style.setProperty("--dst-yt-src-color", color(s.subtitleSrcColor, "#e6e6e6"));
      subsEl.style.setProperty("--dst-yt-bg", `rgba(8, 8, 8, ${bg})`);
      subsEl.style.setProperty("--dst-yt-weight", s.subtitleBold ? "700" : "400");
      // 背景很淡时加描边阴影，浅色画面上也看得清
      subsEl.style.setProperty("--dst-yt-shadow", bg < 0.35 ? "0 0 2px #000, 0 0 3px #000, 1px 1px 2px #000" : "none");
    }

    function renderLines(tr, src) {
      if (!subsEl && !tr && !src) return;
      if (!ensureOverlay()) return;
      trLine.firstChild.textContent = tr;
      srcLine.firstChild.textContent = src;
      trLine.hidden = !tr;
      srcLine.hidden = !src;
    }

    function tick() {
      const t = state.track;
      const v = video();
      if (!state.on || !t || t.skip || !v) return;
      if (t.official) {
        // 自带字幕和原文各按各的时间显示
        const ms = v.currentTime * 1000;
        const srcLines = t.rawLines?.length ? t.rawLines : t.segments;
        const j = SUB.segmentAt(t.official.lines, ms);
        const k = SUB.segmentAt(srcLines, ms);
        const key = j + ":" + k;
        if (key === state.shownIndex) return;
        state.shownIndex = key;
        const tr = j >= 0 ? t.official.lines[j].text : "";
        const src = k >= 0 ? srcLines[k].text : "";
        if (settings().subtitleDisplay === "translationOnly") renderLines(tr, "");
        else renderLines(tr, src);
        return;
      }
      const i = SUB.segmentAt(t.segments, v.currentTime * 1000);
      if (i === state.shownIndex) return;
      state.shownIndex = i;
      if (i < 0) return renderLines("", "");
      const s = t.segments[i];
      const tr = s.state === "done" ? s.tr : "";
      if (settings().subtitleDisplay === "translationOnly") renderLines(tr || s.text, "");
      else renderLines(tr, s.text);
      // 播放到还没翻译的地方（比如直接拖过来）：马上从这里开始翻
      if (!s.state && !state.stopped) schedule();
    }

    // 播放时每帧检查一次该显示哪一句（二分查找，很便宜）
    let raf = 0;
    const loop = () => {
      tick();
      raf = requestAnimationFrame(loop);
    };
    document.addEventListener(
      "play",
      (e) => {
        if (e.target === video() && !raf) raf = requestAnimationFrame(loop);
      },
      true
    );
    document.addEventListener(
      "pause",
      (e) => {
        if (e.target === video()) {
          cancelAnimationFrame(raf);
          raf = 0;
          tick();
        }
      },
      true
    );
    document.addEventListener(
      "seeked",
      (e) => {
        if (e.target !== video()) return;
        state.shownIndex = -2;
        tick();
        schedule();
      },
      true
    );
    document.addEventListener(
      "timeupdate",
      (e) => {
        if (e.target !== video()) return;
        tick(); // 标签页在后台时浏览器会暂停逐帧回调，这里兜底
        if (!raf && !video().paused) raf = requestAnimationFrame(loop); // 扩展加载前视频就已经在播放
        // 每隔一段时间把往后 3 分钟里还没翻的排进队列
        const now = Date.now();
        if (now - (state.lastSchedule || 0) > 10000) {
          state.lastSchedule = now;
          schedule();
        }
      },
      true
    );

    // ── 换视频（YouTube 是单页应用，不刷新页面） ──
    function onNavigate() {
      const vid = currentVideoId();
      if (state.track && state.track.videoId && state.track.videoId !== vid) {
        stopRequests();
        state.track = null;
        renderLines("", "");
        player()?.classList.remove("dst-yt-on");
      }
      ensureButton();
      if (state.on) {
        state.weTurnedOnCC = state.weTurnedOnCC && ccButton()?.getAttribute("aria-pressed") === "true";
        ensureCaptions();
      }
    }
    document.addEventListener("yt-navigate-finish", onNavigate);
    // 控制栏可能晚出现或被重建
    setInterval(ensureButton, 2000);

    // ── 设置变化 ──
    api.onSettings((changes) => {
      if (Object.keys(changes).some((k) => /^subtitle(FontScale|TrColor|SrcColor|BgOpacity|Bold)$/.test(k))) applyStyle();
      if (changes.subtitleEnabled) {
        ensureButton();
        if (!settings().subtitleEnabled && state.on) setOn(false);
      }
      if ((changes.subtitleTarget || changes.subtitleUseOfficial) && state.track) {
        stopRequests();
        state.track.official = null;
        state.track.officialState = "";
        state.track.segments.forEach((s) => {
          s.state = "";
          s.tr = "";
          s.attempts = 0;
        });
        state.track.skip = isTargetLang(state.track.lang);
        if (state.on) activateTrack();
      }
      if (changes.subtitleDisplay) {
        state.shownIndex = -2;
        tick();
      }
    });

    // 上次打开过双语字幕，这次继续打开
    api.settingsReady.then(() => {
      ensureButton();
      try {
        chrome.storage.local.get({ ytSubOn: false }, (s) => {
          if (s?.ytSubOn && settings().subtitleEnabled) setOn(true);
        });
      } catch {}
    });

    // 给测试页用
    window.__dstYt = { state, tick, schedule };
  }
})();
