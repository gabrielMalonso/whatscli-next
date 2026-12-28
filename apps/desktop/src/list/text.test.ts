import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addressTitle,
  excerpt,
  initials,
  labelName,
  listTime,
  rich,
} from './text.ts';

test('an address gives a number only when it is one', () => {
  assert.equal(addressTitle('12025550101@s.whatsapp.net'), '+1 202 555-0101');
  assert.equal(addressTitle('9001@lid'), '9001@lid');
});

test('names: saved, then their own with a mark, never a conflicting one', () => {
  const label = (field: string, value: string, jid = '1@lid') => ({
    field,
    value,
    jid,
  });
  const labels = [
    label('notify', 'Pipa'),
    label('name', ' Dona\u202e Marmota '),
  ];
  assert.equal(labelName(labels, '1@lid', false), 'Dona Marmota');
  assert.equal(labelName(labels.slice(0, 1), '1@lid', false), '~Pipa');
  assert.equal(
    labelName([label('name', 'Outra', '2@lid')], '1@lid', true),
    null,
  );
  assert.equal(initials('+1 202 555-0101'), '');
  assert.equal(initials('Capitão da Cenoura'), 'CC');
});

test('the matched text is found under accents of width and case, and stays in view', () => {
  assert.deepEqual(excerpt('O PEDIDO chegou', 'pedido'), {
    before: 'O ',
    match: 'PEDIDO',
    after: ' chegou',
  });
  const long = excerpt(`${'palavra '.repeat(40)}farol aceso`, 'farol')!;
  assert.ok(long.before.startsWith('…') && long.before.length < 25);
  assert.equal(excerpt('nada', 'farol'), null);
});

test('marks become styles, links and unfinished marks stay as they are', () => {
  assert.deepEqual(rich('Vou levar *três* e a_b_ https://x.example/_a_'), [
    { text: 'Vou levar ' },
    { text: 'três', style: 'bold' },
    { text: ' e a_b_ https://x.example/_a_' },
  ]);
});

test('today shows the time, then the day', () => {
  const now = new Date(2026, 5, 10, 0, 30);
  const at = (...parts: [number, number, number, number, number]) =>
    listTime(new Date(...parts).getTime() / 1000, now);
  assert.equal(at(2026, 5, 10, 0, 5), '00:05');
  assert.equal(at(2026, 5, 9, 23, 59), 'Ontem');
  assert.equal(at(2026, 5, 8, 12, 0), 'segunda-feira');
  assert.equal(at(2026, 5, 3, 12, 0), '03/06/2026');
  assert.equal(listTime(null, now), '');
});
