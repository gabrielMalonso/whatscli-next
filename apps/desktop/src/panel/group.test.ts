import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadCommand } from '../bridge.ts';
import { matching } from '../list/matching.ts';
import { chatWith, readGroup } from './group.ts';

type Asked = Extract<ReadCommand, { command: 'messages' }>;
const lid = '900000000000001@lid';
const pn = '12025550101@s.whatsapp.net';
const label = (field: string, value: string, jid: string) => ({
  field,
  value,
  jid,
});
const only = (member: object) => {
  const { members } = readGroup({ participantCount: 1, members: [member] });
  return [members![0]!.title, members![0]!.phone];
};

test('a member has a name, or a number that WhatsApp gave, never the digits of a LID', () => {
  assert.deepEqual(only({ jid: lid, contact: null }), [
    'Contato sem nome',
    null,
  ]);
  const number = '+1 202 555-0101';
  assert.deepEqual(only({ jid: lid, pn, contact: null }), [number, number]);
  assert.deepEqual(only({ jid: pn, contact: { labels: [] } }), [
    number,
    number,
  ]);
  const contact = (field: string, mapping = 'unknown') => ({
    mapping,
    phone: null,
    labels: [label(field, 'Pipa', pn)],
  });
  assert.deepEqual(only({ jid: lid, pn, contact: contact('name') }), [
    'Pipa',
    number,
  ]);
  // A LID with a proven number, when WhatsApp sends none.
  const proven = { mapping: 'known', phone: '+12025550101', labels: [] };
  assert.deepEqual(only({ jid: lid, contact: proven }), [number, number]);
  // WhatsApp did not say who it is, and it still counts.
  assert.deepEqual(only({ jid: null, contact: null }), [
    'Contato sem nome',
    null,
  ]);
  assert.deepEqual(only({ jid: lid, pn, contact: contact('notify') }), [
    '~Pipa',
    number,
  ]);
  // The evidence contradicts itself: neither the name nor the number of the other address.
  const { members } = readGroup({
    participantCount: 1,
    members: [{ jid: lid, pn, contact: contact('name', 'conflict') }],
  });
  assert.deepEqual(members![0]!.addresses, [lid]);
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

test('a member is found by name or by number, however it is written', () => {
  const { members } = readGroup({
    participantCount: 2,
    members: [
      { jid: lid, contact: { labels: [label('name', 'Águia', lid)] } },
      { jid: lid, pn, contact: null },
    ],
  });
  const found = (text: string) =>
    matching(members!, text).map(({ title }) => title);
  assert.deepEqual(found('aguia'), ['Águia']);
  assert.deepEqual(found('(202) 555-01'), ['+1 202 555-0101']);
  // The digits of a LID are not a number.
  assert.deepEqual(found('900000000000001'), []);
});

test('a chat with a member is one with a message, under either address', async () => {
  const message = { id: 'A', contentType: 'conversation' };
  const notice = { id: 'B', stubType: 1 };
  const having = (chats: Record<string, object[]>) =>
    chatWith(
      (_account, command) => {
        const { jid, limit, offset } = command as Asked;
        return Promise.resolve(
          (chats[jid] ?? []).slice(offset, offset + limit),
        );
      },
      '12025550100',
      [lid, pn],
    );
  assert.equal(await having({ [lid]: [message] }), lid);
  assert.equal(await having({ [lid]: [notice], [pn]: [notice, message] }), pn);
  assert.equal(await having({ [lid]: [notice] }), null);
  const page = Array.from({ length: 100 }, () => notice);
  assert.equal(await having({ [lid]: [...page, ...page, message] }), lid);
  // The runtime lists a chat with only a missed call too.
  assert.equal(await having({ [pn]: [{ id: 'C', stubType: 40 }] }), pn);
  await assert.rejects(
    chatWith(() => Promise.reject(new Error('closed')), '1', [lid]),
  );
});
