// Isolated-world script: draws the panel, reads the two files, hands them to page.js.
(() => {
  const s = document.createElement("script");
  s.src = chrome.runtime.getURL("page.js");
  document.documentElement.appendChild(s);

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      *{box-sizing:border-box;font:13px system-ui,sans-serif}
      #fab{background:#25d366;color:#fff;border:0;border-radius:24px;padding:10px 16px;cursor:pointer;box-shadow:0 2px 8px #0004}
      #box{display:none;width:300px;background:#fff;color:#111;border-radius:12px;padding:12px;box-shadow:0 4px 20px #0005}
      label{display:block;margin:8px 0 2px;font-weight:600}
      input[type=file]{width:100%}
      #go{margin-top:10px;width:100%;background:#25d366;color:#fff;border:0;border-radius:8px;padding:9px;cursor:pointer}
      #go:disabled{opacity:.5}
      #log{margin-top:8px;max-height:140px;overflow:auto;white-space:pre-wrap;background:#f3f3f3;border-radius:6px;padding:6px;font:11px ui-monospace,monospace}
      small{color:#666}
    </style>
    <button id="fab">Sound sticker</button>
    <div id="box">
      <b>Send sound sticker</b><br><small>Sends to the chat that is open right now.</small>
      <label>Sticker (.webp)</label><input id="img" type="file" accept="image/webp">
      <label>Sound (.ogg)</label><input id="snd" type="file" accept="audio/ogg,.ogg,.opus">
      <button id="go">Send to open chat</button>
      <div id="log"></div>
    </div>`;
  document.body.appendChild(host);
  const $ = (id) => root.getElementById(id);
  const log = (m) => { $("log").textContent += m + "\n"; $("log").scrollTop = 1e9; };
  $("fab").onclick = () => { $("box").style.display = $("box").style.display === "block" ? "none" : "block"; };

  $("go").onclick = async () => {
    const img = $("img").files[0], snd = $("snd").files[0];
    if (!img || !snd) return log("Pick both files.");
    $("go").disabled = true; $("log").textContent = "";
    window.postMessage({
      src: "sss-content", cmd: "send",
      img: await img.arrayBuffer(), snd: await snd.arrayBuffer(),
      sndType: snd.type || "audio/ogg; codecs=opus",
    }, "*");
  };
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.src !== "sss-page") return;
    if (e.data.log) log(e.data.log);
    if (e.data.done) $("go").disabled = false;
  });
})();
