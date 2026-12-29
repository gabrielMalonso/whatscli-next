import { plainSearch } from '../list/text.ts';

/** One emoji, as `emoji.txt` says it: `README.md` tells where that comes from. */
export type Emoji = {
  text: string;
  name: string;
  /** How it is looked for: its name, and then all of its words, with a space before each one. */
  called: string;
  words: string;
  /** How its skins are written: see `toned`. Empty without them. */
  skins: string;
};
type Section = { title: string; emoji: readonly Emoji[] };
export type Book = {
  sections: readonly Section[];
  /** Which one a text is, in any skin. */
  of: (text: string) => Emoji | undefined;
};

const folded = (text: string): string =>
  plainSearch(text)
    .replace(/[^a-z0-9#*]+/g, ' ')
    .trim();
/** Without the skin and the sign after a character, which not everyone writes. */
const bare = (text: string): string =>
  text.replace(/[\u{1f3fb}-\u{1f3ff}]|\ufe0f/gu, '');

export function read(text: string): Book {
  const sections: { title: string; emoji: Emoji[] }[] = [];
  const known = new Map<string, Emoji>();
  for (const line of text.trimEnd().split('\n')) {
    if (line.startsWith('# ')) {
      sections.push({ title: line.slice(2), emoji: [] });
      continue;
    }
    const [text, name, words = '', skins = ''] = line.split('\t') as [
      string,
      string,
      string?,
      string?,
    ];
    const called = folded(name);
    const emoji = {
      text,
      name: name[0]!.toUpperCase() + name.slice(1),
      called,
      words: ` ${called} ${words}`,
      skins,
    };
    sections.at(-1)!.emoji.push(emoji);
    known.set(bare(text), emoji);
    if (skins.length > 1) known.set(bare(skins.replace(/[=12]/g, '')), emoji);
  }
  return { sections, of: (text) => known.get(bare(text)) };
}

const skin = (tone: string): string =>
  String.fromCodePoint(0x1f3fa + Number(tone));
/**
 * An emoji in the skin that a person chose: `1` to `5`, one for each person in it, or empty. One
 * skin stands after the first character. Two stand where `skins` has 1 and 2; after an `=`, two
 * alike are written as one.
 */
export function toned({ text, skins }: Emoji, tones: string): string {
  if (!skins || !/^[1-5]{1,2}$/.test(tones)) return text;
  const one = tones[0]!;
  const other = tones[1] ?? one;
  if (skins === '1' || (skins[0] === '=' && one === other)) {
    const [first, ...rest] = text;
    if (rest[0] === '\ufe0f') rest.shift();
    return [first, skin(one), ...rest].join('');
  }
  return skins.replace(/[=12]/g, (place) =>
    place === '=' ? '' : skin(place === '1' ? one : other),
  );
}

const five = ['1', '2', '3', '4', '5'];
/** What there is to choose, the one without a skin first. */
export const tonesOf = ({ skins }: Emoji): readonly string[] =>
  !skins
    ? []
    : [
        '',
        ...(skins === '1'
          ? five
          : five.flatMap((one) => five.map((other) => one + other))),
      ];

/** What people use most comes before what is as close, such as the red heart before the others. */
const common = new Set('😂 ❤ 👍 🙏 😍 😭 🥰 😊 🎉 🔥 👏 😅'.split(' '));

/**
 * What is looked for by the start of its words, in any order and without accents, the ones used of
 * late and the closest names first. The emoji itself is found too.
 */
export function find(
  { sections, of }: Book,
  query: string,
  used: readonly string[] = [],
): readonly Emoji[] {
  const wanted = folded(query);
  const same = of(query.trim());
  if (!wanted) return same ? [same] : [];
  const parts = wanted.split(' ');
  const late = new Set(used.map(of));
  const found: [number, Emoji][] = [];
  for (const { emoji } of sections)
    for (const one of emoji) {
      const { called, words } = one;
      if (one !== same && !parts.every((part) => words.includes(` ${part}`)))
        continue;
      const far =
        called === wanted || one === same
          ? 0
          : called.startsWith(wanted)
            ? 1
            : ` ${called}`.includes(` ${wanted}`)
              ? 2
              : `${words} `.includes(` ${wanted} `)
                ? 3
                : 4;
      const by = late.has(one) ? 1.5 : common.has(bare(one.text)) ? 0.5 : 0;
      found.push([far - by, one]);
    }
  // The order of the keyboard stays among those as close.
  return found.sort(([one], [other]) => one - other).map(([, one]) => one);
}

/**
 * What stands between a `:` and the caret, to look for emoji by it. Only at the start of a word,
 * and with a letter first: never in an hour, in a link or in a face such as `:)`.
 */
export function shortcut(
  text: string,
  caret: number,
): { from: number; query: string } | null {
  const [found, query] =
    /(?<!\S):(\p{L}[\p{L}\p{N}]*|)$/u.exec(text.slice(0, caret)) ?? [];
  if (found === undefined || /^[\p{L}\p{N}]/u.test(text.slice(caret)))
    return null;
  return { from: caret - found.length, query: query! };
}
/** How many letters after the `:` it takes to show some. */
export const fewestLetters = 2;

const segments = new Intl.Segmenter('pt-BR');
/** Digits are emoji only in a frame, and these three signs never. */
const isEmoji = (text: string): boolean =>
  /^(?![\d#*©®™])\p{Emoji}|\u20e3$/u.test(text);
/** How many emoji a text is, when it is nothing else and they are at most three. */
export function onlyEmoji(text: string): number {
  // Three of the longest, and spaces.
  if (!text || text.length > 120) return 0;
  const parts = Array.from(
    segments.segment(text.replace(/\s/g, '')),
    ({ segment }) => segment,
  );
  return parts.length <= 3 && parts.every(isEmoji) ? parts.length : 0;
}
