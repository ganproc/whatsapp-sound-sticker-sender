# WhatsApp Sound Sticker Sender (unofficial)

Chrome extension for WhatsApp Web. Sends a sticker (animated .webp) with an audio track (.ogg Opus)
to the open chat. Make both files with https://ganproc.github.io/sticker-sound-maker/

Install: chrome://extensions -> Developer mode -> Load unpacked -> pick this folder. Reload WhatsApp Web.
Use: click the green "Sound sticker" button (bottom right), pick both files, open a chat, Send.

How it works: a page-context script (page.js) finds WhatsApp's internal modules, forces the client-side
sound-sticker flags on in this tab, uploads the audio by sending it as a voice note to your own
"Message yourself" chat (delete it afterwards), and sends the sticker with that audio descriptor
attached as stickerMessage.audioMessage.

Unofficial. It depends on WhatsApp internals and can break on any update. Recipients need sound
sticker support on their side to hear it.
