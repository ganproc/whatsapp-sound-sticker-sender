import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile } from "@ffmpeg/util";
import coreURL from "@ffmpeg/core?url";
// The gzipped wasm lives at panel/assets/1-core.wasm.gz (GitHub's web upload prefixes uploads with "1-").
const wasmGzURL = new URL("./1-core.wasm.gz", import.meta.url).href;

export const MAX_SECONDS = 10;
export const MAX_IMAGE_BYTES = 500_000; // WhatsApp animated sticker limit is 500 KB; stay under it.
export const SIZE = 512;

export type Fit = "fit" | "fill";
export interface Options { start: number; fit: Fit }
export interface ImageResult { blob: Blob; fps: number; quality: number; seconds: number }
export interface AudioResult { blob: Blob; seconds: number }
export type Report = (fraction: number, message: string) => void;

let ff: FFmpeg | null = null;
let current: Report = () => {};
let stage = { base: 0, span: 1 };

async function load(): Promise<FFmpeg> {
  if (ff) return ff;
  const f = new FFmpeg();
  f.on("progress", ({ progress }) => {
    if (progress >= 0 && progress <= 1) current(stage.base + stage.span * progress, "");
  });
  // The wasm ships gzipped (GitHub's browser upload caps files at 25 MB). Unpack it into a Blob URL.
  const res = await fetch(wasmGzURL);
  if (!res.ok || !res.body) throw new Error("Could not load the encoder (" + res.status + ")");
  const wasm = await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).blob();
  const wasmBlobURL = URL.createObjectURL(new Blob([wasm], { type: "application/wasm" }));
  await f.load({ coreURL, wasmURL: wasmBlobURL });
  ff = f;
  return f;
}

function videoFilter(fit: Fit, fps: number): string {
  const base = `fps=${fps}`;
  if (fit === "fill") {
    return `${base},scale=${SIZE}:${SIZE}:force_original_aspect_ratio=increase,crop=${SIZE}:${SIZE}`;
  }
  return `${base},scale=${SIZE}:${SIZE}:force_original_aspect_ratio=decrease,format=rgba,pad=${SIZE}:${SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
}

async function encodeWebp(f: FFmpeg, opts: Options, fps: number, quality: number): Promise<Uint8Array> {
  await f.exec([
    "-ss", String(opts.start), "-t", String(MAX_SECONDS), "-i", "in",
    "-an", "-vf", videoFilter(opts.fit, fps),
    "-c:v", "libwebp", "-lossless", "0", "-q:v", String(quality),
    "-compression_level", "4", "-loop", "0", "-y", "out.webp",
  ]);
  return (await f.readFile("out.webp")) as Uint8Array;
}

export async function makeSticker(file: File, opts: Options, report: Report): Promise<{ image: ImageResult; audio: AudioResult | null }> {
  current = report;
  const f = await load();
  const name = "in";
  await f.writeFile(name, await fetchFile(file));

  // Image: for each frame rate, binary-search the quality that fits under the size limit.
  const tiers = [15, 12, 10, 8];
  let best: { data: Uint8Array; fps: number; quality: number } | null = null;
  let tries = 0;
  const maxTries = tiers.length * 5;
  outer: for (const fps of tiers) {
    let lo = 5, hi = 85;
    let fit: { data: Uint8Array; quality: number } | null = null;
    while (lo <= hi) {
      const q = Math.round((lo + hi) / 2);
      stage = { base: (tries / maxTries) * 0.85, span: 0.85 / maxTries };
      report(stage.base, `Encoding sticker at ${fps} fps, quality ${q}`);
      const data = await encodeWebp(f, opts, fps, q);
      tries++;
      if (data.byteLength <= MAX_IMAGE_BYTES) { fit = { data, quality: q }; lo = q + 6; }
      else hi = q - 6;
      if (fit && hi - lo < 6) break;
    }
    if (fit) { best = { ...fit, fps }; break outer; }
    // Nothing fit at this frame rate even at the lowest quality: try the next, lower one.
  }
  if (!best) throw new Error("Could not get the sticker under 500 KB. Try a shorter or simpler clip.");

  const img = new Blob([best.data as BlobPart], { type: "image/webp" });
  const dur = await probeSeconds(file, opts.start);

  // Audio: mono 48 kHz Opus in an Ogg container, same window as the image.
  let audio: AudioResult | null = null;
  stage = { base: 0.9, span: 0.1 };
  report(0.9, "Extracting sound");
  try {
    const code = await f.exec([
      "-ss", String(opts.start), "-t", String(MAX_SECONDS), "-i", name,
      "-vn", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", "-y", "out.ogg",
    ]);
    if (code === 0) {
      const a = (await f.readFile("out.ogg")) as Uint8Array;
      if (a.byteLength > 1000) audio = { blob: new Blob([a as BlobPart], { type: "audio/ogg" }), seconds: dur };
    }
  } catch { audio = null; }

  await f.deleteFile(name).catch(() => {});
  report(1, "Done");
  return { image: { blob: img, fps: best.fps, quality: best.quality, seconds: dur }, audio };
}

function probeSeconds(file: File, start: number): Promise<number> {
  return new Promise((res) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.src = URL.createObjectURL(file);
    v.onloadedmetadata = () => { const d = Math.min(MAX_SECONDS, Math.max(0, v.duration - start)); URL.revokeObjectURL(v.src); res(d); };
    v.onerror = () => res(MAX_SECONDS);
  });
}
