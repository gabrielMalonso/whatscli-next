# The emoji to choose

`emoji.txt` has every emoji that a keyboard offers, one in each line, apart by tabs: the emoji, its name, more words that find it, without accents, and how its skins are written. `# ` begins a section. It is a file of data: do not edit it by hand.

- The order, and which emoji there are, come from [`emoji-test.txt`](https://www.unicode.org/Public/18.0.0/emoji/emoji-test.txt) of Unicode 18.0. The names and the words in Portuguese come from [CLDR 49](https://github.com/unicode-org/cldr-json/tree/49.0.0). Both are under the [Unicode License v3](emoji.LICENSE).
- What people here call some of them, such as "obrigado" and "pix", is ours, in `scripts/emoji-data.mjs`.
- **To make it again**, with a new version of Unicode: change the addresses and the hashes in that script, and run `node scripts/emoji-data.mjs` in `apps/desktop`. It refuses a file with another hash.
- The skins are nothing, `1` for one person, or where the skin of each of two goes, such as `👩1‍🤝‍👨2`; after an `=`, two alike are written as one emoji. `toned`, in `emojis.ts`, writes them.

The app loads it the first time that the person opens the panel or types a `:`, in a file of its own, with a limit of its own in `scripts/bundle-size.mjs`.

`Drawing.tsx` is the only piece that draws an emoji to choose. An emoji is always its characters, and the font does the rest: to use pictures instead, change that file. The sizes are in `src/theme.css`. In a message, and in the text box, the emoji are part of the text.
