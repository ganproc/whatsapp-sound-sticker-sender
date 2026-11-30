// Isolated-world relay: the side panel sends the converted files here, this hands them to page.js.
(() => {
  const s = document.createElement("script");
  s.src = chrome.runtime.getURL("page.js");
  document.documentElement.appendChild(s);

  const unb64 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0)).buffer;
  chrome.runtime.onMessage.addListener((m) => {
    if (!m || m.sss !== "send") return;
    window.postMessage({ src: "sss-content", cmd: "send", img: unb64(m.img), snd: unb64(m.snd), sndType: m.sndType }, "*");
  });
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.src !== "sss-page") return;
    chrome.runtime.sendMessage({ sss: "log", log: e.data.log, done: e.data.done }).catch(() => {});
  });
})();
