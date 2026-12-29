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
- Arabic, Hebrew, Chinese, emoji and the rest that it does not have are drawn with the fonts of the system.

To go back to the letters of the system: in `src/theme.css`, take away the `@font-face` rule and the first name of `--font`. The app needs nothing else. For the checks, take away the limit of `.woff2` in `scripts/bundle-size.mjs` and what `e2e/narrow.test.ts` says of the font too.
