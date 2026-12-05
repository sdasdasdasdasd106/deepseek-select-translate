// 运行在 YouTube 网页自己的环境里（manifest 里 world: "MAIN"），只做一件事：
// 播放器加载字幕（/api/timedtext）时，把字幕内容复制一份交给扩展的 youtube.js。
// YouTube 不允许外部直接下载字幕文件，所以只能在播放器自己请求时截下来。
(() => {
  if (window.__dstYtHook) return;
  window.__dstYtHook = true;

  const recent = []; // 最近几条字幕，扩展脚本晚加载时可以重放
  const absolute = (url) => {
    try {
      return new URL(url, location.href).href;
    } catch {
      return String(url);
    }
  };
  const isTimedtext = (url) => typeof url === "string" && absolute(url).includes("/api/timedtext");
  function emit(url, text) {
    if (!text || typeof text !== "string") return;
    const item = { url: absolute(url), text };
    recent.push(item);
    if (recent.length > 3) recent.shift();
    document.dispatchEvent(new CustomEvent("dst-yt-timedtext", { detail: JSON.stringify(item) }));
  }
  document.addEventListener("dst-yt-replay", () => {
    for (const item of recent) document.dispatchEvent(new CustomEvent("dst-yt-timedtext", { detail: JSON.stringify(item) }));
  });
  // 扩展问「这个视频有没有字幕」：从播放器数据里读字幕轨道列表（扩展脚本自己读不到网页里的变量）
  document.addEventListener("dst-yt-query", () => {
    let info = null;
    try {
      const pr = document.querySelector("#movie_player")?.getPlayerResponse?.();
      if (pr?.videoDetails?.videoId) {
        const tracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
        info = { videoId: pr.videoDetails.videoId, tracks: tracks.map((t) => ({ lang: t.languageCode, kind: t.kind || "" })) };
      }
    } catch {}
    document.dispatchEvent(new CustomEvent("dst-yt-info", { detail: JSON.stringify(info) }));
  });
  // 扩展要视频自带的另一种语言字幕：拿播放器刚才请求字幕的地址（带有 YouTube 要求的验证参数），只换语言再请求一次。
  // 用原始的 fetch，免得被当成播放器正在显示的字幕。
  document.addEventListener("dst-yt-fetch", (e) => {
    let req;
    try {
      req = JSON.parse(e.detail);
    } catch {
      return;
    }
    const reply = (text, error = "") =>
      document.dispatchEvent(new CustomEvent("dst-yt-official", { detail: JSON.stringify({ videoId: req.videoId, lang: req.lang, text, error }) }));
    const base = [...recent].reverse().find((it) => new URL(it.url).searchParams.get("v") === req.videoId);
    if (!base) return reply("", "no-base");
    const u = new URL(base.url);
    u.searchParams.set("lang", req.lang);
    for (const k of ["kind", "tlang", "name"]) u.searchParams.delete(k);
    fetch0(u.href, { credentials: "include" })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error("HTTP " + r.status))))
      .then((text) => reply(text))
      .catch((err) => reply("", String(err?.message || err)));
  });

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__dstUrl = String(url);
    return open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    if (isTimedtext(this.__dstUrl)) {
      this.addEventListener("load", () => {
        try {
          const r = this.responseType === "json" ? JSON.stringify(this.response) : this.responseType === "" || this.responseType === "text" ? this.responseText : "";
          emit(this.__dstUrl, r);
        } catch {}
      });
    }
    return send.apply(this, arguments);
  };

  const fetch0 = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
    const p = fetch0.apply(this, arguments);
    if (isTimedtext(url)) {
      p.then((res) => res.clone().text())
        .then((text) => emit(url, text))
        .catch(() => {});
    }
    return p;
  };
})();
