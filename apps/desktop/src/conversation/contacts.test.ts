import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contactsOf, pnOf } from './contacts.ts';

const read = (...cards: unknown[]) => contactsOf({ contacts: { cards } });

test('a shared contact keeps its name and every number, as written', () => {
  const phones = [
    '+5527900000101',
    '+55 (27) 90000 0101',
    '+1 202 555 0199',
    '3000-0107',
  ];
  assert.deepEqual(read({ displayName: 'Robô\nLimonada', name: 'R', phones }), [
    {
      name: 'Robô Limonada',
      phones: ['+55 27 90000-0101', '+1 202 555 0199', '3000-0107'],
    },
  ]);
});

test('a number without its country shows whole when the card completes it', () => {
  const phones = ['(27) 90000-0101', '3000-0107'];
  const wholePhones = { '(27) 90000-0101': '+5527900000101' };
  assert.deepEqual(read({ name: 'Robô', phones, wholePhones })[0]?.phones, [
    '+55 27 90000-0101',
    '3000-0107',
  ]);
});

test('a contact can lack the name or the numbers, but not both', () => {
  assert.deepEqual(
    read(
      { displayName: ' ', name: 'Dragão' },
      { name: null, phones: ['+12025550199'] },
      { name: null, phones: [] },
      null,
    ),
    [
      { name: 'Dragão', phones: [] },
      { name: null, phones: ['+1 202 555-0199'] },
    ],
  );
  assert.deepEqual(contactsOf({ contacts: null }), []);
});

test('only a number with its country has an address', () => {
  assert.equal(pnOf('+1 202 555-0199'), '12025550199@s.whatsapp.net');
  for (const phone of [
    '3000-0107',
    '12025550199',
    '+12025550199;ext=5',
    '+1 202',
  ])
    assert.equal(pnOf(phone), null);
});
