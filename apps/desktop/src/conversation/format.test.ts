import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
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

test('an address without http is a link, and what only looks like one is not', () => {
  const links = (text: string) =>
    parseInline(text).flatMap((node) =>
      typeof node === 'object' && node.type === 'link'
        ? [(node.before ?? '') + node.text]
        : [],
    );
  for (const [text, ...found] of [
    ['www.example.com', 'https://www.example.com'],
    ['Veja example.com.', 'https://example.com'],
    [
      '(example.com.br/pagina?a=1_b_), e',
      'https://example.com.br/pagina?a=1_b_',
    ],
    ['Site:example.io', 'https://example.io'],
    ['Example.COM:8080/a', 'https://Example.COM:8080/a'],
    ['➡️example.com', 'https://example.com'],
    ['1️⃣fulano@example.com', 'mailto:fulano@example.com'],
    ['x-y.example.com#a', 'https://x-y.example.com#a'],
    [
      'a example.com, b example.org!',
      'https://example.com',
      'https://example.org',
    ],
    [
      'http://example.com e example.net',
      'http://example.com',
      'https://example.net',
    ],
    ['joao_da.silva+1@example.com.', 'mailto:joao_da.silva+1@example.com'],
    ['fulano@example.com?subject=oi', 'mailto:fulano@example.com'],
    ['arquivo.pdf'],
    ['nota.final.docx'],
    ['1.2.3.4'],
    ['ok.obrigado'],
    ['R$ 1.500,00 às 10.30'],
    ['etc...com'],
    ['fulano@@example.com'],
    ['fulano%0A@example.com'],
    ['@example.com'],
    ['-example.com'],
    ['pasta/example.com'],
    ['açãoexample.com'],
    ['ftp://example.com'],
    ['example.comé'],
    // The end of a longer name is somebody else's.
    ["d'avila@example.com"],
    ['a&b@example.com'],
    ['joa\u0303o@example.com'],
    ['ame\u0301lie.com'],
    ['example.com\u0301'],
    ['example.com\u200d.example.org'],
    ["'fulano@example.com'", 'mailto:fulano@example.com'],
  ] as const)
    assert.deepEqual(links(text), found, text);
});

test('an address without http leaves the marks around it alone', () => {
  const link = (text: string) => ({ type: 'link', text, before: 'https://' });
  assert.deepEqual(parseInline('*example.com* e _a.b_ `example.com`'), [
    { type: 'bold', children: [link('example.com')] },
    ' e ',
    { type: 'italic', children: ['a.b'] },
    ' ',
    { type: 'code', text: 'example.com' },
  ]);
  assert.deepEqual(parseInline('fim._agora_'), [
    'fim.',
    { type: 'italic', children: ['agora'] },
  ]);
});

test('no text is lost, whatever looks like an address or a mark', async () => {
  const textOf = (nodes: ReturnType<typeof parseInline>): string =>
    nodes
      .map((node) => {
        if (typeof node === 'string') return node;
        if ('text' in node) return node.text;
        return textOf(node.children);
      })
      .join('');
  for (const text of ['1.5/1.5', 'Dose 2.5 (2.5)', 'p.m/p.m', 'a.b a.b'])
    assert.equal(textOf(parseInline(text)), text);
  const parts = ['a', '1', '.', 'é', '@', ' ', '-', '_', '*', '~', '/', '.com'];
  const bare = (value: string) => value.replace(/[*_~]/g, '');
  await fc.assert(
    fc.property(fc.array(fc.constantFrom(...parts)), (picked) => {
      const text = picked.join('');
      assert.equal(bare(textOf(parseInline(text))), bare(text));
    }),
    { numRuns: 5000 },
  );
});

test('a telephone number is apart from the words, and not in code or an address', () => {
  const phone = {
    type: 'phone',
    text: '11 98765-4321',
    phone: '+5511987654321',
  };
  assert.deepEqual(parseInline('Davi: 11 98765-4321, *11 98765-4321*'), [
    'Davi: ',
    phone,
    ', ',
    { type: 'bold', children: [phone] },
  ]);
  assert.deepEqual(parseInline('`11 98765-4321`'), [
    { type: 'code', text: '11 98765-4321' },
  ]);
  const address = 'https://a.invalid/?a=11987654321';
  assert.deepEqual(parseInline(address), [{ type: 'link', text: address }]);
  assert.deepEqual(parseInline('oi @5511987654321'), ['oi @5511987654321']);
});

test('a long text without an address costs little', () => {
  for (const part of [
    'a',
    'a.',
    'a.b ',
    'a-',
    'a@',
    'a@b.',
    '1.',
    'example.com/',
    'example.com ',
  ]) {
    const text = part.repeat(65536 / part.length);
    const start = performance.now();
    parseInline(text);
    assert.ok(performance.now() - start < 500, part);
  }
});

test('a run of dots inside a word costs little', () => {
  const started = performance.now();
  parseInline(`a${'.'.repeat(65_534)}a`);
  assert.ok(performance.now() - started < 500);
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
