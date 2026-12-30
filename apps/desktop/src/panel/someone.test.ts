import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { Call, ReadCommand } from '../bridge.ts';
import { People } from '../conversation/people.ts';
import {
  calledBy,
  chatWith,
  newChat,
  numberOf,
  reach,
  savableOf,
  savedNow,
  someoneOf,
} from './someone.ts';
import type { Someone } from './someone.ts';

const lid = '900000000000001@lid';
const pn = '12025550101@s.whatsapp.net';
const account = '12025550100';
const message = { id: 'A', contentType: 'conversation' };
const notice = { id: 'B', stubType: 1 };

/** A runtime with these messages, and what `chat` and `resolve` answer there. */
function runtime(
  messages: Record<string, object[]>,
  {
    chats = {},
    resolved = null,
  }: { chats?: Record<string, object | null>; resolved?: unknown } = {},
) {
  const asked: ReadCommand[] = [];
  const call: Call = (_account, command) => {
    asked.push(command);
    const { command: name } = command;
    return Promise.resolve(
      name === 'messages'
        ? (messages[command.jid] ?? []).slice(
            command.offset,
            command.offset + command.limit,
          )
        : name === 'chat'
          ? command.jid in chats
            ? chats[command.jid]
            : { jid: command.jid }
          : name === 'resolve'
            ? resolved
            : assert.fail(name),
    );
  };
  return { call, asked };
}

test('a chat with someone is one with a message, under either address', async () => {
  const having = (messages: Record<string, object[]>) =>
    chatWith(runtime(messages).call, account, [lid, pn]);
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

test('a chat opens under the address that takes what is written', async () => {
  const opens = (address: string, chats: Record<string, object | null>) =>
    chatWith(
      runtime({ [lid]: [message], [pn]: [message] }, { chats }).call,
      account,
      [address],
    );
  const joined = { jid: lid, jids: [lid, pn] };
  assert.equal(await opens(pn, { [pn]: { joined } }), lid);
  // Nobody answered under the LID yet: only the number takes something.
  const existence = { routeFrom: pn };
  const both = { [pn]: { joined }, [lid]: { existence } };
  assert.equal(await opens(lid, both), pn);
  // That number can be someone else's by now.
  assert.equal(await opens(lid, { [pn]: {}, [lid]: { existence } }), lid);
  assert.equal(await opens(pn, both), pn);
  // Messages without a chat are no proof that it takes any.
  assert.equal(await opens(lid, { [lid]: null }), null);
});

test('a new chat needs a number that WhatsApp gave, without a contradiction', () => {
  const someone: Someone = {
    jid: lid,
    name: null,
    title: 'Contato sem nome',
    phone: '+1 202 555-0101',
    conflict: false,
    addresses: [lid],
    self: false,
  };
  assert.equal(numberOf(someone), '+12025550101');
  // Never the digits of the LID.
  assert.equal(numberOf({ ...someone, phone: null }), null);
  assert.equal(numberOf({ ...someone, conflict: true }), null);
  assert.equal(numberOf({ ...someone, self: true }), null);
  assert.equal(numberOf({ ...someone, phone: '+1 202' }), null);
});

test('a new chat goes only to the number that WhatsApp confirms, asked once', async () => {
  const resolve = async (
    resolved: unknown,
    messages: Record<string, object[]> = {},
  ) => {
    const { call, asked } = runtime(messages, { resolved });
    const jid = await newChat(call, account, '+12025550101');
    assert.deepEqual(
      asked.filter(({ command }) => command === 'resolve'),
      [{ command: 'resolve', phone: '+12025550101' }],
    );
    return jid;
  };
  assert.equal(await resolve({ status: 'confirmed', jid: pn }), pn);
  assert.equal(await resolve({ status: 'unknown', jid: null }), null);
  assert.equal(await resolve({ status: 'unknown', jid: pn }), null);
  assert.equal(await resolve({ status: 'confirmed', jid: lid }), null);
  assert.equal(await resolve(null), null);
  // WhatsApp writes the number in another way, which has a chat.
  const other = '12025550199@s.whatsapp.net';
  const confirmed = { status: 'confirmed', jid: other };
  assert.equal(await resolve(confirmed, { [other]: [message] }), other);
  // A "no" of WhatsApp is one, and no answer is not.
  const reason = 'whatsapp-answered-out';
  assert.equal(await resolve({ status: 'unknown', reason, jid: null }), null);
  for (const reason of ['missing-or-partial-response', 'sdk-query-failed'])
    await assert.rejects(resolve({ status: 'unknown', reason, jid: null }), {
      code: 'NO_ANSWER',
    });
});

test('who is reached has a chat, or a number that is asked about only for a click still wanted', async () => {
  const number = '+12025550101';
  const go = async (
    messages: Record<string, object[]>,
    { connected = true, wanted = true, known = null as string | null } = {},
  ) => {
    const resolved = { status: 'confirmed', jid: pn };
    const { call, asked } = runtime(messages, { resolved });
    const whom = { known, addresses: [pn], number };
    const jid = await reach(call, account, whom, {
      connected,
      wanted: () => wanted,
    }).catch((error: unknown) => (error as { code: string }).code);
    return [jid, asked.some(({ command }) => command === 'resolve')];
  };
  assert.deepEqual(await go({}), [pn, true]);
  // One that is there opens without a question, and without a connection.
  assert.deepEqual(await go({ [pn]: [message] }, { connected: false }), [
    pn,
    false,
  ]);
  assert.deepEqual(await go({}, { known: lid }), [lid, false]);
  assert.deepEqual(await go({}, { connected: false }), [
    'PRECONDITION_FAILED',
    false,
  ]);
  assert.deepEqual(await go({}, { wanted: false }), [null, false]);
});

test('the name in a shared contact shows only for who has none here', () => {
  const someone: Someone = {
    jid: pn,
    name: null,
    title: '+1 202 555-0101',
    phone: '+1 202 555-0101',
    conflict: false,
    addresses: [pn],
    self: false,
  };
  assert.equal(calledBy(someone, 'Robô').title, 'Robô');
  assert.equal(calledBy(someone, null), someone);
  const saved = { ...someone, name: 'Dragão', title: 'Dragão' };
  assert.equal(calledBy(saved, 'Robô'), saved);
});

/** What an account knows of these people, once it was read. */
async function knowing(contacts: Record<string, object>) {
  const people = new People(
    (_account, command) =>
      Promise.resolve('jid' in command ? contacts[command.jid] : {}),
    account,
  );
  people.want(Object.keys(contacts));
  await settle();
  return people;
}
const contactOf = (
  jid: string,
  fields: Record<string, string>,
  status = 'unknown',
) => ({
  phone: jid === lid ? null : '+12025550101',
  mapping: { status },
  contacts: [
    {
      jid,
      metadata: Object.fromEntries(
        Object.entries(fields).map(([field, value]) => [field, { value }]),
      ),
    },
  ],
});
const member = {
  jid: lid,
  name: '~Pipa',
  title: '~Pipa',
  phone: '+1 202 555-0101',
  conflict: false,
  addresses: [lid, pn],
  self: false,
  saidAt: 0,
};

test('a member can be saved by the number that WhatsApp gives beside the LID', async () => {
  const contacts = {
    [lid]: contactOf(lid, { notify: 'Pipa' }),
    [pn]: contactOf(pn, {}),
  };
  const people = await knowing(contacts);
  assert.deepEqual(savableOf(people, member), {
    number: '+12025550101',
    addresses: [lid, pn],
    name: null,
    profile: 'Pipa',
  });
  assert.equal(savableOf(people, member, 'Do cartão')?.profile, 'Do cartão');
  assert.equal(savedNow(people, member), member);

  // Saved under the number, the LID has the name too.
  const saved = await knowing({
    ...contacts,
    [pn]: contactOf(pn, { name: 'Pipa Lima' }),
  });
  assert.equal(savableOf(saved, member)?.name, 'Pipa Lima');
  assert.equal(savedNow(saved, member).title, 'Pipa Lima');
  // What the group said after that is newer.
  const newer = { ...member, saidAt: Date.now() + 1 };
  assert.equal(savedNow(saved, newer), newer);
});

test('nobody is saved without a number, with a doubt about it, or before it is known who they are', async () => {
  const people = await knowing({
    [lid]: contactOf(lid, {}),
    [pn]: contactOf(pn, {}),
  });
  const no = (someone: Partial<Someone>, known = people) =>
    assert.equal(savableOf(known, { ...member, ...someone }), null);
  no({ phone: null });
  no({ conflict: true });
  no({ self: true });
  no({ phone: '+1 202 555-0100' });
  no({ addresses: [] });
  no({ addresses: ['120363000000000001@g.us'] });
  no({}, await knowing({ [lid]: contactOf(lid, {}) }));
  no(
    {},
    await knowing({
      [lid]: contactOf(lid, {}),
      [pn]: contactOf(pn, {}, 'conflict'),
    }),
  );
  assert.equal(savableOf(people, someoneOf(people, lid)), null);
});
