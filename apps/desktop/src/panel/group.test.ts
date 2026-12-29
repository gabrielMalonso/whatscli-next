import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readGroup } from './group.ts';

const lid = '900000000000001@lid';
const pn = '12025550101@s.whatsapp.net';
const label = (field: string, value: string, jid: string) => ({
  field,
  value,
  jid,
});
const only = (member: object) => {
  const { members } = readGroup({ participantCount: 1, members: [member] });
  const [{ title, phone } = { title: null, phone: null }] = members!;
  return [title, phone];
};

test('a member has a name, or a number that WhatsApp gave, never the digits of a LID', () => {
  assert.deepEqual(only({ jid: lid, contact: null }), [
    'Contato sem nome',
    null,
  ]);
  assert.deepEqual(only({ jid: lid, pn, contact: null }), [
    '+1 202 555-0101',
    null,
  ]);
  assert.deepEqual(only({ jid: pn, contact: { labels: [] } }), [
    '+1 202 555-0101',
    null,
  ]);
  const contact = (field: string, mapping = 'unknown') => ({
    mapping,
    phone: null,
    labels: [label(field, 'Pipa', pn)],
  });
  assert.deepEqual(only({ jid: lid, pn, contact: contact('name') }), [
    'Pipa',
    null,
  ]);
  // A LID with a proven number, when WhatsApp sends none.
  const proven = { mapping: 'known', phone: '+12025550101', labels: [] };
  assert.deepEqual(only({ jid: lid, contact: proven }), [
    '+1 202 555-0101',
    null,
  ]);
  // WhatsApp did not say who it is, and it still counts.
  assert.deepEqual(only({ jid: null, contact: null }), [
    'Contato sem nome',
    null,
  ]);
  // A name that they chose can be anyone's, so the number is beside it.
  assert.deepEqual(only({ jid: lid, pn, contact: contact('notify') }), [
    '~Pipa',
    '+1 202 555-0101',
  ]);
  // The evidence contradicts itself: neither the name nor the number of the other address.
  assert.deepEqual(
    only({ jid: lid, pn, contact: contact('name', 'conflict') }),
    ['Contato sem nome', null],
  );
});

test('the account comes first, then the administrators, then the others by name', () => {
  const named = (value: string, field = 'name') => {
    const jid = `${value.length}${value.charCodeAt(0)}@lid`;
    return { jid, contact: { labels: [label(field, value, jid)] } };
  };
  const { members } = readGroup({
    participantCount: 8,
    members: [
      { jid: lid, contact: null },
      { jid: pn, contact: null },
      named('Zebra'),
      named('Coruja', 'notify'),
      named('Burro'),
      { ...named('Xará'), admin: 'creator' },
      { ...named('Cabra'), admin: 'admin' },
      { ...named('Eu Mesmo'), self: true },
    ],
  });
  assert.deepEqual(
    members!.map(({ title, admin }) => title + (admin ? '*' : '')),
    [
      'Você',
      'Cabra*',
      'Xará*',
      'Burro',
      '~Coruja',
      'Zebra',
      '+1 202 555-0101',
      'Contato sem nome',
    ],
  );
});

test('an older runtime says only how many, and a strange answer is not a group', () => {
  assert.deepEqual(readGroup({ participantCount: 3 }), {
    count: 3,
    description: null,
    members: null,
  });
  assert.equal(
    readGroup({ participantCount: 3, description: ' \n ' }).description,
    null,
  );
  assert.doesNotMatch(
    readGroup({ participantCount: 3, description: 'Regras\u202Eotxet' })
      .description!,
    /\u202E/,
  );
  assert.throws(() => readGroup({ participantCount: 0 }));
  assert.throws(() => readGroup(null));
});
