# WhatsApp Sound Sticker Sender

An unofficial Chrome extension (Manifest V3) that sends an animated WhatsApp sticker with an embedded sound track from WhatsApp Web. A short video is dropped into a side panel, converted locally to the two assets WhatsApp needs, and sent to the chat open in WhatsApp Web.

This document describes what the extension does, how WhatsApp represents a sound sticker, how each part was made to work, the problems found along the way, and the limits and risks.

Contents

1. Purpose and scope
2. Repository layout
3. What a sound sticker is on the wire
4. Runtime architecture
5. The feature gate and the AB prop override
6. Uploading the audio through a voice note
7. Sending the sticker without flattening the animation
8. The side panel and the bundled encoder
9. Obstacles and resolutions
10. Install and use
11. Limits, risks and compatibility
12. Maintenance notes

## 1. Purpose and scope

WhatsApp added "sound stickers": an animated sticker that carries a short audio clip. The feature is rolled out per account on the server side. On accounts without it, the in-app sticker editor offers no way to add sound, and no file can be imported that already contains sound, because a sound sticker is not a file format (section 3).

The extension composes and sends that message from WhatsApp Web, using WhatsApp Web's own internal send and upload code, so the message that leaves the browser is an ordinary sticker message with the audio field filled in.

In scope: converting a video to a 512x512 animated WebP and an Ogg Opus clip, uploading the clip, and sending the sticker with the audio attached to the open chat.

Out of scope: sticker packs, editing stickers, receiving or playing sound stickers (playback is handled by the WhatsApp client on the receiving side), any server component.

## 2. Repository layout

```
manifest.json            MV3 manifest: side panel, content script, host permission, CSP
background.js            service worker: toolbar icon opens the side panel
content.js               isolated-world content script: relay between panel and page
page.js                  page-world script: talks to WhatsApp Web internals (the core)
panel/                   built side panel (committed build output)
  index.html
  assets/index-*.js          panel logic
  assets/worker-*.js         ffmpeg.wasm worker
  assets/ffmpeg-core-*.js    ffmpeg.wasm loader glue
  assets/1-core.wasm.gz      ffmpeg wasm binary, gzipped
panel-src/               panel source (Vite + TypeScript)
  src/main.ts                UI: drop zone, preview, controls, send, log
  src/encode.ts              ffmpeg.wasm encoding and wasm loading
  vite.config.ts, package.json, package-lock.json, tsconfig.json, index.html
```

Permissions: `sidePanel`, and host permission for `https://web.whatsapp.com/*` only. The extension page CSP is `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`, which is what lets the bundled WebAssembly run. No network permission beyond WhatsApp Web, and the panel makes no network requests.

## 3. What a sound sticker is on the wire

A sound sticker is not a file and not a new message type. It is a normal sticker message (`stickerMessage` in the E2E protobuf) with an additional embedded `audioMessage`. The image and the sound are two separately uploaded media objects that one message points to.

Image part (the sticker proper):

- Animated WebP, 512x512.
- At most 500 KB for an animated sticker.
- At most 10 seconds.

Audio part (the embedded `audioMessage`):

- Ogg container with Opus audio, mono, 48 kHz.
- At most 10 seconds.
- Accepted mimetypes in the web client's allow-list: `audio/ogg; codecs=opus`, `audio/mp4`, `audio/m4a`, `audio/x-m4a`.
- Descriptor fields carried in the message: `url`, `directPath`, `mediaKey`, `mediaKeyTimestamp`, `fileSha256`, `fileEncSha256`, `fileLength`, `seconds`, `mimetype`.

The sticker half carries the usual sticker fields: `url`, `directPath`, `mediaKey`, `fileSha256`, `fileEncSha256`, `fileLength`, `mimetype`, `width`, `height`, `mediaKeyTimestamp`, `firstFrameLength`, `firstFrameSidecar`, `isAnimated`, `isLottie`, `isAvatar`, `isAiSticker`, `stickerSentTs`, `emojis`, `contextInfo`, and the nested `audioMessage`.

In the WhatsApp Web client these map to the sticker model property `stickerAudio` (a media descriptor with `deprecatedMms3Url`, `directPath`, `mediaKey`, `mediaKeyTimestamp`, `filehash`, `encFilehash`, `size`, `duration`, `mimetype`). The outgoing builder (module `WAWebStickersGenerateStickerMessageProto`) reads `stickerAudio` from the message data and writes it as `audioMessage`. The parsing side is `WAWebStickersParseStickerAudio`, and helper checks (allowed mimetypes, required key and hash fields, sendability) live in `WAWebSoundStickerUtils`.

Consequence: a browser page cannot produce one file that, when imported, yields sound. The sound exists only as a second uploaded object referenced from the message. Only a client that builds that message can send it, which is why the extension drives WhatsApp Web's own send pipeline.

## 4. Runtime architecture

Three execution contexts cooperate.

```
Side panel (extension page)       content.js (isolated world)         page.js (page world)
  drop video                         receives chrome.runtime message     reads window.require
  ffmpeg.wasm -> webp + ogg   --->   window.postMessage to page   --->   patches AB props
  base64 of both files               relays logs back                    uploads audio
  chrome.tabs.sendMessage     <---   chrome.runtime.sendMessage  <---    sends the sticker
```

- The panel cannot touch WhatsApp Web's JavaScript objects. It finds the WhatsApp Web tab (the active one if several) and sends both files base64-encoded with `chrome.tabs.sendMessage`. Base64 is used because the runtime messaging channel serializes JSON, not binary.
- `content.js` runs in the extension's isolated world. It injects `page.js` as a `<script>` element (exposed through `web_accessible_resources`) so that code executes in the page's own JavaScript world, and it forwards messages in both directions: panel to page through `window.postMessage` with `src: "sss-content"`, and page logs back to the panel with `chrome.runtime.sendMessage`.
- `page.js` runs in the page world. Only there can it reach WhatsApp Web's internal module registry, `window.require`, and the live objects (chat collection, media prep classes, AB prop store). It posts progress lines (`src: "sss-page"`) which the panel shows in its log area.

WhatsApp Web uses a module system where each internal module is addressed by name, for example `WAWebABProps`. `page.js` resolves everything through `window.require("<ModuleName>")` and throws `module not found: <name>` if a name disappears. That error message is the intended first diagnostic when a WhatsApp update renames something.

Modules and members used by `page.js`:

| Module | Used for |
| --- | --- |
| `WAWebABProps` | `getABPropConfigValue`, patched to force the gate on |
| `WAWebSoundStickerGating` | `isSoundStickerConsumptionEnabled`, read back to confirm the override |
| `WAWebCollections` | `Chat.get`, `Chat.getActive` |
| `WAWebFindChatAction` | `findOrCreateLatestChat` to open the self chat |
| `WAWebUserPrefsMeUser` | `getMaybeMePnUser`, the logged-in user's own id |
| `WAWebMediaOpaqueData` | `createFromData`, wraps a Blob in WhatsApp's opaque media type |
| `WAWebPrepRawMedia` | `prepRawMedia` for the audio voice note |
| `WAWebMediaPrep` | the `MediaPrep` class used directly for the sticker |
| `WAWebMediaTypes` | `OUTWARD_TYPES.STICKER` |
| `WAWebMediaDataUtils` | `parseWebpNoOpaque`, `getImageWidthHeightNoOpaque` |

## 5. The feature gate and the AB prop override

Whether the web client builds and accepts sound stickers is decided by three server-delivered AB props (client-side experiment flags), read through `WAWebSoundStickerGating`:

| AB prop | Meaning in the gating module |
| --- | --- |
| `sound_stickers_consumption_enabled` | master switch; the sticker builder drops the audio unless this is true |
| `sound_stickers_creation_enabled` | creation allowed (requires consumption as well) |
| `sound_stickers_audio_playing_enabled` | playback allowed (requires consumption as well) |

The gating functions call `getABPropConfigValue(name)` on the `WAWebABProps` module object each time they run. They do not cache the result. That makes a runtime override possible:

```js
const orig = ab.getABPropConfigValue;
ab.getABPropConfigValue = (k, ...r) => (FORCE.has(k) ? true : orig(k, ...r));
```

`FORCE` holds exactly the three names above. Every other prop passes through to the original function unchanged. If direct assignment fails because the property is read-only, `Object.defineProperty` with `configurable: true` is used instead. A flag (`__sssPatched`) prevents double patching. After patching, `page.js` calls `isSoundStickerConsumptionEnabled()` and logs `gate on: consumption=true`.

Effects and limits of the override:

- It lives only in the current tab's memory. Reloading WhatsApp Web discards it, and it is re-applied on the next send.
- It changes only the local client. It does not change anything on WhatsApp's servers and does not grant the account the official feature. The in-app sticker editor on the phone stays unchanged.
- It is needed because the outgoing builder checks `isSoundStickerConsumptionEnabled()` and silently omits `audioMessage` when false. Without the override, the sticker would send with no sound and no error.

## 6. Uploading the audio through a voice note

The `stickerAudio` descriptor requires a media object that WhatsApp has already encrypted and uploaded: `mediaKey`, `directPath`, `filehash` (SHA-256 of the plaintext), `encFilehash` (SHA-256 of the encrypted blob), `size`, and the mimetype. These come out of WhatsApp's upload pipeline: random media key generation, encryption, the media upload request, and hash bookkeeping. Reimplementing that in the extension would be large and fragile.

The extension instead reuses the pipeline by sending the audio as an ordinary voice note (push-to-talk audio) to the account's own "Message yourself" chat:

1. Resolve the logged-in user's id with `WAWebUserPrefsMeUser.getMaybeMePnUser()` and resolve that chat (`Chat.get`, else `findOrCreateLatestChat`).
2. Wrap the Ogg bytes with `WAWebMediaOpaqueData.createFromData(blob, mimetype)`.
3. Create a prep with `prepRawMedia(opaque, { isPtt: true })` and call `prep.sendToChat({ chat: selfChat, options: {} })`.
4. Poll the self chat's newest message (every 500 ms, up to 30 s) until it exposes `mediaKey`, `directPath`, `encFilehash` and `filehash`, which marks the upload as finished.
5. Copy its descriptor into the `stickerAudio` shape: `deprecatedMms3Url`, `directPath`, `mediaKey`, `mediaKeyTimestamp`, `filehash`, `encFilehash`, `size`, `duration` (rounded seconds), `mimetype` (default `audio/ogg; codecs=opus`).

Why this route: uploaded media on WhatsApp's servers is addressed by `directPath` plus the key and hashes. Any message that carries the same descriptor can reference the same stored blob. The voice note is therefore only a vehicle to obtain a valid, already-uploaded descriptor.

Side effect: each send leaves one voice note in the self chat. It can be deleted without affecting the sticker already sent, because the sticker message carries its own copy of the descriptor and the stored blob is referenced by path and key.

The target chat is the open chat, found with `Chat.getActive()`. If none is open, the send stops with `no open chat`.

## 7. Sending the sticker without flattening the animation

The obvious call is `prepRawMedia(opaque, { asSticker: true })`. It produced a sticker that arrived with sound but as a still image.

Cause (from the web client source): with `asSticker`, `WAWebProcessRawMedia` routes to `WAWebMediaDataUtils.processRawSticker`. That function loads the image, calls `rotateAndResize` to draw it on a canvas, and re-encodes the result with `toWebpSticker`. A canvas holds a single frame, so an animated WebP leaves that step as a one-frame still. The pipeline is built for importing plain images as stickers, not for passing through finished animated stickers.

Fix: skip that processing and build the media prep by hand, with the WebP bytes unchanged. This is the same shape the client uses when it sends an already prepared sticker (`prepSticker`):

```js
const MediaPrep = def(require("WAWebMediaPrep"));
const T = require("WAWebMediaTypes").OUTWARD_TYPES;
const prep = new MediaPrep(T.STICKER, Promise.resolve({
  type: T.STICKER, mediaBlob: opaque(webp), mimetype: "image/webp",
  fullWidth, fullHeight, isAnimated, animationDuration,
  firstFrameLength, singleLoopDuration, emojis,
}));
await prep.sendToChat({ chat, options: { stickerAudio } });
```

A first attempt with only `isAnimated: true` hardcoded still arrived static. The outgoing sticker message reads its animation flag and `firstFrameLength` from the message's media data. The normal sticker path fills those by parsing the WebP with `WAWebMediaDataUtils.parseWebpNoOpaque`, which returns:

- `animationDuration` (milliseconds; zero for a still image)
- `firstFrameLength`
- `singleLoopDuration`
- `emojis` and other sticker-maker metadata

and sets `isAnimated = animationDuration > 0`. The final version runs `parseWebpNoOpaque` and `getImageWidthHeightNoOpaque` on the file and passes all those values into the hand-built media data, which is what the working path does. The panel log prints what the parser saw (`webp parsed: animationDuration=... firstFrameLength=... loop=... WxH`) and, after the send, the resulting `isAnimated` on the new message. If `animationDuration` prints `0`, WhatsApp's own parser considers the file a still, which points at the file and not at the flags.

`options: { stickerAudio }` is passed through `sendToChat` into the client's shared media send function (`sendMediaMsgToChat`), which copies `stickerAudio` into the outgoing message data. From there the proto builder from section 3 emits `audioMessage`.

Scope of the bypass: stickers are sent as plain WebP with the WebP's own metadata. Nothing else in the send path is altered.

## 8. The side panel and the bundled encoder

The toolbar icon opens a Chrome side panel (`background.js` sets `openPanelOnActionClick`). The panel is a small Vite + TypeScript app:

- Drop a video anywhere on the panel, or click to choose one. Non-video files are rejected with a log line.
- A live preview plays the chosen 10-second window with a square frame. A Fit/Fill toggle chooses between letterboxing and cropping to a square. A start slider chooses where the 10-second window begins.
- A video is converted automatically after it is chosen, and again on request after settings change.
- Results show the sticker, the audio player, size and frame rate. A "Send automatically" option sends right after conversion. A log area shows the progress lines from `page.js`.

Encoding (`src/encode.ts`) uses ffmpeg compiled to WebAssembly (`@ffmpeg/ffmpeg` 0.12.15, `@ffmpeg/core` 0.12.10), running in a worker inside the panel:

- Sticker: filter `fps=N`, then scale to 512x512. Fit mode scales down preserving aspect, pads with transparent RGBA. Fill mode scales up and crops. Encoded with `libwebp` lossy, `-loop 0`, compression level 4, no audio.
- Size fitting: a binary search over quality for each frame rate tier (15, 12, 10, 8 fps) finds the highest quality that stays at or below 500,000 bytes. The first tier that fits wins. If none fits, the conversion fails with a message suggesting a shorter or simpler clip.
- Audio: `-vn -ac 1 -ar 48000 -c:a libopus -b:a 32k` into an Ogg container over the same window. If the source has no audio track, conversion still yields the sticker and the send is refused with a log line, since a sound sticker needs a sound.
- The window is capped at 10 seconds in both outputs.

Everything runs locally in the panel. No video or output leaves the machine except the final WhatsApp send.

### The 25 MB upload limit and the gzipped wasm

The ffmpeg WebAssembly binary is 32,232,419 bytes. GitHub's web upload and web file editor reject single files above 25 MB, and only that browser route was available for publishing. The repository therefore stores the binary gzipped as `panel/assets/1-core.wasm.gz` (10,257,774 bytes). Decompressing yields a byte-identical wasm (SHA-256 `9f57947a5bd530d8f00c5b3f2cb2a3492faa7e5d823315342d6a8656d0a6b7b7`).

At runtime the panel does:

```ts
const res = await fetch(wasmGzURL);
const wasm = await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).blob();
const wasmBlobURL = URL.createObjectURL(new Blob([wasm], { type: "application/wasm" }));
await ffmpeg.load({ coreURL, wasmURL: wasmBlobURL });
```

`DecompressionStream` is built into Chrome, so no library is needed, and the file is fetched from the extension package itself. A remote copy was rejected on purpose: loading executable code from a network origin would complicate the CSP and create a supply-chain exposure.

The name has a `1-` prefix because the upload tool used for publishing prefixes uploaded files with a counter. The code points at that exact name instead of renaming a binary file, which the web UI cannot do.

Rebuilding: `cd panel-src && npm install && npm run build` writes to `../panel`. The build emits the raw `ffmpeg-core-*.wasm`. To keep the repository layout, gzip it with `gzip -9` to `panel/assets/1-core.wasm.gz` and delete the raw file.

## 9. Obstacles and resolutions

| # | Obstacle | Cause | Resolution |
| --- | --- | --- | --- |
| 1 | No "Add sound" option in WhatsApp's editor | The feature is enabled per account on the server, and importing a finished WebP does not go through that editor path | Bypass the editor: send the message from WhatsApp Web with the audio descriptor attached |
| 2 | Sticker sent with no audio and no error | The outgoing builder checks `isSoundStickerConsumptionEnabled()` and silently drops `audioMessage` when false | Override the three `sound_stickers_*` AB props in the page context |
| 3 | Needed an uploaded audio descriptor | Upload, encryption and hashing are internal to WhatsApp Web | Send the clip as a voice note to the self chat, copy its descriptor |
| 4 | `this.findImpl is not a function` on the self chat lookup | `Chat.find` is wired through internal instance state that is not valid when the collection is used this way; the call failed before any upload | Use `Chat.get(id)` first, and for an unloaded chat `WAWebFindChatAction.findOrCreateLatestChat`, whose result carries `.chat` |
| 5 | Sticker arrived static | `prepRawMedia(asSticker)` redraws the image on a canvas, which keeps one frame | Build `MediaPrep` directly with the untouched WebP |
| 6 | Still static after hardcoding `isAnimated: true` | The message reads the animation flag and `firstFrameLength` from media data that the normal path derives from parsing the WebP | Run `parseWebpNoOpaque` and pass `animationDuration`, `firstFrameLength`, `singleLoopDuration`, `emojis` and real width and height |
| 7 | A 32 MB wasm cannot be uploaded to GitHub through the browser | 25 MB per-file cap | Store gzipped (10.2 MB), decompress with `DecompressionStream` into a Blob URL |
| 8 | A `.zip` could not be delivered through WhatsApp | WhatsApp rejects zip attachments | Publish the source as a public repository and use GitHub's Download ZIP |
| 9 | Upload tool renamed files with a numeric prefix | The upload helper stages files as `N-name` | Text files were created through the web editor under their real names or renamed there; the binary keeps the prefix and the code references it |

Diagnostics added along the way, all visible in the panel log: `gate on: consumption=...`, `target chat: ...`, the audio upload result with byte size and mimetype, `webp parsed: ...`, and `sent msg: isAnimated=... type=...`. Errors print the message and the first stack frames, and `module not found: <name>` names a renamed internal module.

## 10. Install and use

Install:

1. On the repository page choose Code, then Download ZIP, and unzip. GitHub nests the files in a folder named `whatsapp-sound-sticker-sender-main`.
2. Open `chrome://extensions` and turn on Developer mode.
3. Choose Load unpacked and select the folder that contains `manifest.json`.
4. Reload any open WhatsApp Web tab so the content script is attached. After an update to the files, use the reload button on the extension card and reload WhatsApp Web again.

Use:

1. Open WhatsApp Web (`https://web.whatsapp.com/`) and open the target chat.
2. Click the extension's toolbar icon. The side panel opens.
3. Drop a short video onto the panel. A sticker and a sound clip are produced automatically.
4. Check the preview, adjust the start time or Fit/Fill if needed, then choose Send, or tick "Send automatically" for a one-step flow.
5. The log shows the steps. The sticker appears in the chat with an audio indicator on the sender's side.
6. Delete the extra voice note in the "Message yourself" chat if it is not wanted.

## 11. Limits, risks and compatibility

- Unofficial. The extension depends on WhatsApp Web's internal module names and function signatures. Any WhatsApp Web update can rename or change them. Failures are expected to surface as `module not found: ...` or a different thrown error in the panel log. The module names in this document come from the web build current at the time of writing (November 2026).
- Account risk. Overriding client-side flags and sending messages through internal functions is not an officially supported use of WhatsApp. It can conflict with WhatsApp's terms and automated abuse detection, and the possibility of account restrictions cannot be excluded. Use is at the account owner's own risk.
- Receivers. The sound is carried in the message, but the receiving client decides whether to show the audio control and play it. Receivers whose clients lack the feature may see a plain sticker. Playback shows an audio icon the receiver taps, and the clip loops a few times and stops (observed behavior of the official feature, not enforced by this code).
- Server side checks are not under the extension's control. If WhatsApp starts rejecting sound stickers from accounts that do not have the feature, the send path stops working even if the code is unchanged.
- Self chat side effect. One voice note per send is left in the "Message yourself" chat.
- Size ceilings. Sticker at most 500 KB and 10 s, audio at most 10 s. Heavy or long source clips may force a lower frame rate or quality tier.
- Sound is required. A video without an audio track produces only a sticker, and the send is refused.
- First encode loads and decompresses roughly 32 MB of WebAssembly, which takes a few seconds.
- Privacy. Conversion happens locally. The extension requests access to `web.whatsapp.com` only and sends nothing elsewhere.
- Browser. Chrome with side panel support (Chromium 114 or newer) and `DecompressionStream` support.

## 12. Maintenance notes

- All WhatsApp-specific code is in `page.js`. A break there is fixed by finding the new module or member name in the current WhatsApp Web bundle (search for `stickerAudio`, `SoundStickerGating`, `processRawSticker`, `sendMediaMsgToChat`, `WAWebFindChatAction`).
- If the panel shows "Could not load the encoder (404)", the wasm path in `src/encode.ts` and the file name under `panel/assets/` have drifted apart.
- If the sticker is static again, check the `webp parsed:` log line first. `animationDuration=0` means the input file lacks animation. A positive value with a static result points at the media data handed to `MediaPrep`.
- The feature flags can be removed from the override list once WhatsApp enables the feature for the account; the rest of the pipeline (audio upload through a voice note, direct `MediaPrep`) keeps working.
