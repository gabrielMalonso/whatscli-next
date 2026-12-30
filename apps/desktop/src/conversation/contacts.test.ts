import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contactsOf, pictured } from './contacts.ts';

const read = (...cards: unknown[]) => contactsOf({ contacts: { cards } });

test('a shared contact keeps its name and every number, as written', () => {
  const phones = [
    '+5527900000101',
    '+55 27 90000-0101',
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

test('only a number with its country looks for a picture', () => {
  assert.equal(pictured('+1 202 555-0199'), '12025550199@s.whatsapp.net');
  for (const phone of [
    undefined,
    '3000-0107',
    '12025550199',
    '+12025550199;ext=5',
    '+1 202',
  ])
    assert.equal(pictured(phone), '');
});
