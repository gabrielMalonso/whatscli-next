import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { perform } from '../src/operations.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import type { Operation } from '../src/store.js';

// A message this CLI sent moves its chat, as in WhatsApp (docs/decisions.md).

process.umask(0o077);

// Fictional identities only.
const jid = '12025550101@s.whatsapp.net';
const other = '12025550102@s.whatsapp.net';
const lid = '900000000000101@lid';
const group = '120363000000000001@g.us';
const member = '900000000000102@lid';
const base = 1700000000;
const { ERROR, PENDING, SERVER_ACK, DELIVERY_ACK, READ } =
  proto.WebMessageInfo.Status;

const incoming = (chat: string, id: string, timestamp: number): WAMessage => ({
  key: { remoteJid: chat, id, fromMe: false },
  messageTimestamp: timestamp,
  message: { conversation: 'Fictional question' },
});

async function withStore(use: (store: Store) => Promise<void>): Promise<void> {
  const store = new Store(mkdtempSync(join(tmpdir(), 'own-send-activity-')));
  try {
    // `other` was active after `jid` and the group.
    for (const [chat, at] of [
      [jid, base],
      [group, base],
      [other, base + 10],
    ] as const) {
      store.observeMessage(incoming(chat, `in-${at}`, at));
      store.observeChat({ id: chat, unreadCount: 1, archived: false });
    }
    await use(store);
  } finally {
    store.close();
  }
}

/** Sends at `at`; the SDK returns the message as pending. */
async function send(
  store: Store,
  to = jid,
  at = base + 20,
  operation: Operation = { kind: 'send', jid: to, text: 'Fictional answer' },
  early?: (key: WAMessage['key']) => void,
) {
  const record = await perform(
    store,
    `key-${at}`,
    operation,
    () => {},
    async (id) => {
      const key = { remoteJid: to, id, fromMe: true };
      early?.(key);
      return {
        key,
        messageTimestamp: at,
        status: PENDING,
        message:
          operation.kind === 'react'
            ? {
                reactionMessage: {
                  key: { remoteJid: to, id: `in-${base}`, fromMe: false },
                  text: '👍',
                },
              }
            : { conversation: 'Fictional answer' },
      };
    },
  );
  return { remoteJid: to, id: record.messageId!, fromMe: true };
}
const order = (store: Store) => store.chats().map((chat) => chat.jid);
const activity = (store: Store, chat = jid) => store.chatView(chat)!.activity;
const unmoved = {
  timestamp: base,
  source: 'message.messageTimestamp',
};

test('decision: an accepted send moves its chat to the time of the message, and nothing else changes', () =>
  withStore(async (store) => {
    const { activity: _, ...before } = store.chatView(jid)!;
    const filters = [{ unread: true }, { archived: 'not-true' }] as const;
    const selected = () =>
      filters.map((filter) =>
        store
          .chats(100, 0, filter)
          .map((chat) => chat.jid)
          .sort(),
      );
    const chosen = selected();
    const key = await send(store);
    // The SDK's return is no evidence.
    assert.deepEqual(activity(store), unmoved);
    assert.equal(order(store)[0], other);

    store.updateMessage({ key, update: { status: SERVER_ACK } });
    const moved = { timestamp: base + 20, source: 'own-send' };
    assert.deepEqual(activity(store), moved);
    assert.equal(order(store)[0], jid);
    store.updateMessage({ key, update: { status: DELIVERY_ACK } });
    const { activity: after, ...rest } = store.chatView(jid)!;
    assert.deepEqual(after, moved);
    assert.deepEqual({ ...rest, observedAt: 0 }, { ...before, observedAt: 0 });
    assert.deepEqual(selected(), chosen);
    // An older send accepted later takes nothing back.
    const late = await send(store, jid, base + 5);
    store.updateMessage({ key: late, update: { status: SERVER_ACK } });
    assert.deepEqual(activity(store), moved);
    // The next message moves it on, as before.
    store.observeMessage(incoming(jid, 'next', base + 30));
    assert.equal(activity(store).timestamp, base + 30);
  }));

test('a refused or uncertain send, and an accepted reaction, move nothing', () =>
  withStore(async (store) => {
    const refused = await send(store);
    store.updateMessage({ key: refused, update: { status: ERROR } });
    await perform(
      store,
      'uncertain',
      { kind: 'send', jid, text: 'Fictional' },
      () => {},
      async () => {
        throw new Error('Fictional interruption');
      },
    );
    const reaction = await send(store, jid, base + 21, {
      kind: 'react',
      jid,
      target: { id: `in-${base}`, fromMe: false },
      emoji: '👍',
    });
    store.updateMessage({ key: reaction, update: { status: SERVER_ACK } });
    assert.deepEqual(activity(store), unmoved);
  }));

test('an acceptance that arrives before the SDK returns still moves the chat', () =>
  withStore(async (store) => {
    await send(store, jid, base + 20, undefined, (key) =>
      store.updateMessage({ key, update: { status: DELIVERY_ACK } }),
    );
    assert.equal(activity(store).timestamp, base + 20);
    await send(store, group, base + 21, undefined, (key) =>
      store.ownSendActivity.groupReceipt({ ...key, participant: member }),
    );
    assert.equal(activity(store, group).timestamp, base + 21);
  }));

test("any participant's receipt moves a group, and the send stays unconfirmed", () =>
  withStore(async (store) => {
    const key = await send(store, group);
    // A receipt for a message this CLI did not send proves nothing.
    store.ownSendActivity.groupReceipt({ ...key, id: 'unknown' });
    assert.deepEqual(activity(store, group), unmoved);
    store.ownSendActivity.groupReceipt({ ...key, participant: member });
    assert.deepEqual(activity(store, group), {
      timestamp: base + 20,
      source: 'own-send',
    });
    assert.equal(store.request(`key-${base + 20}`)?.acceptance, 'unknown');
  }));

test('the first start fills the activity older builds left behind, once', () =>
  withStore(async (store) => {
    const direct = await send(store);
    store.updateMessage({ key: direct, update: { status: SERVER_ACK } });
    const toGroup = await send(store, group, base + 21);
    store.event('participant-receipts', [
      { key: { ...toGroup, participant: member }, receipt: {} },
    ]);
    // Never accepted.
    await send(store, other, base + 22);
    // As an older build left it.
    store.db
      .prepare(
        "UPDATE chats SET activity_timestamp=?,activity_source='message.messageTimestamp' WHERE jid=?",
      )
      .run(base, jid);
    store.ownSendActivity.fill();
    assert.equal(activity(store).timestamp, base + 20);
    assert.equal(activity(store, group).timestamp, base + 21);
    assert.equal(activity(store, other).timestamp, base + 10);
    const filled = () =>
      (store.events(0) as { kind: string; data: unknown }[])
        .filter(({ kind }) => kind === 'own-send-activity-filled')
        .map(({ data }) => data);
    assert.deepEqual(filled(), [{ sends: 2, chats: 2 }]);
    store.ownSendActivity.fill();
    assert.equal(filled().length, 1);
  }));

test('a proven route: a receipt from one device of the recipient moves the LID chat', () =>
  withStore(async (store) => {
    const lid = '123450001@lid';
    store.observeMapping(jid, lid, 'lid-mapping.update', 1);
    const record = await perform(
      store,
      'routed',
      { kind: 'send', jid, text: 'Fictional answer' },
      () => {},
      async (id, to) => ({
        key: { remoteJid: to, id: id!, fromMe: true },
        messageTimestamp: base + 20,
        status: PENDING,
        message: { conversation: 'Fictional answer' },
      }),
      {
        pending: new Map(),
        route: async () => ({
          status: 'proven',
          jid: lid,
          source: 'baileys.executeUSyncQuery/lid',
          limit: 'server-association-at-query-time',
          observedAt: 1,
        }),
      },
    );
    assert.equal(record.route?.jid, lid);
    store.updateMessage({
      key: {
        remoteJid: '123450001:29@lid',
        id: record.messageId!,
        fromMe: true,
      },
      update: { status: DELIVERY_ACK },
    });
    for (const half of [jid, lid])
      assert.equal(activity(store, half).timestamp, base + 20);
  }));

test('receipts from one device of the person count for a send to the exact JID', () =>
  withStore(async (store) => {
    for (const [index, to] of [lid, jid].entries()) {
      store.observeMessage(incoming(to, `seed-${index}`, base));
      const at = base + 20 + index;
      const { id: messageId } = await send(store, to, at);
      const status = () =>
        store.messages(to).find(({ key }) => key.id === messageId)?.status;
      const update = (remoteJid: string, value: number) =>
        store.updateMessage({
          key: { remoteJid, id: messageId, fromMe: true },
          update: { status: value },
        });
      update(to, SERVER_ACK);
      const before = store.request(`key-${at}`);
      // Another person, and a device address the SDK does not accept.
      update(member, READ);
      update(to.replace('@', ':99@'), READ);
      // The other direction: not a receipt of an own message.
      store.updateMessage({
        key: {
          remoteJid: to.replace('@', ':29@'),
          id: `seed-${index}`,
          fromMe: false,
        },
        update: { status: READ },
      });
      assert.equal(
        store.messages(to).find(({ key }) => key.id === `seed-${index}`)
          ?.status,
        undefined,
      );
      assert.deepEqual(store.request(`key-${at}`), before);

      update(to.replace('@', ':29@'), DELIVERY_ACK);
      assert.equal(status(), DELIVERY_ACK);
      update(to.replace('@', ':29@'), READ);
      assert.equal(status(), READ);
      assert.partialDeepStrictEqual(store.request(`key-${at}`), {
        acceptance: 'server-ack',
        delivery: 'delivered',
        read: 'read',
      });
    }
  }));

test('deleting a message for everyone does not move its chat', () =>
  withStore(async (store) => {
    for (const [fromMe, id] of [
      [false, `in-${base}`],
      [true, 'mine'],
    ] as const) {
      if (fromMe)
        store.observeMessage({
          key: { remoteJid: jid, id, fromMe },
          messageTimestamp: base,
          message: { conversation: 'Fictional answer' },
        });
      const revocation: WAMessage = {
        key: { remoteJid: jid, id: `revoke-${id}`, fromMe },
        messageTimestamp: base + 50,
        message: {
          protocolMessage: {
            type: proto.Message.ProtocolMessage.Type.REVOKE,
            key: { remoteJid: jid, id, fromMe: true },
          },
        },
      };
      store.observeMessage(revocation, true, 'notify');
      store.observeChat({ id: jid, messages: [{ message: revocation }] });
      // The SDK derives this from the first incoming message of a history chunk.
      store.observeChat(
        { id: jid, lastMessageRecvTimestamp: base + 50 },
        'history',
        undefined,
        store
          .settledTimes([
            { ...revocation, key: { ...revocation.key, fromMe: false } },
          ])
          .get(jid),
      );
      assert.equal(
        store.deletion({ remoteJid: jid, id, fromMe })?.source,
        'revoke',
      );
      assert.equal(store.chatView(jid)?.activity.timestamp, base);
    }
    // Any other message still does.
    store.observeMessage(incoming(jid, 'later', base + 60), true, 'notify');
    assert.equal(store.chatView(jid)?.activity.timestamp, base + 60);
  }));

test('a late receipt does not move a chat deleted since and started again', () =>
  withStore(async (store) => {
    const key = await send(store, group);
    store.observeChatDeletion(group);
    store.observeChat({ id: group, unreadCount: 0 });
    store.ownSendActivity.groupReceipt({ ...key, participant: member });
    assert.equal(activity(store, group).timestamp, null);
  }));

test('the start seeds the unread numbers, then fills the activity, and a failed fill stops nothing', async () => {
  for (const fails of [false, true]) {
    const directory = mkdtempSync(join(tmpdir(), 'own-send-activity-'));
    const start = async () => {
      const runtime = createRuntime({ dataDir: directory, connect: false });
      await runtime.close();
      return new Store(directory);
    };
    const before = new Store(directory);
    before.observeMessage(incoming(jid, 'in', base));
    before.observeChat({ id: jid, unreadCount: 0 });
    const key = await send(before);
    before.updateMessage({ key, update: { status: SERVER_ACK } });
    before.db.exec(`UPDATE chats SET activity_timestamp=${base},
        activity_source='message.messageTimestamp';
      DELETE FROM values_store WHERE category='unread-base'`);
    if (fails)
      before.db.exec(`CREATE TRIGGER fictional_failure BEFORE UPDATE ON chats
        BEGIN SELECT RAISE(ABORT, 'fictional disk failure'); END`);
    before.close();

    let store = await start();
    if (fails) {
      assert.ok(
        (store.events(0) as { kind: string }[]).some(
          ({ kind }) => kind === 'own-send-activity-fill-failed',
        ),
      );
      assert.equal(activity(store).timestamp, base);
      store.db.exec('DROP TRIGGER fictional_failure');
      store.close();
      store = await start();
    }
    assert.equal(activity(store).timestamp, base + 20);
    // The number starts at the other person's message, not at the send.
    assert.equal(
      store.get<{ timestamp: number }>('unread-base', jid)?.timestamp,
      base,
    );
    store.close();
  }
});
