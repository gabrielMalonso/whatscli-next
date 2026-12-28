# Photos, stickers and audio

`src/media` shows them inside a message. Playing an audio or opening a photo marks nothing and tells nobody: the app does not say who listened to what.

## What it does

- **Photos** take their place from the size the sender declared, before the file comes, so nothing moves while reading. Meanwhile the tiny preview that came with the message is there, blurred. A click opens the photo over the window; the arrows go through the photos of the messages already loaded, and Esc closes it.
- **Stickers** have no bubble and do not open. Animated stickers of the newer kind (`lottieStickerMessage`) stay a line of words: the runtime cannot download them.
- **Audio**: play, pause, a waveform to click on, and the speeds 1×, 1.5× and 2×. One plays at a time, and it stops on leaving the conversation.
- **View-once messages** say "Abra no celular para ver", and their file is never asked for.

Photos, stickers and voice messages come by themselves when they are on screen or less than a screen away. An audio file, which can be large, waits for a click. What leaves the screen before it came is cancelled.

## When a file does not come

| It says                                              | And offers       |
| ---------------------------------------------------- | ---------------- |
| Não foi possível baixar.                             | Tentar de novo   |
| Não está mais no servidor.                           | Pedir ao celular |
| O celular não respondeu a tempo. …ainda pode chegar. | Tentar de novo   |
| Não está mais disponível.                            |                  |
| Este formato não abre aqui. Veja no celular.         |                  |
| Atualize o runtime desta conta para ver aqui.        |                  |

Only that click asks the phone, which can take up to a minute. When the runtime is already streaming all it can, the app waits and asks again by itself. The last one is a runtime from before [media over the socket](../../../docs/internals/overview.md#media-over-the-socket); the rest of the app works with it.

## Where the bytes go

The runtime streams the file, the bridge holds it until its last line says that it is whole, and the page keeps it as a `blob:` address. It is never written to disk by the app, on either machine.

The type comes from the file's own first bytes, in `crates/bridge/src/media.rs`: JPEG, PNG, WebP and GIF as images; Ogg, MP4, MP3 and AAC as audio. What the sender said about the type is not used, so nothing else, such as SVG or HTML, reaches the page.

Each account brings two files at once, apart from its reads. It keeps up to 32 MB that are not on screen, and lets go of them when another chat opens or the account disconnects.

## Not confirmed in WhatsApp

Assumed, to be compared with WhatsApp Web:

- the speeds 1×, 1.5× and 2×, and that a speed stays for the next audio;
- that the voice message right after one that ended plays by itself, also when it is from someone else;
- that arrows in an open photo go through the chat's photos, left to the older one;
- that a click beside an open photo closes it.

Known differences: in WhatsApp an audio goes on in a control at the top after leaving the chat, and a microphone turns blue when a voice message was heard.
