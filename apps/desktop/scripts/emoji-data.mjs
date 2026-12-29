/**
 * Writes `src/emoji/emoji.txt`: every emoji in the order of the Unicode keyboard, with its name
 * and its words in Portuguese. Run by hand, when Unicode has new ones: `src/emoji/README.md`.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const cldr =
  'https://raw.githubusercontent.com/unicode-org/cldr-json/49.0.0/cldr-json';
/** Where each file is, and what it must be. */
const sources = {
  order: [
    'https://www.unicode.org/Public/18.0.0/emoji/emoji-test.txt',
    '8f3735cda1f92a779d78af67cf86066bb1f07143dc22f2ac29394d9bc57ab21a',
  ],
  names: [
    `${cldr}/cldr-annotations-full/annotations/pt/annotations.json`,
    'a64a01f9906ec754487d4d903caa6fb62ee9613047a1c8cfd1c82a0216f0df5e',
  ],
  others: [
    `${cldr}/cldr-annotations-derived-full/annotationsDerived/pt/annotations.json`,
    '61e65e2bde4519835701c58382d8ca531216ad4fa1d8bc3804577a5d9f4a01f1',
  ],
};

/** What people here call them, which is not in CLDR. Ours. */
const everyday = {
  '🙏': 'obrigado obrigada gratidao valeu amem por favor',
  '👍': 'joinha beleza valeu ok certo positivo curtir',
  '😂': 'kkkkkkkk rsrs haha chorando de rir',
  '🤣': 'rsrs haha',
  '😘': 'bjs bjo',
  '🤝': 'combinado fechado acordo parceria',
  '✅': 'ok feito pronto certo concluido',
  '👏': 'aplausos parabens',
  '❤️': 'amo te amo amor',
  '📦': 'entrega encomenda pedido',
  '🚚': 'entrega frete',
  '📚': 'livraria leitura ler',
  '💸': 'pix pagar pagamento',
  '💳': 'pagar pagamento',
  '😅': 'ufa rsrs',
  '🤔': 'sera hmm pensando',
  '👋': 'oi ola tchau',
  '🥳': 'aniversario',
  '💀': 'morri',
  '🤷': 'sei la',
  '😴': 'boa noite',
  '☀️': 'bom dia',
  '🌙': 'boa noite',
  '☕': 'bom dia cafezinho',
  '🔥': 'top',
  '🇧🇷': 'brasileiro',
};

const sections = {
  'Smileys & Emotion': 'Smileys e pessoas',
  'People & Body': 'Smileys e pessoas',
  'Animals & Nature': 'Animais e natureza',
  'Food & Drink': 'Comidas e bebidas',
  Activities: 'Atividades',
  'Travel & Places': 'Viagens e lugares',
  Objects: 'Objetos',
  Symbols: 'Símbolos',
  Flags: 'Bandeiras',
};

const read = async ([url, hash]) => {
  const text = await (await fetch(url)).text();
  const found = createHash('sha256').update(text).digest('hex');
  if (found !== hash) throw new Error(`${url} is another file: ${found}`);
  return text;
};
const [order, names, others] = await Promise.all(
  [sources.order, sources.names, sources.others].map(read),
);
const plain = (text) => text.replaceAll('\ufe0f', '');
const known = new Map(
  [
    JSON.parse(others).annotationsDerived.annotations,
    JSON.parse(names).annotations.annotations,
  ].flatMap((all) =>
    Object.entries(all).map(([emoji, said]) => [plain(emoji), said]),
  ),
);

/** As `plainSearch` of the app folds what is looked for. */
const words = (text) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9#*]+/)
    .filter(Boolean);
/** Short ones that say something: the others only join words. */
const short = new Set(['ok', 'oi', 'te', 'la']);

const skin = /[\u{1f3fb}-\u{1f3ff}]/gu;
/** One skin: after the first character, in place of its selector. */
const withTone = (emoji, tone) => {
  const [first, ...rest] = emoji;
  if (rest[0] === '\ufe0f') rest.shift();
  return [first, String.fromCodePoint(0x1f3fa + tone), ...rest].join('');
};
const inEnglish = (name) =>
  name
    .replace(/(, )?(medium-light|medium-dark|light|medium|dark) skin tone/g, '')
    .replace(': ,', ':')
    .replace(/[: ]+$/, '')
    .replace(': person, person', '');

/** By section, in the order above, each emoji with its others. */
const all = new Map(Object.values(sections).map((title) => [title, []]));
const byName = new Map();
let section;
for (const line of order.split('\n')) {
  if (line.startsWith('# group: ')) section = sections[line.slice(9).trim()];
  const found = /^([\dA-F ]+); fully-qualified +# \S+ E[\d.]+ (.*)$/.exec(line);
  if (!found) continue;
  const emoji = String.fromCodePoint(
    ...found[1]
      .trim()
      .split(' ')
      .map((code) => parseInt(code, 16)),
  );
  if (skin.test(emoji)) {
    skin.lastIndex = 0;
    byName.get(inEnglish(found[2])).tones.push(emoji);
    continue;
  }
  const one = { emoji, tones: [] };
  byName.set(found[2], one);
  all.get(section).push(one);
}

/**
 * How the skins of an emoji are written: nothing, `1` for one skin, or where each of two goes,
 * after `=` when two alike are written as one.
 */
function skinsOf({ emoji, tones }) {
  if (!tones.length) return '';
  const single = [1, 2, 3, 4, 5].map((tone) => withTone(emoji, tone));
  const oneSkin = single.every((toned) => tones.includes(toned));
  if (oneSkin && tones.length === 5) return '1';
  const two = tones.find((toned) => {
    const [one, other] = toned.match(skin);
    return other && one !== other;
  });
  let at = 0;
  const shape = two.replace(skin, () => String(++at));
  const written = `${oneSkin ? '=' : ''}${shape}`;
  const made = [1, 2, 3, 4, 5].flatMap((one) =>
    [1, 2, 3, 4, 5].map((other) =>
      oneSkin && one === other
        ? withTone(emoji, one)
        : shape.replace(/[12]/g, (place) =>
            String.fromCodePoint(0x1f3fa + (place === '1' ? one : other)),
          ),
    ),
  );
  if (made.toSorted().join() !== tones.toSorted().join())
    throw new Error(`${emoji} has skins written in another way`);
  return written;
}

const lines = [];
for (const [title, emoji] of all) {
  lines.push(`# ${title}`);
  for (const one of emoji) {
    const said = known.get(plain(one.emoji));
    if (!said) throw new Error(`${one.emoji} has no name`);
    const [whole] = said.tts;
    const flag = whole.startsWith('bandeira: ');
    const name = flag ? whole.slice(10) : whole;
    const own = words(name);
    const usual = words(everyday[one.emoji] ?? '');
    const more = [...words((said.default ?? []).join(' ')), ...usual].filter(
      (word) =>
        !own.includes(word) &&
        (word.length > 2 || short.has(word) || usual.includes(word)),
    );
    if (flag) more.push('bandeira');
    lines.push(
      [one.emoji, name, [...new Set(more)].join(' '), skinsOf(one)]
        .join('\t')
        .trimEnd(),
    );
  }
}
writeFileSync('src/emoji/emoji.txt', `${lines.join('\n')}\n`);
process.stdout.write(`${lines.length - all.size} emoji\n`);
