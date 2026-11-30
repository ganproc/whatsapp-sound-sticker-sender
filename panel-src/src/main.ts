import { makeSticker, MAX_SECONDS, type Fit } from "./encode";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const drop = $("drop"), fileInput = $<HTMLInputElement>("file"), editor = $("editor"), preview = $<HTMLVideoElement>("preview");
const start = $<HTMLInputElement>("start"), startOut = $("startOut"), lenInfo = $("lenInfo"), go = $<HTMLButtonElement>("go");
const progress = $("progress"), barFill = $("barFill"), status = $("status"), result = $("result");
const outImg = $<HTMLImageElement>("outImg"), outAudio = $<HTMLAudioElement>("outAudio"), meta = $("meta");
const sendBtn = $<HTMLButtonElement>("send"), auto = $<HTMLInputElement>("auto"), logEl = $("log"), frame = $("frame");

let file: File | null = null, duration = 0, running = false;
let img: Blob | null = null, snd: Blob | null = null;
const log = (m: string) => { logEl.textContent += m + "\n"; logEl.scrollTop = 1e9; };
const kb = (n: number) => `${(n / 1000).toFixed(1)} KB`;

function pick(f: File | undefined) {
  if (!f) return;
  if (!f.type.startsWith("video/")) { log("That is not a video file."); return; }
  file = f; result.hidden = true;
  preview.src = URL.createObjectURL(f);
  preview.onloadedmetadata = () => {
    duration = preview.duration;
    start.max = String(Math.max(0, duration - 0.1).toFixed(1)); start.value = "0";
    updateStart(); editor.hidden = false; drop.hidden = true; void run();
  };
}
function updateStart() {
  const s = Number(start.value);
  startOut.textContent = `${s.toFixed(1)}s`;
  lenInfo.textContent = `Clip ${Math.min(MAX_SECONDS, duration - s).toFixed(1)}s of ${duration.toFixed(1)}s`;
  preview.currentTime = s;
}
start.addEventListener("input", updateStart);
start.addEventListener("change", () => preview.play().catch(() => {}));
document.querySelectorAll('input[name="fit"]').forEach((r) => r.addEventListener("change", () => {
  frame.classList.toggle("fill", (r as HTMLInputElement).value === "fill" && (r as HTMLInputElement).checked);
}));
preview.addEventListener("timeupdate", () => {
  const s = Number(start.value);
  if (preview.currentTime > s + MAX_SECONDS || preview.currentTime < s - 0.3) preview.currentTime = s;
});
window.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
window.addEventListener("dragleave", () => drop.classList.remove("over"));
window.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); pick(e.dataTransfer?.files[0]); });
fileInput.addEventListener("change", () => pick(fileInput.files?.[0]));
go.addEventListener("click", () => void run());

async function run() {
  if (!file || running) return;
  running = true; go.disabled = true; sendBtn.disabled = true;
  result.hidden = true; progress.hidden = false; barFill.style.width = "0%";
  status.textContent = "Loading encoder...";
  const fit = (document.querySelector('input[name="fit"]:checked') as HTMLInputElement).value as Fit;
  try {
    const r = await makeSticker(file, { start: Number(start.value), fit }, (frac, msg) => {
      barFill.style.width = `${Math.round(frac * 100)}%`;
      if (msg) status.textContent = msg;
    });
    img = r.image.blob; snd = r.audio ? r.audio.blob : null;
    outImg.src = URL.createObjectURL(img);
    meta.textContent = `Animated WebP ${kb(img.size)}, ${r.image.seconds.toFixed(1)}s at ${r.image.fps} fps. ` + (snd ? `Sound ${kb(snd.size)}.` : "No audio track in this video.");
    if (snd) { outAudio.src = URL.createObjectURL(snd); outAudio.hidden = false; } else outAudio.hidden = true;
    result.hidden = false; progress.hidden = true;
    if (auto.checked) await send();
  } catch (err) {
    status.textContent = `Failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally { running = false; go.disabled = false; sendBtn.disabled = false; }
}

function b64(buf: ArrayBuffer): string {
  let s = ""; const u = new Uint8Array(buf);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
async function send() {
  if (!img) return;
  if (!snd) { log("This video has no sound. A sound sticker needs an audio track."); return; }
  sendBtn.disabled = true;
  const tabs = await chrome.tabs.query({ url: "https://web.whatsapp.com/*" });
  const tab = tabs.find((t) => t.active) || tabs[0];
  if (!tab || !tab.id) { log("Open WhatsApp Web in a tab first."); sendBtn.disabled = false; return; }
  logEl.textContent = "";
  try {
    await chrome.tabs.sendMessage(tab.id, { sss: "send", img: b64(await img.arrayBuffer()), snd: b64(await snd.arrayBuffer()), sndType: "audio/ogg; codecs=opus" });
  } catch (e) { log("Could not reach WhatsApp Web. Reload that tab once, then try again."); sendBtn.disabled = false; }
}
sendBtn.addEventListener("click", () => void send());
chrome.runtime.onMessage.addListener((m) => {
  if (!m || m.sss !== "log") return;
  if (m.log) log(m.log);
  if (m.done) sendBtn.disabled = false;
});
