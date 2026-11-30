// Page-world script: talks to WhatsApp Web's internal modules.
// Module names come from the Nov 2026 web build. If WhatsApp renames them, the log says which one failed.
(() => {
  const say = (log, done) => window.postMessage({ src: "sss-page", log, done }, "*");
  const req = (n) => {
    try { const m = window.require(n); if (m) return m; } catch (e) {}
    throw new Error("module not found: " + n);
  };
  const def = (m) => (m && m.default && Object.keys(m).length <= 2 ? m.default : m);

  // The sound-sticker gate is a client-side AB prop. Force it on for this tab only.
  const FORCE = new Set(["sound_stickers_consumption_enabled", "sound_stickers_creation_enabled", "sound_stickers_audio_playing_enabled"]);
  function patchGate() {
    const ab = req("WAWebABProps");
    if (ab.__sssPatched) return;
    const orig = ab.getABPropConfigValue;
    const patched = (k, ...r) => (FORCE.has(k) ? true : orig(k, ...r));
    try { ab.getABPropConfigValue = patched; }
    catch (e) { Object.defineProperty(ab, "getABPropConfigValue", { value: patched, configurable: true }); }
    ab.__sssPatched = true;
    const g = req("WAWebSoundStickerGating");
    say("gate on: consumption=" + g.isSoundStickerConsumptionEnabled());
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function opaque(buf, type) {
    const O = def(req("WAWebMediaOpaqueData"));
    return O.createFromData(new Blob([buf], { type }), type);
  }
  async function getChat(wid) {
    const C = req("WAWebCollections").Chat;
    const hit = C.get(wid);
    if (hit) return hit;
    const r = await req("WAWebFindChatAction").findOrCreateLatestChat(wid, "sound-sticker-sender");
    return (r && r.chat) || r;
  }

  // Step 1: push the audio through WhatsApp's own uploader by sending it as a voice note
  // to your own "Message yourself" chat, then copy its media descriptor.
  async function uploadAudio(buf, type) {
    const me = req("WAWebUserPrefsMeUser").getMaybeMePnUser();
    const selfChat = await getChat(me);
    const before = selfChat.msgs.length;
    const prep = req("WAWebPrepRawMedia").prepRawMedia(await opaque(buf, type), { isPtt: true });
    await prep.sendToChat({ chat: selfChat, options: {} });
    for (let i = 0; i < 60; i++) {
      const m = selfChat.msgs.last();
      if (selfChat.msgs.length > before && m && m.mediaKey && m.directPath && m.encFilehash && m.filehash) {
        return {
          deprecatedMms3Url: m.deprecatedMms3Url, directPath: m.directPath, mediaKey: m.mediaKey,
          mediaKeyTimestamp: m.mediaKeyTimestamp, filehash: m.filehash, encFilehash: m.encFilehash,
          size: m.size, duration: Math.round(m.duration || 0) || undefined,
          mimetype: m.mimetype || "audio/ogg; codecs=opus",
        };
      }
      await sleep(500);
    }
    throw new Error("audio upload did not finish (no media key on the self-chat message)");
  }

  async function send({ img, snd, sndType }) {
    patchGate();
    const chat = req("WAWebCollections").Chat.getActive();
    if (!chat) throw new Error("no open chat");
    say("target chat: " + (chat.formattedTitle || chat.id.toString()));
    say("uploading audio (via a voice note in your self chat)...");
    const stickerAudio = await uploadAudio(snd, sndType);
    say("audio ok: " + stickerAudio.size + " bytes, " + stickerAudio.mimetype);
    say("sending sticker...");
    // prepRawMedia(asSticker) redraws the image on a canvas and flattens animation.
    // Build the prep ourselves with the webp bytes untouched (what WhatsApp does for ready-made stickers).
    const MediaPrep = def(req("WAWebMediaPrep"));
    const T = req("WAWebMediaTypes").OUTWARD_TYPES;
    // Let WhatsApp's own webp parser read the animation fields, as its normal sticker path does.
    const blob = new Blob([img], { type: "image/webp" });
    const dims = await req("WAWebMediaDataUtils").getImageWidthHeightNoOpaque(blob).catch(() => ({ width: 512, height: 512 }));
    const w = await req("WAWebMediaDataUtils").parseWebpNoOpaque(blob);
    say("webp parsed: animationDuration=" + w.animationDuration + " firstFrameLength=" + w.firstFrameLength + " loop=" + w.singleLoopDuration + " " + dims.width + "x" + dims.height);
    const prep = new MediaPrep(T.STICKER, Promise.resolve({
      type: T.STICKER, mediaBlob: await opaque(img, "image/webp"), mimetype: "image/webp",
      fullWidth: dims.width, fullHeight: dims.height,
      isAnimated: w.animationDuration > 0,
      animationDuration: w.animationDuration, firstFrameLength: w.firstFrameLength,
      singleLoopDuration: w.singleLoopDuration, emojis: w.emojis,
    }));
    await prep.sendToChat({ chat, options: { stickerAudio } });
    try { const m = chat.msgs.last(); say("sent msg: isAnimated=" + (m.isAnimated ?? (m.mediaData && m.mediaData.isAnimated)) + " type=" + m.type); } catch (e) {}
    say("sent. Check the chat on your phone.");
  }

  window.addEventListener("message", async (e) => {
    if (e.source !== window || !e.data || e.data.src !== "sss-content") return;
    try { await send(e.data); }
    catch (err) { say("ERROR: " + (err && err.message || err) + (err && err.stack ? "\n" + err.stack.split("\n").slice(0, 3).join("\n") : "")); }
    say(null, true);
  });
})();
