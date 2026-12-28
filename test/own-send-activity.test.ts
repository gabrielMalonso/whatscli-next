import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { perform } from '../src/operations.js';
import { Store } from '../src/store.js';
import type { Operation } from '../src/store.js';

// A message this CLI sent moves its chat, as in WhatsApp (docs/decisions.md).

process.umask(0o077);

// Fictional identities only.
const jid = '12025550101@s.whatsapp.net';
const other = '12025550102@s.whatsapp.net';
const group = '120363000000000001@g.us';
const member = '900000000000102@lid';
const base = 1700000000;
const { ERROR, PENDING, SERVER_ACK, DELIVERY_ACK } =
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
      store.observeGroupSendReceipt({ ...key, participant: member }),
    );
    assert.equal(activity(store, group).timestamp, base + 21);
  }));

test("any participant's receipt moves a group, and the send stays unconfirmed", () =>
  withStore(async (store) => {
    const key = await send(store, group);
    // A receipt for a message this CLI did not send proves nothing.
    store.observeGroupSendReceipt({ ...key, id: 'unknown' });
    assert.deepEqual(activity(store, group), unmoved);
    store.observeGroupSendReceipt({ ...key, participant: member });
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
    store.fillOwnSendActivity();
    assert.equal(activity(store).timestamp, base + 20);
    assert.equal(activity(store, group).timestamp, base + 21);
    assert.equal(activity(store, other).timestamp, base + 10);
    const filled = () =>
      (store.events(0) as { kind: string; data: unknown }[])
        .filter(({ kind }) => kind === 'own-send-activity-filled')
        .map(({ data }) => data);
    assert.deepEqual(filled(), [{ sends: 2, chats: 2 }]);
    store.fillOwnSendActivity();
    assert.equal(filled().length, 1);
  }));
