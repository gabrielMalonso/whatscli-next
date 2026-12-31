# The letters of the app

`hanken-grotesk.woff2` is [Hanken Grotesk](https://github.com/marcologous/hanken-grotesk) 3.013, under the [SIL Open Font License 1.1](OFL.txt). The file also carries its copyright and its license inside, so they go with the built app.

It is the variable font of [Google Fonts](https://github.com/google/fonts/tree/main/ofl/hankengrotesk), `HankenGrotesk[wght].ttf` (SHA-256 `813b3f8fa0965405669a89b38e51bbefd95eef6b8e20d1cb2d8c10cce062662f`), with only the weights from 400 to 600 and all of its characters. It was made with fontTools 4.69.1:

```sh
fonttools varLib.instancer 'HankenGrotesk[wght].ttf' wght=400:600 -o hanken-grotesk.ttf
fonttools ttLib.woff2 compress -o hanken-grotesk.woff2 hanken-grotesk.ttf
```

- It is here, and not a dependency, because it is one file that hardly ever changes. The npm packages cut it by alphabet: a Polish name would then bring a second file, after the list was measured.
- There is no file for italics: the web view slants these letters, and next to the real italic nobody sees the difference. The words are also as wide as the list measured them.
- All digits have the same width in this font, also without `tabular-nums`.
- Arabic, Hebrew, Chinese and the rest that it does not have are drawn with the fonts of the system. The emoji are below.

To go back to the letters of the system: in `src/theme.css`, take away the `@font-face` rule and the first name of `--font`. The app needs nothing else. For the checks, take away the limit of `.woff2` in `scripts/bundle-size.mjs` and what `e2e/narrow.test.ts` says of the font too.

## The emoji

Every emoji of the app is drawn by Google, in the [Noto Emoji 3D](https://github.com/googlefonts/noto-emoji) style, so they are the same on macOS and on Linux. They are fonts, and not pictures, so a text is still text: it is copied, read aloud, selected and typed as before.

- `emoji.ttf` has 3,983 drawings, every emoji of Unicode 18 but those below. It has 15 MB, so it is not in the repository: `scripts/emoji-font.ts` brings it before a build or `pnpm dev`, from the release `emoji-font-1` of this repository, and stops the build unless it has the right SHA-256. With the file here, nothing uses the network.
- `emoji-keys.ttf` has the 15 that begin with a letter: 1️⃣ and the other keys, ©️, ®️ and ™️. With only the letter, it is a letter of the app.
- [Both licenses](emoji.LICENSE.txt) and what was changed are inside each font too, so they go with the built app.

They are made from the folder `3D/png/128` of commit `3f09871afd5de7289104b2feb6192f5c196af32a`, with Python 3.12, fontTools 4.69.1, Pillow 13.0.0, imagequant 1.1.6 and brotli 1.2.1. The same drawings give the same bytes:

```sh
python3 scripts/emoji-font.py FOLDER/3D/png/128
```

For a newer Unicode: make them again, publish `emoji.ttf` with its license in a new release that is a pre-release, so that it never takes the place of [the app](../../docs/releasing.md#what-the-updates-will-need) as the latest one, and change its address and SHA-256 in `scripts/emoji-font.ts`. Never change the file of a release: older commits need it.

Why they are so:

- **TTF, not WOFF2.** The drawings are already compressed. WOFF2 is 12% smaller, and takes 110 ms instead of 40 to open on a Mac, and 400 instead of 180 on Linux.
- **The window does not wait for them.** They come just after the first screen, invisible until then (`font-display: block`), and the list measures its words again.
- **No `cmap` table for U+FE0F** ("as an emoji"). With one, WebKit on macOS gives ❤️ and 1,200 others to Apple's font. The font takes the character away by itself.
- **The keys stand before `system-ui`**, which on macOS takes them too.
- **They are for every weight and for italics.** Otherwise WebKit draws an emoji twice in bold, and slants it in italics.
- Drawings of 96 px, with 96 colors each, are sharp up to 48 px on a screen with two pixels in each.

`e2e/emoji.test.ts` checks each emoji on Linux, and `scripts/emoji-macos.ts` on macOS, where CI runs it after a merge.

What the system still draws:

- 1️⃣ and the other keys inside code, where the digit is a letter of the system. A plain © there is one of the app.
- What is outside the page: notifications, the text of a `title` under the mouse, and the menus and dialogs of the system.
- An emoji newer than Unicode 18, until the fonts are made again.
- On macOS, a symbol that someone asked for as text, with U+FE0E, such as ❤︎: it is a letter, in one color. On Linux it is Google's drawing.

On Linux ©️, ®️ and ™️ are letters of the app, as © is: WebKit there does not join the sign with U+FE0F.
