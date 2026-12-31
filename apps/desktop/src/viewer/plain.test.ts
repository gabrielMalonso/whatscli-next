import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decode } from './decode.ts';
import { tableOf } from './table.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

test('a text is read in the letters that it was written in', () => {
  const read = (...file: number[]) => decode(Uint8Array.from(file)).text;
  assert.equal(decode(bytes('\ufeffmaçã\r\n🎈\rfim')).text, 'maçã\n🎈\nfim');
  // As the Excel of Brazil still writes: "maçã" and the sign of the euro.
  assert.equal(read(0x6d, 0x61, 0xe7, 0xe3, 0x80), 'maçã€');
  assert.equal(read(0xff, 0xfe, 0xe7, 0x00, 0x41, 0x00), 'çA');
  assert.equal(read(0xfe, 0xff, 0x00, 0xe7, 0x00, 0x41), 'çA');
  assert.equal(read(), '');
  // Letters, and never a page.
  assert.equal(decode(bytes('<b>oi</b>')).text, '<b>oi</b>');
});

test('of a long text only whole lines are read, and it says that it was cut', () => {
  assert.deepEqual(decode(bytes('um\ndois\n'), 8), {
    text: 'um\ndois\n',
    cut: false,
  });
  assert.deepEqual(decode(bytes('um\ndois\ntrês'), 10), {
    text: 'um\ndois',
    cut: true,
  });
  // Cut in the middle of a letter, it is still UTF-8.
  assert.deepEqual(decode(bytes('maçã'), 3), { text: 'ma', cut: true });
});

test('a CSV says by itself what separates it', () => {
  const rows = (text: string) => tableOf(text, false)?.rows;
  const both = [
    ['fruta', 'preço'],
    ['limão', '1,50'],
  ];
  assert.deepEqual(rows('fruta;preço\nlimão;1,50\n'), both);
  assert.deepEqual(rows('fruta\tpreço\nlimão\t1,50'), both);
  assert.deepEqual(rows('fruta,preço\nlimão,"1,50"'), both);
  // As many commas as columns.
  assert.deepEqual(rows('1,5;2,5\n3,5;4,5'), [
    ['1,5', '2,5'],
    ['3,5', '4,5'],
  ]);
  // A title before it, as banks write.
  assert.equal(rows('Extrato\n\na;b\n1;2\n3;4')?.length, 5);
});

test('quotes hold separators, lines and other quotes', () => {
  assert.deepEqual(
    tableOf(
      'nome;nota\n"Balão; azul";"disse ""oi""\ne foi"\n5" de tubo;',
      false,
    ),
    {
      rows: [
        ['nome', 'nota'],
        ['Balão; azul', 'disse "oi"\ne foi'],
        ['5" de tubo', ''],
      ],
      columns: 2,
      more: false,
    },
  );
});

test('what does not read as a table is not one', () => {
  for (const text of [
    '',
    'só uma coluna\noutra linha',
    'Oi, tudo bem?\nSim.\nE aí, como foi, hein?\nBem.',
    'a;b\n"nunca fecha;1\n2;3',
    `${';'.repeat(5000)}\n${';'.repeat(5000)}`,
  ])
    assert.equal(tableOf(text, false), null);
});

test('a long CSV has its first rows, whole, and says that there are more', () => {
  const text = 'a;b\n1;2\n3;4\n5;6\n';
  const firstThree = [
    ['a', 'b'],
    ['1', '2'],
    ['3', '4'],
  ];
  assert.equal(tableOf(text, false, 8)?.more, false);
  assert.deepEqual(tableOf(text, false, 6), {
    rows: firstThree,
    columns: 2,
    more: true,
  });
  // The cut fell between two quotes.
  assert.deepEqual(tableOf(`${'a;b\n1;2\n3;4\n'}5;"6`, true), null);
  const long = 'a;b\n'.repeat(150);
  assert.deepEqual(tableOf(`${long}5;"6`, true), {
    rows: Array.from({ length: 150 }, () => ['a', 'b']),
    columns: 2,
    more: true,
  });
});
