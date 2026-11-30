# WhatsApp Sound Sticker Sender (unofficial)

Chrome extension for WhatsApp Web. Drop a short video into the side panel. It converts the video to a
512x512 animated WebP (under 500 KB) plus an Ogg Opus clip, then sends them as a sticker with sound to the
chat that is open in WhatsApp Web. The converter (ffmpeg.wasm) is bundled, so it works offline.

Install: chrome://extensions -> Developer mode -> Load unpacked -> pick the folder that has manifest.json.
Use: reload WhatsApp Web, open a chat, click the extension's toolbar icon (side panel opens), drop a video,
check the preview, click Send. Tick "Send automatically" to skip the click.

How the send works: page.js (page context) forces the client-side sound-sticker flags on in this tab, uploads the
audio by sending it as a voice note to your own "Message yourself" chat (delete it afterwards), and sends the
sticker with that audio descriptor attached.

panel-src/ is the panel source (Vite + TypeScript). The built output is committed in panel/.
Rebuild: cd panel-src && npm install && npm run build
The encoder wasm is stored gzipped as panel/assets/1-core.wasm.gz (the raw file is 32 MB, over GitHub's 25 MB upload cap)
and unpacked by the panel at runtime. After a rebuild, gzip -9 the new panel/assets/ffmpeg-core-*.wasm to that name.

Unofficial. It depends on WhatsApp internals and can break on any update. Recipients need sound sticker
support on their side to hear it.
