import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PageWords, Texts, patternOf } from './words.ts';

/** A page with these pieces, where `\n` at the end of one ends its line. */
const page = (...pieces: string[]) =>
  new PageWords(
    pieces.map((piece, index) => ({
      str: piece.replace(/\n$/, ''),
      hasEOL: piece.endsWith('\n'),
      transform: [12, 0, 0, 12, 60, 700 - 18 * index],
      width: 100,
    })),
  );
const found = (words: PageWords, typed: string) =>
  words
    .find(patternOf(typed)!)
    .map(({ from, to }) => words.text.slice(from, to));

test('case, accents and the signs that a program changes do not count', () => {
  const words = page('Orçamento do CLUBE: “balão” d’água, 2020–2026, ﬁm');
  assert.deepEqual(found(words, 'orcamento'), ['Orçamento']);
  assert.deepEqual(found(words, 'ORÇAMENTO'), ['Orçamento']);
  assert.deepEqual(found(words, 'clube: "balao"'), ['CLUBE: “balão”']);
  assert.deepEqual(found(words, "d'agua"), ['d’água']);
  assert.deepEqual(found(words, '2020-2026'), ['2020–2026']);
  assert.deepEqual(found(words, 'fim'), ['ﬁm']);
  // As some programs write it, with the accent apart.
  assert.deepEqual(found(page('orc\u0327amento'), 'orçam'), ['orc\u0327am']);
  assert.deepEqual(found(page('🎈 😀balão'), 'balao'), ['balão']);
  assert.deepEqual(found(page('a (b) .* c'), '(b) .*'), ['(b) .*']);
  assert.deepEqual(found(page('nada'), 'na da'), []);
});

test('a phrase is found through pieces, lines and hyphens', () => {
  const words = page('Proposta de re', 'forma\n', 'da  ', 'sede\n', 'nova');
  assert.deepEqual(found(words, 'reforma da sede nova'), [
    'reforma\nda  sede\nnova',
  ]);
  const folded = page('a informa-\n', 'ção do guarda-\n', 'chuva');
  assert.deepEqual(found(folded, 'informacao'), ['informa-\nção']);
  assert.deepEqual(found(folded, 'guarda-chuva'), ['guarda-\nchuva']);
  assert.deepEqual(found(folded, 'guardachuva'), ['guarda-\nchuva']);
  assert.deepEqual(found(page('um -\n', 'dois'), 'um - dois'), ['um -\ndois']);
  assert.equal(patternOf('  \n '), null);
});

test('a character is found in its piece, and on the paper', () => {
  const words = page('abcd', '', 'ef\n', 'gh');
  assert.equal(words.text, 'abcdef\ngh');
  assert.deepEqual(words.pieceAt(0), { piece: 0, offset: 0 });
  assert.deepEqual(words.pieceAt(5), { piece: 2, offset: 1 });
  assert.deepEqual(words.pieceAt(7), { piece: 3, offset: 0 });
  assert.deepEqual(words.pointOf(2), [110, 700]);
  assert.equal(page(' \n').isBlank, true);
});

test('what is kept of a long document has a limit, and the rest is read again', async () => {
  const read: number[] = [];
  const texts = new Texts(async (number) => {
    read.push(number);
    return page('0123456789');
  }, 25);
  for (const number of [0, 1, 2, 0, 1, 2]) await texts.of(number);
  assert.deepEqual(read, [0, 1, 2, 2]);
});
