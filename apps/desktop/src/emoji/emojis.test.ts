import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  fewestLetters,
  find,
  onlyEmoji,
  read,
  shortcut,
  toned,
  tonesOf,
} from './emojis.ts';

const book = read(readFileSync('src/emoji/emoji.txt', 'utf8'));
const all = book.sections.flatMap(({ emoji }) => emoji);
const first = (query: string, used: readonly string[] = [], count = 8) =>
  find(book, query, used)
    .slice(0, count)
    .map(({ text }) => text);

test('every emoji has a name, is there once, and is found by itself in any skin', () => {
  assert.equal(book.sections.length, 8);
  assert.ok(all.length > 1900);
  for (const emoji of all) {
    assert.ok(emoji.name, emoji.text);
    for (const tones of tonesOf(emoji))
      assert.equal(book.of(toned(emoji, tones)), emoji);
  }
  assert.equal(new Set(all.map(({ text }) => text)).size, all.length);
  // As some devices write it.
  assert.equal(book.of('❤')?.text, '❤️');
  assert.equal(book.of('oi'), undefined);
});

test('a skin is written as the devices of the others know it', () => {
  const as = (text: string, tones: string) => toned(book.of(text)!, tones);
  assert.equal(as('👍', '3'), '👍🏽');
  assert.equal(as('🕵️‍♂️', '1'), '🕵🏻‍♂️');
  assert.equal(as('🤝', '22'), '🤝🏼');
  assert.equal(as('🤝', '15'), '🫱🏻‍🫲🏿');
  assert.equal(as('🧑‍🤝‍🧑', '11'), '🧑🏻‍🤝‍🧑🏻');
  // What the file of the preferences can have, and is nothing here.
  assert.equal(as('🎉', '3'), '🎉');
  assert.equal(as('👍', '9'), '👍');
  // Those that this version of Unicode has are all real ones.
  const real = new RegExp('^\\p{RGI_Emoji}$', 'v');
  const wrong = all
    .filter(({ text, skins }) => skins && real.test(text))
    .flatMap((emoji) => tonesOf(emoji).map((tones) => toned(emoji, tones)))
    .filter((text) => !real.test(text));
  // New skins of old emoji come after the emoji.
  assert.deepEqual(
    wrong.filter((text) => !/[👯🤼🐰🫯]/u.test(text)),
    [],
  );
});

test('an emoji is found by the start of its words, without accents and by what people say', () => {
  assert.equal(first('coração')[0], '❤️');
  assert.deepEqual(first('CORACAO'), first('coração'));
  assert.ok(first('coracao verm').includes('❤️'));
  assert.ok(first('obrigad').includes('🙏'));
  assert.ok(first('kkk').includes('😂'));
  assert.ok(first('pix').includes('💸'));
  assert.equal(first('brasil')[0], '🇧🇷');
  assert.equal(first('gato')[0], '🐈');
  assert.deepEqual(first('👍🏽'), ['👍']);
  assert.deepEqual(first('zzzz'), []);
  assert.deepEqual(first('  '), []);
  // The ones used of late come first.
  assert.notEqual(first('cora')[0], '💚');
  assert.equal(first('cora', ['💚'])[0], '💚');
});

test('a colon opens the emoji only at the start of a word', () => {
  const asked = (text: string) => shortcut(text, text.length);
  assert.deepEqual(asked(':cora'), { from: 0, query: 'cora' });
  assert.deepEqual(asked('te amo :Coração'), { from: 7, query: 'Coração' });
  assert.deepEqual(asked('oi\n:co'), { from: 3, query: 'co' });
  assert.ok(asked(':c')!.query.length < fewestLetters);
  for (const text of [
    'às 10:30',
    'às :30',
    'https://exemplo.com',
    'https:',
    'Endereço:rua',
    'Endereço: rua',
    'nota:dez',
    'oi :)',
    ':-D',
    '::co',
    ':cora ',
    ':te amo',
    '❤️:cora',
  ])
    assert.equal(asked(text), null, text);
  // Inside a word, and before the caret.
  assert.equal(shortcut(':coracao', 5), null);
  assert.deepEqual(shortcut(':cora e mais', 5), { from: 0, query: 'cora' });
});

test('one to three emoji and nothing else are drawn large', () => {
  const counts: [string, number][] = [
    ['🥰', 1],
    ['❤️', 1],
    ['❤', 1],
    ['👍🏽', 1],
    ['👨‍👩‍👧‍👦', 1],
    ['🇧🇷', 1],
    ['1️⃣', 1],
    ['😂❤️', 2],
    [' 😂 ❤️\n👍 ', 3],
    ['😂😂😂😂', 0],
    ['😂 oi', 0],
    ['oi', 0],
    ['1', 0],
    ['123', 0],
    ['#', 0],
    ['©️', 0],
    ['', 0],
    [' ', 0],
  ];
  for (const [text, count] of counts)
    assert.equal(onlyEmoji(text), count, JSON.stringify(text));
});
