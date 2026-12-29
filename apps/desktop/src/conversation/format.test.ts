import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseInline, parseText } from './format.ts';

test('marks become a tree, also inside each other', () => {
  assert.deepEqual(parseInline('a *b _c_* ~d~'), [
    'a ',
    { type: 'bold', children: ['b ', { type: 'italic', children: ['c'] }] },
    ' ',
    { type: 'strike', children: ['d'] },
  ]);
  assert.deepEqual(parseInline('`*a*` e ```b\nc```'), [
    { type: 'code', text: '*a*' },
    ' e ',
    { type: 'code', text: 'b\nc' },
  ]);
});

test('marks that WhatsApp leaves alone stay as they were written', () => {
  for (const text of [
    '2*3*4',
    'nome_de_arquivo',
    '* a *',
    '*a\nb*',
    '*a',
    '**',
    '``',
    '`a\nb`',
    'xhttps://a.invalid',
    'https://',
    '<b>a</b> &amp;',
  ])
    assert.deepEqual(parseInline(text).join('|'), text);
});

test('an address keeps its marks and loses the punctuation after it', () => {
  assert.deepEqual(parseInline('(https://a.invalid/_x_y?z=*1).'), [
    '(',
    { type: 'link', text: 'https://a.invalid/_x_y?z=*1' },
    ').',
  ]);
  for (const address of ['https://a.invalid/b_(c)', 'https://a.invalid/b_'])
    assert.deepEqual(parseInline(`(${address}).`), [
      '(',
      { type: 'link', text: address },
      ').',
    ]);
  assert.deepEqual(parseInline('“https://a.invalid”…'), [
    '“',
    { type: 'link', text: 'https://a.invalid' },
    '”…',
  ]);
  assert.deepEqual(parseInline('*https://a.invalid*'), [
    { type: 'bold', children: [{ type: 'link', text: 'https://a.invalid' }] },
  ]);
});

test('lines become lists, quotes and code', () => {
  assert.deepEqual(
    parseText('oi\n- a\n* *b*\n1. c\n2. d\n9. e\n> f\n```\n- g\n\nh\n```\nfim'),
    [
      { type: 'text', children: ['oi'] },
      {
        type: 'list',
        start: null,
        items: [['a'], [{ type: 'bold', children: ['b'] }]],
      },
      { type: 'list', start: 1, items: [['c'], ['d']] },
      { type: 'list', start: 9, items: [['e']] },
      { type: 'quote', children: ['f'] },
      { type: 'code', text: '- g\n\nh' },
      { type: 'text', children: ['fim'] },
    ],
  );
  assert.deepEqual(parseText('```sem fim\n- a'), [
    { type: 'text', children: ['```sem fim'] },
    { type: 'list', start: null, items: [['a']] },
  ]);
});

test('a hostile text of the largest size is read in a moment', () => {
  const started = performance.now();
  for (const piece of [
    '*a ',
    '_',
    '*_~',
    '`',
    '```',
    '```\n',
    '> *',
    'https://',
    '- *a_',
  ])
    parseText(piece.repeat(65_536 / piece.length));
  parseText(`https://${'('.repeat(32_000)}${')'.repeat(32_000)}`);
  parseText(`https://${')'.repeat(65_000)}`);
  assert.ok(performance.now() - started < 2000);
});
