import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Call, ReadCommand } from '../bridge.ts';
import { chatWith, newChat, numberOf } from './someone.ts';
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
});
