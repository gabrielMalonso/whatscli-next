import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addressPhone,
  excerpt,
  saidWithNames,
  initials,
  labelName,
  listTime,
  rich,
  withNames,
  waited,
} from './text.ts';
import { whatsApp, writable } from '../conversation/address.ts';
import { mentionsOf } from './rows.ts';

test('an address gives a number only when it is one', () => {
  assert.equal(addressPhone('12025550101@s.whatsapp.net'), '+1 202 555-0101');
  assert.equal(addressPhone('9001@lid'), null);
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

test('who a message mentions has a name, and other numbers stay as written', () => {
  const names = new Map([
    ['12@lid', 'Ana *B*'],
    ['123@s.whatsapp.net', '+123'],
  ]);
  const said = (text: string, mentions = [...names.keys()]) =>
    withNames(text, mentions, (jid) => names.get(jid)!)
      .map(({ text, mention }) => (mention ? `[${text}]` : text))
      .join('');
  // One number can start another.
  assert.equal(said('@12, @123 e @1234'), '[@Ana *B*], [@+123] e @1234');
  assert.equal(
    said('fale com 12 ou a@12.com'),
    'fale com 12 ou a[@Ana *B*].com',
  );
  assert.equal(said('@12', []), '@12');
});

test('a mention with a device, or written like another one, never shows its digits', () => {
  const name = (jid: string) => (jid === '900@lid' ? 'Bia' : 'Caio');
  const told = (text: string, mentions: string[]) =>
    saidWithNames(text, mentionsOf({ text, mentions }), name);
  assert.equal(told('@900:30 oi', ['900:3@lid']), '@Bia:30 oi');
  assert.equal(told('@9\u200b00 oi', ['900@lid']), '@Bia oi');
  assert.equal(
    told('@900 oi', ['900@lid', '900@s.whatsapp.net']),
    '@Contato sem nome oi',
  );
  assert.equal(told('@900 oi', ['900@lid', '900:2@lid']), '@Bia oi');
});

test('everyone is named only when the message mentions them', () => {
  const said = (row: object) => {
    const text = '@all, @allan e @all @1';
    return saidWithNames(text, mentionsOf({ text, ...row }), () => 'Ana');
  };
  const mentions = ['1@lid'];
  assert.equal(said({}), '@all, @allan e @all @1');
  assert.equal(said({ mentionsEveryone: true }), '@todos, @allan e @todos @1');
  assert.equal(
    said({ mentions, mentionsEveryone: true }),
    '@todos, @allan e @todos @Ana',
  );
});

test('how long someone waits, in minutes, hours and days', () => {
  const hour = 3600;
  const short = (seconds: number) => waited(seconds)[0];
  assert.deepEqual(
    [0, 59 * 60, hour, 24 * hour - 1, 24 * hour, 6.9 * 24 * hour].map(short),
    ['1 min', '59 min', '1 h', '23 h', '1 d', '6 d'],
  );
  assert.equal(waited(hour)[1], 'Esperando há 1 hora');
  assert.equal(waited(5 * hour)[1], 'Esperando há 5 horas');
});

test("WhatsApp's own chat has a name, no number, and nobody writes there", () => {
  assert.equal(labelName([], whatsApp, false), 'WhatsApp');
  assert.equal(
    labelName([], whatsApp, false, 'Dado pelo runtime'),
    'Dado pelo runtime',
  );
  assert.equal(addressPhone(whatsApp), null);
  assert.equal(writable(whatsApp), false);
  assert.equal(writable('12025550101@s.whatsapp.net'), true);
});
