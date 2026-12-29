import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initAuthCreds, makeEventBuffer, proto } from 'baileys';
import type { WAMessage, WAMessageKey, WASocket } from 'baileys';
import { pino } from 'pino';
import processMessage from 'baileys/lib/Utils/process-message.js';
import { createRuntime } from '../src/runtime.js';
import { object } from '../src/protocol.js';
import { Store } from '../src/store.js';
import { appStateSeam, mutation } from './fixtures/app-state.js';

// Own-device read receipts follow WhatsApp Web: reading the newest incoming
// message reads the conversation; a manual unread marker leaves only through
// app-state or a newer incoming message. See docs/internals/web-parity.md.

process.umask(0o077);
const jid = '12025550101@s.whatsapp.net';
const peerLid = '900000000000101@lid';
const control = '12025550102@s.whatsapp.net';
const group = '120363000000000001@g.us';
const author = '900000000000102@lid';
const otherMember = '900000000000103@lid';
const me = '12025550199@s.whatsapp.net';
const meDevice = '12025550199:7@s.whatsapp.net';
const lid = '900000000000099@lid';
const base = 1700000000;
const logger = pino({ level: 'silent' });

type Seed = (store: Store) => void;

/** The default seed: an archived chat with one earlier incoming message. */
const seedChat =
  (initial: number | null = 0, chatJid = jid): Seed =>
  (store) => {
    store.observeChat({ id: chatJid, unreadCount: initial, archived: true });
    store.observeMessage({
      key: { remoteJid: chatJid, id: 'previous', fromMe: false },
      messageTimestamp: base,
      message: { conversation: 'Fictional earlier message' },
    });
  };

function fixture(seed: Seed | null = seedChat()) {
  const directory = mkdtempSync(join(tmpdir(), 'own-read-'));
  const store = new Store(directory);
  store.set('auth', 'creds', {
    ...initAuthCreds(),
    me: { id: meDevice, lid, name: 'Fictional owner' },
  });
  seed?.(store);
  store.close();
  return connect(directory);
}

/** A runtime on an existing data directory, as after a restart. */
function connect(directory: string) {
  const ev = makeEventBuffer(logger);
  let version = 0;
  const appState = appStateSeam();
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      appState.connect(config);
      return {
        ev,
        ws: { isClosed: true },
        // The server accepts every patch; WhatsApp never echoes it back.
        ...appState.one,
        appPatch: async (...[patch]: Parameters<WASocket['appPatch']>) => {
          appState.reply(patch, ++version);
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  const message = (
    id = 'fictional-incoming',
    timestamp = base + 10,
    chatJid = jid,
    participant?: string,
  ): WAMessage => ({
    key: {
      remoteJid: chatJid,
      id,
      fromMe: false,
      ...(participant ? { participant } : {}),
    },
    messageTimestamp: timestamp,
    message: { conversation: 'Fictional fixture' },
  });
  /** An incoming message with its SDK increment, as processMessage emits it. */
  const incoming = (msg = message(), count = 1) => {
    ev.emit('chats.update', [
      {
        id: msg.key.remoteJid!,
        unreadCount: count,
        messages: [{ message: msg }],
        conversationTimestamp: msg.messageTimestamp ?? null,
      },
    ]);
    ev.emit('messages.upsert', { messages: [msg], type: 'notify' });
    return msg;
  };
  /** A read receipt as the SDK emits it (status update, then receipt). */
  const receipt = (key: WAMessageKey, readAt = base + 100, userJid = me) => {
    ev.emit('messages.update', [
      { key, update: { status: proto.WebMessageInfo.Status.READ } },
    ]);
    ev.emit('message-receipt.update', [
      { key, receipt: { userJid, readTimestamp: readAt } },
    ]);
  };
  /** A synced "mark as unread/read" from another device, then its counter. */
  const manual = (read: boolean, timestampMs: number, chatJid = jid) => {
    version++;
    appState.sync(version + 100, [
      mutation({ read }, chatJid, {
        timestamp: timestampMs,
        messageRange: {
          lastMessageTimestamp: base,
          messages: [
            { key: { id: 'previous', fromMe: false }, timestamp: base },
          ],
        },
      }),
    ]);
    ev.emit('chats.update', [{ id: chatJid, unreadCount: read ? 0 : -1 }]);
  };
  /** The SDK's own upsert and processMessage path, buffered like upsertMessage. */
  const notify = async (msg: WAMessage) => {
    const separate = !ev.isBuffering();
    if (separate) ev.buffer();
    try {
      ev.emit('messages.upsert', { messages: [msg], type: 'notify' });
      await processMessage(msg, {
        ev,
        creds: { me: { id: me }, accountSettings: { unarchiveChats: false } },
        logger,
        shouldProcessHistoryMsg: false,
        options: {},
        getMessage: async () => undefined,
      } as unknown as Parameters<typeof processMessage>[1]);
    } finally {
      if (separate) ev.flush();
    }
  };
  const chat = async (chatJid = jid) =>
    object(await runtime.execute({ command: 'chat', jid: chatJid }));
  const events = async (kind: string) =>
    (
      (await runtime.execute({
        command: 'events',
        kind,
        after: 0,
      })) as unknown[]
    ).map((entry) => object(object(entry).data));
  return {
    directory,
    runtime,
    ev,
    message,
    incoming,
    receipt,
    manual,
    notify,
    chat,
    events,
    queue: (observedOnly = false) =>
      runtime.execute({
        command: 'chats',
        unread: true,
        observedOnly,
        limit: 100,
        offset: 0,
      }) as Promise<unknown[]>,
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
}

const observation = (chat: Record<string, unknown>) =>
  object(chat.readObservation);

test('a new conversation becomes read by its own receipt, without an earlier zero, across restart', async () => {
  let f = fixture(null);
  try {
    const msg = f.incoming(f.message('first', base + 10, peerLid));
    assert.equal((await f.chat(peerLid)).unread, true);
    f.receipt(msg.key, base + 20, lid);
    const chat = await f.chat(peerLid);
    assert.equal(chat.unread, false);
    assert.deepEqual(observation(chat), {
      source: 'own-device-receipts',
      scope: 'newest-incoming',
      messages: [{ id: 'first', timestamp: base + 10 }],
      readAt: base + 20,
    });
    assert.equal((await f.events('chat-read-receipts')).length, 1);
  } finally {
    await f.close();
  }
  f = connect(f.directory);
  try {
    assert.equal((await f.chat(peerLid)).unread, false);
    // Reopen counts from the newer message.
    const next = f.incoming(f.message('second', base + 30, peerLid));
    const reopened = await f.chat(peerLid);
    assert.equal(reopened.unread, true);
    assert.equal(reopened.readObservation, undefined);
    f.receipt(next.key, base + 40, lid);
    assert.equal((await f.chat(peerLid)).unread, false);
  } finally {
    await f.close();
  }
});

test('a receipt for the newest message reads a chat whose snapshot had a count', async () => {
  const f = fixture(seedChat(5));
  try {
    f.ev.emit('messages.upsert', {
      messages: [
        f.message('older', base + 10),
        f.message('newest', base + 20),
        f.message('middle', base + 15),
      ],
      type: 'append',
    });
    assert.equal((await f.chat()).unread, true);
    f.receipt(f.message('newest', base + 20).key);
    const chat = await f.chat();
    assert.equal(chat.unread, false);
    assert.equal(chat.unreadCount, 0);
    assert.equal(chat.archived, true);
    assert.deepEqual(await f.queue(), []);
    assert.deepEqual(await f.queue(true), []);
  } finally {
    await f.close();
  }
});

test('a receipt for an older message never reads a newer unread one', async () => {
  const f = fixture();
  try {
    const first = f.incoming(f.message('first', base + 10));
    const second = f.incoming(f.message('second', base + 20));
    f.receipt(first.key);
    f.receipt(first.key);
    f.receipt({ ...first.key, remoteJid: control });
    assert.equal((await f.chat()).unread, true);
    assert.equal((await f.queue(true)).length, 1);
    f.receipt(second.key);
    assert.equal((await f.chat()).unread, false);
    f.receipt(first.key, base + 200);
    assert.equal((await f.events('chat-read-receipts')).length, 1);
  } finally {
    await f.close();
  }
});

test('equal-second messages each need their own receipt', async () => {
  const f = fixture();
  try {
    f.ev.buffer();
    const a = f.incoming(f.message('same-a', base + 10));
    const b = f.incoming(f.message('same-b', base + 10));
    f.ev.flush();
    f.receipt(b.key);
    assert.equal((await f.chat()).unread, true);
    f.receipt(a.key);
    const chat = await f.chat();
    assert.equal(chat.unread, false);
    assert.deepEqual(
      (observation(chat).messages as unknown[]).map((m) => object(m).id),
      ['same-b', 'same-a'],
    );
  } finally {
    await f.close();
  }
});

test("a group reads by the account's own receipt, never by another member's", async () => {
  const f = fixture(seedChat(0, group));
  try {
    const msg = f.incoming(f.message('group-new', base + 10, group, author));
    assert.equal((await f.chat(group)).unread, true);
    // The SDK keys a group own receipt with the reading device as participant.
    const ownKey = { remoteJid: group, id: 'group-new', fromMe: false };
    f.receipt({ ...ownKey, participant: otherMember }, base + 20, otherMember);
    f.receipt({ ...ownKey, participant: author }, base + 20, author);
    assert.equal((await f.chat(group)).unread, true);
    f.receipt({ ...ownKey, participant: meDevice }, base + 20, me);
    assert.equal((await f.chat(group)).unread, false);
    // A receipt naming another author narrows to that author's message.
    const next = f.incoming(f.message('group-next', base + 30, group, author));
    f.receipt({ ...next.key, participant: otherMember }, base + 40, lid);
    assert.equal((await f.chat(group)).unread, true);
    f.receipt(msg.key, base + 40, lid);
    assert.equal((await f.chat(group)).unread, true);
    f.receipt(next.key, base + 40, lid);
    assert.equal((await f.chat(group)).unread, false);
  } finally {
    await f.close();
  }
});

test('a manual marker from another device stays through a receipt until app-state reads it', async () => {
  const f = fixture();
  try {
    const msg = f.incoming(f.message('before-marker', base + 10));
    f.manual(false, (base + 50) * 1000);
    f.receipt(msg.key, base + 60);
    const chat = await f.chat();
    assert.equal(chat.unread, true);
    assert.deepEqual(chat.readReconciliation, {
      status: 'insufficient-evidence',
      reason: 'manual-unread-marker-unconfirmed',
      source: 'own-device-receipt',
      scope: 'message',
      message: { id: 'before-marker', timestamp: base + 10 },
      readAt: base + 60,
      receivedAt: object(chat.readReconciliation).receivedAt,
    });
    f.manual(true, (base + 70) * 1000);
    const read = await f.chat();
    assert.equal(read.unread, false);
    assert.equal(read.readReconciliation, undefined);
  } finally {
    await f.close();
  }
});

test('a newer message replaces a marker from another device, and its receipt reads the chat across restart', async () => {
  let f = fixture();
  try {
    f.incoming(f.message('before-marker', base + 10));
    f.manual(false, (base + 50) * 1000);
    // The same second as the marker keeps it.
    const tie = f.incoming(f.message('same-second', base + 50));
    f.receipt(tie.key, base + 55);
    assert.equal((await f.chat()).unread, true);
    assert.equal((await f.events('chat-unread-marker-superseded')).length, 0);
    f.manual(false, (base + 60) * 1000);
  } finally {
    await f.close();
  }
  f = connect(f.directory);
  try {
    const after = f.incoming(f.message('after-marker', base + 61));
    const counted = await f.chat();
    assert.equal(counted.unread, true);
    const [superseded] = await f.events('chat-unread-marker-superseded');
    assert.deepEqual(object(superseded).marker, {
      source: 'app-state',
      at: (base + 60) * 1000,
    });
    f.receipt(after.key, base + 70);
    assert.equal((await f.chat()).unread, false);
  } finally {
    await f.close();
  }
});

test('a marker that arrives after a newer message is already a count', async () => {
  const f = fixture();
  try {
    const msg = f.incoming(f.message('newer', base + 61));
    f.manual(false, (base + 60) * 1000);
    assert.equal((await f.chat()).unread, true);
    f.receipt(msg.key, base + 70);
    assert.equal((await f.chat()).unread, false);
  } finally {
    await f.close();
  }
});

test('an older message delivered late keeps the marker', async () => {
  const f = fixture();
  try {
    f.manual(false, (base + 60) * 1000);
    const late = f.incoming(f.message('older-late', base + 40));
    f.receipt(late.key, base + 70);
    const chat = await f.chat();
    assert.equal(chat.unread, true);
    assert.ok(chat.readReconciliation);
  } finally {
    await f.close();
  }
});

test("the CLI's own unread leaves only for a message newer than the server's acceptance", async () => {
  const now = Math.floor(Date.now() / 1000);
  const f = fixture((store) => {
    store.observeChat({ id: jid, unreadCount: 0 });
    store.observeMessage({
      key: { remoteJid: jid, id: 'previous', fromMe: false },
      messageTimestamp: now - 100,
      message: { conversation: 'Fictional earlier message' },
    });
  });
  try {
    const result = object(
      await f.runtime.execute({
        command: 'mark-read',
        jid,
        value: false,
        key: 'fictional-unread',
      }),
    );
    const accepted = object(object(result.request).appStateResponse);
    assert.equal(accepted.status, 'version-matched');
    // Without a new message, a receipt alone keeps the marker.
    f.receipt({ remoteJid: jid, id: 'previous', fromMe: false }, now);
    let chat = await f.chat();
    assert.equal(chat.unread, null);
    assert.deepEqual(object(chat.pending).unread, {
      key: 'fictional-unread',
      value: true,
    });
    assert.ok(chat.readReconciliation);
    // A message newer than the acceptance turns it into a count.
    const later = f.incoming(f.message('after-unread', now + 5));
    chat = await f.chat();
    assert.equal(chat.unread, true);
    assert.deepEqual(chat.pending, {});
    const [superseded] = await f.events('chat-unread-marker-superseded');
    assert.deepEqual(object(superseded).marker, {
      source: 'cli',
      key: 'fictional-unread',
      at: accepted.receivedAt,
    });
    assert.deepEqual(object(superseded).message, {
      id: 'after-unread',
      timestamp: now + 5,
    });
    f.receipt(later.key, now + 10);
    assert.equal((await f.chat()).unread, false);
  } finally {
    await f.close();
  }
});

test("a message older than the CLI's acceptance resolves the pending intent but keeps the marker", async () => {
  const now = Math.floor(Date.now() / 1000);
  const f = fixture(null);
  try {
    f.incoming(f.message('previous', now - 100));
    await f.runtime.execute({
      command: 'mark-read',
      jid,
      value: false,
      key: 'fictional-unread',
    });
    const late = f.incoming(f.message('older-late', now - 50));
    const chat = await f.chat();
    assert.equal(chat.unread, true);
    assert.deepEqual(chat.pending, {});
    f.receipt(late.key, now);
    assert.equal((await f.chat()).unread, true);
    assert.equal((await f.events('chat-unread-marker-superseded')).length, 0);
  } finally {
    await f.close();
  }
});

test("a receipt replaces the CLI's accepted read with an observation; the CLI's read clears an older marker", async () => {
  const f = fixture();
  try {
    const msg = f.incoming(f.message('marked', base + 10));
    f.manual(false, (base + 50) * 1000);
    await f.runtime.execute({
      command: 'mark-read',
      jid,
      value: true,
      key: 'fictional-read',
    });
    assert.equal(object((await f.chat()).unreadBasis).key, 'fictional-read');
    f.receipt(msg.key, base + 60);
    const chat = await f.chat();
    assert.equal(chat.unread, false);
    assert.equal(chat.unreadBasis, undefined);
    assert.deepEqual(chat.pending, {});
    assert.equal(observation(chat).source, 'own-device-receipts');
  } finally {
    await f.close();
  }
});

test('a receipt that arrives before its message waits for it, also across restart, and never reads another chat', async () => {
  let f = fixture(seedChat(0, control));
  try {
    f.ev.buffer();
    const msg = f.message('offline', base + 10);
    f.receipt(msg.key, base + 20);
    f.incoming(msg);
    f.incoming(f.message('control-offline', base + 11, control));
    f.ev.flush();
    assert.equal((await f.chat()).unread, false);
    assert.equal((await f.chat(control)).unread, true);
    // Unbuffered, the receipt is stored before the message exists.
    f.receipt(f.message('after-restart', base + 30).key, base + 40);
    assert.equal((await f.chat()).unread, false);
  } finally {
    await f.close();
  }
  f = connect(f.directory);
  try {
    f.incoming(f.message('after-restart', base + 30));
    assert.equal((await f.chat()).unread, false);
    assert.equal((await f.chat(control)).unread, true);
  } finally {
    await f.close();
  }
});

test('a waiting receipt older than its message never reads the chat', async () => {
  const f = fixture();
  try {
    f.receipt(f.message('early', base + 30).key, base + 20);
    f.incoming(f.message('early', base + 30));
    assert.equal((await f.chat()).unread, true);
  } finally {
    await f.close();
  }
});

test('a deleted conversation reads again by the receipt of its first new message, never by an old one', async () => {
  const f = fixture();
  try {
    const old = f.incoming(f.message('before-delete', base + 10));
    f.ev.emit('chats.delete', [jid]);
    f.receipt(old.key);
    assert.equal(await f.runtime.execute({ command: 'chat', jid }), null);
    f.ev.emit('chats.upsert', [{ id: jid, archived: true }]);
    f.receipt(old.key);
    assert.equal((await f.chat()).unread, null);
    const msg = f.incoming(f.message('after-delete', base + 50));
    assert.equal((await f.chat()).unread, true);
    f.receipt(msg.key, base + 60, lid);
    assert.equal((await f.chat()).unread, false);
    const messages = (await f.runtime.execute({
      command: 'messages',
      jid,
      limit: 10,
      offset: 0,
    })) as unknown[];
    assert.ok(messages.map(object).some((m) => m.id === 'before-delete'));
  } finally {
    await f.close();
  }
});

test('a synced read stays observed when messages of different seconds leave one buffer after it', async () => {
  for (const chatJid of [jid, group]) {
    const f = fixture(seedChat(0, chatJid));
    try {
      f.ev.buffer();
      for (const second of [10, 11, 12])
        await f.notify(
          f.message(
            `buffered-${second}`,
            base + second,
            chatJid,
            chatJid === group ? author : undefined,
          ),
        );
      f.manual(true, (base + 20) * 1000, chatJid);
      assert.equal((await f.chat(chatJid)).unread, false);
      f.ev.flush();
      const chat = await f.chat(chatJid);
      assert.equal(chat.unread, false);
      assert.equal(chat.unreadCount, 0);
      // A message the SDK did not count still makes the zero unknown.
      f.ev.emit('messages.upsert', {
        messages: [
          f.message(
            'uncounted',
            base + 30,
            chatJid,
            chatJid === group ? author : undefined,
          ),
        ],
        type: 'append',
      });
      assert.equal((await f.chat(chatJid)).unread, null);
    } finally {
      await f.close();
    }
  }
});

test('deleting a chat retires its read diagnostics', async () => {
  const f = fixture(seedChat(-1));
  try {
    f.receipt({ remoteJid: jid, id: 'previous', fromMe: false });
    assert.ok((await f.chat()).readReconciliation);
    f.ev.emit('chats.delete', [jid]);
    f.ev.emit('chats.upsert', [{ id: jid, archived: true }]);
    const chat = await f.chat();
    assert.equal(chat.unread, null);
    assert.equal(chat.readReconciliation, undefined);
  } finally {
    await f.close();
  }
});

for (const invalid of [
  'other-user',
  'outgoing',
  'old-time',
  'invalid-time',
  'other-chat',
  'direct-participant',
  'broadcast',
] as const) {
  test(`a ${invalid} receipt cannot read the conversation`, async () => {
    const f = fixture();
    try {
      const msg = f.incoming();
      const key = {
        ...msg.key,
        ...(invalid === 'outgoing' ? { fromMe: true } : {}),
        ...(invalid === 'other-chat' ? { remoteJid: control } : {}),
        ...(invalid === 'direct-participant' ? { participant: author } : {}),
        ...(invalid === 'broadcast' ? { remoteJid: 'status@broadcast' } : {}),
      };
      f.receipt(
        key,
        invalid === 'old-time'
          ? base
          : invalid === 'invalid-time'
            ? 0
            : base + 100,
        invalid === 'other-user' ? jid : me,
      );
      assert.equal((await f.chat()).unread, true);
    } finally {
      await f.close();
    }
  });
}

test('own messages and reactions are neutral: they neither count nor block a receipt', async () => {
  const f = fixture();
  try {
    const msg = f.incoming(f.message('last-incoming', base + 10));
    f.ev.emit('messages.upsert', {
      messages: [
        {
          key: { remoteJid: jid, id: 'own-reply', fromMe: true },
          messageTimestamp: base + 20,
          message: { conversation: 'Fictional own reply' },
        },
        {
          key: { remoteJid: jid, id: 'reaction', fromMe: false },
          messageTimestamp: base + 30,
          message: {
            reactionMessage: {
              key: msg.key,
              text: '👍',
              senderTimestampMs: (base + 30) * 1000,
            },
          },
        },
      ],
      type: 'notify',
    });
    assert.equal((await f.chat()).unread, true);
    f.receipt(msg.key);
    const chat = await f.chat();
    assert.equal(chat.unread, false);
    assert.equal(chat.archived, true);
  } finally {
    await f.close();
  }
});

test('a reaction stored after its own deletion neither reopens a read chat nor proves a read', () => {
  const store = new Store(mkdtempSync(join(tmpdir(), 'own-read-')));
  try {
    const reaction = (id: string): WAMessage => ({
      key: { remoteJid: jid, id, fromMe: false },
      messageTimestamp: base + 30,
      message: {
        reactionMessage: {
          key: { remoteJid: jid, id: 'previous', fromMe: false },
          text: '👍',
        },
      },
    });
    const early = reaction('early-receipt').key;
    seedChat()(store);
    // Its body is cleared on arrival, so the stored row looks like a placeholder.
    store.deleteMessages({ keys: [reaction('deleted').key] });
    store.observeMessage(reaction('deleted'), true, 'notify');
    assert.equal(store.chatView(jid)?.unread, false);
    // The same once a deletion follows a receipt that arrived before the reaction.
    store.observeOwnReadReceipt(early, base + 40);
    store.observeMessage(reaction('early-receipt'), true, 'notify');
    store.deleteMessages({ keys: [early] });
    store.updateMessage({ key: early, update: { status: 4 } });
    assert.equal(store.get('own-read', jid), undefined);
  } finally {
    store.close();
  }
});

test('an unavailable placeholder covered by the read time counts as read; a newer one keeps the chat unread', async () => {
  const placeholder = (id: string, timestamp: number): WAMessage => ({
    key: { remoteJid: jid, id, fromMe: false },
    messageTimestamp: timestamp,
    messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    messageStubParameters: ['FICTIONAL_DECRYPTION_ERROR'],
  });
  const f = fixture();
  try {
    const msg = f.incoming(f.message('readable', base + 10));
    await f.notify(placeholder('covered', base + 15));
    f.receipt(msg.key, base + 20);
    assert.equal((await f.chat()).unread, false);
    // Its content arriving later does not reopen the chat.
    await f.notify({ ...f.message('covered', base + 15) });
    assert.equal((await f.chat()).unread, false);
    // An undecryptable message after the read time is new, and uncounted.
    await f.notify(placeholder('newer', base + 30));
    assert.equal((await f.chat()).unread, null);
    f.receipt(msg.key, base + 25);
    assert.equal((await f.chat()).unread, null);
    f.receipt(placeholder('newer', base + 30).key, base + 35);
    assert.equal((await f.chat()).unread, false);
  } finally {
    await f.close();
  }
});

test('an increment whose upsert was never stored still blocks an older receipt', async () => {
  const f = fixture();
  try {
    const first = f.incoming(f.message('stored', base + 10));
    const lost = f.message('lost', base + 20);
    f.ev.emit('chats.update', [
      { id: jid, unreadCount: 1, messages: [{ message: lost }] },
    ]);
    f.receipt(first.key);
    assert.equal((await f.chat()).unread, true);
    f.receipt(lost.key);
    assert.equal((await f.chat()).unread, true);
    f.ev.emit('messages.upsert', { messages: [lost], type: 'notify' });
    assert.equal((await f.chat()).unread, false);
  } finally {
    await f.close();
  }
});

test('a pending archive stays independent of a receipt that reads the chat', async () => {
  const f = fixture();
  try {
    const msg = f.incoming();
    await f.runtime.execute({
      command: 'archive',
      jid,
      value: false,
      key: 'fictional-archive',
    });
    f.receipt(msg.key);
    const chat = await f.chat();
    assert.equal(chat.unread, false);
    assert.equal(chat.archived, false);
    assert.equal(object(chat.archivedBasis).source, 'server-accepted');
  } finally {
    await f.close();
  }
});

test('decision: reading through the CLI never marks read, even after own receipts', async () => {
  const f = fixture();
  try {
    f.receipt({ remoteJid: jid, id: 'previous', fromMe: false }, base + 5);
    f.incoming(f.message('unread', base + 10));
    for (const command of [
      { command: 'chat', jid },
      { command: 'messages', jid, limit: 10, offset: 0 },
      { command: 'incoming', jid, afterId: null, limit: 10 },
      { command: 'search', query: 'Fictional', limit: 10, offset: 0 },
    ] as const)
      await f.runtime.execute(command);
    assert.equal((await f.chat()).unread, true);
    assert.equal((await f.events('chat-read-receipts')).length, 0);
  } finally {
    await f.close();
  }
});

// Deleted content is an unavailable placeholder: reading up to it, or a receipt
// for it, reads the chat (docs/internals/read-unread.md, Settling).
for (const kind of ['1:1', 'group'] as const)
  for (const how of ['revoke', 'delete for me'] as const)
    for (const read of ['deleted', 'earlier'] as const)
      test(`${kind}: after a ${how} of the newest message, a receipt for the ${read} one reads the chat`, async () => {
        const chatJid = kind === 'group' ? group : jid;
        const sender = kind === 'group' ? author : undefined;
        const f = fixture(seedChat(0, chatJid));
        try {
          const earlier = f.incoming(
            f.message('earlier', base + 10, chatJid, sender),
          );
          const deleted = f.incoming(
            f.message('deleted', base + 20, chatJid, sender),
            2,
          );
          assert.equal((await f.chat(chatJid)).unread, true);
          if (how === 'revoke')
            await f.notify({
              key: { ...deleted.key, id: 'revocation' },
              messageTimestamp: base + 30,
              message: {
                protocolMessage: {
                  type: proto.Message.ProtocolMessage.Type.REVOKE,
                  key: { remoteJid: chatJid, id: 'deleted', fromMe: true },
                },
              },
            });
          else f.ev.emit('messages.delete', { keys: [deleted.key] });
          assert.equal((await f.chat(chatJid)).unread, true);
          f.receipt((read === 'deleted' ? deleted : earlier).key, base + 40);
          assert.equal((await f.chat(chatJid)).unread, false);
        } finally {
          await f.close();
        }
      });

// Startup repair of own read receipts that builds before #88 only journaled.

type Live = ReturnType<typeof fixture>;

/** Runs one live session as the builds before #88 did: receipts journaled only. */
async function before88(
  live: (f: Live) => unknown,
  { seed = null as Seed | null, edit = (_: Store): void => undefined } = {},
) {
  const old = Store.prototype as unknown as Record<string, () => void>;
  const { observeOwnReadReceipt } = old;
  old.observeOwnReadReceipt = () => undefined;
  const f = fixture(seed);
  try {
    await live(f);
  } finally {
    await f.close();
    Object.assign(old, { observeOwnReadReceipt });
  }
  stored(f.directory, (store) => {
    // What those builds did not keep.
    store.db.exec(`DELETE FROM values_store WHERE category IN ('unread-marker',
      'counter-frontier','chat-deleted-through','read-reconciliation','store-repair')`);
    edit(store);
  });
  return f.directory;
}

function stored<T>(directory: string, use: (store: Store) => T): T {
  const store = new Store(directory);
  try {
    return use(store);
  } finally {
    store.close();
  }
}

/** One offline start of the upgraded build, then what it left stored. */
async function upgrade(directory: string, chatJid = jid) {
  const runtime = createRuntime({ dataDir: directory, connect: false });
  try {
    const events = (
      (await runtime.execute({ command: 'events', after: 0 })) as unknown[]
    ).map(object);
    const kind = (name: string) =>
      events.filter((event) => event.kind === name).map((event) => event.data);
    return {
      chat: object(await runtime.execute({ command: 'chat', jid: chatJid })),
      reads: kind('chat-read-receipts'),
      repaired: kind('own-read-receipts-repaired'),
      failed: kind('own-read-receipts-repair-failed'),
    };
  } finally {
    await runtime.close();
  }
}

for (const [name, chatJid, participant, reader] of [
  ['a LID chat', peerLid, undefined, lid],
  ['a PN chat', jid, undefined, me],
  ['a group', group, author, lid],
] as const)
  test(`an own receipt journaled before #88 reads ${name} once, on the next start`, async () => {
    const directory = await before88(async (f) => {
      const msg = f.incoming(
        f.message('stuck', base + 10, chatJid, participant),
      );
      f.receipt(
        participant ? { ...msg.key, participant: `${lid}` } : msg.key,
        base + 250,
        reader,
      );
      f.ev.emit('chats.update', [{ id: chatJid, archived: true }]);
      f.incoming(f.message('control', base + 10, control));
      assert.equal((await f.chat(chatJid)).unread, true);
    });
    const first = await upgrade(directory, chatJid);
    assert.equal(first.chat.unread, false);
    assert.equal(first.chat.unreadCount, 0);
    assert.equal(first.chat.archived, true);
    assert.deepEqual(observation(first.chat), {
      source: 'own-device-receipts',
      scope: 'newest-incoming',
      messages: [{ id: 'stuck', timestamp: base + 10 }],
      readAt: base + 250,
    });
    assert.deepEqual(first.repaired, [{ read: 1, skipped: 0 }]);
    // A chat without a receipt is not touched, and the next start does nothing.
    const second = await upgrade(directory, chatJid);
    assert.deepEqual(second, first);
    assert.equal((await upgrade(directory, control)).chat.unread, true);
  });

test('a message newer than a marker or a deletion is read by its journaled receipt', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const reset of [
    (f: Live) => f.manual(false, (now - 50) * 1000),
    (f: Live) => f.ev.emit('chats.delete', [jid]),
  ]) {
    const directory = await before88((f) => {
      f.incoming(f.message('before', now - 100));
      reset(f);
      const msg = f.incoming(f.message('after', now + 100));
      f.receipt(msg.key, now + 200);
    });
    assert.equal((await upgrade(directory)).chat.unread, false);
  }
});

test('a redelivery of the read message after its journaled receipt does not keep the chat unread', async () => {
  const directory = await before88((f) => {
    const msg = stuck(f);
    f.receipt(msg.key);
    f.incoming(msg);
  });
  assert.equal((await upgrade(directory)).chat.unread, false);
});

const count = (store: Store, unreadCount: number) =>
  store.db.exec(
    `UPDATE chats SET json=json_set(json,'$.unreadCount',${unreadCount},'$.markedAsUnread',json('false'))`,
  );
const stuck = (f: Live) => f.incoming(f.message('stuck', base + 10));
const staysUnread: [string, (f: Live) => unknown, ((store: Store) => void)?][] =
  [
    [
      'a newer message',
      (f) => {
        f.receipt(stuck(f).key, base + 100);
        f.incoming(f.message('newer', base + 20));
      },
    ],
    [
      'a newer message stored before the receipt',
      (f) => {
        const msg = stuck(f);
        f.incoming(f.message('newer', base + 20));
        f.receipt(msg.key, base + 100);
      },
    ],
    [
      'an unavailable placeholder after the read time',
      (f) => {
        const msg = stuck(f);
        f.ev.emit('messages.upsert', {
          messages: [
            {
              key: { ...msg.key, id: 'placeholder' },
              messageTimestamp: base + 200,
              messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
            },
          ],
          type: 'notify',
        });
        f.receipt(msg.key, base + 100);
      },
    ],
    [
      'an equal-second message without its own receipt',
      (f) => {
        const msg = stuck(f);
        f.incoming(f.message('same-second', base + 10));
        f.receipt(msg.key);
      },
    ],
    [
      'a counted message that was never stored',
      (f) => {
        const msg = stuck(f);
        f.ev.emit('chats.update', [
          {
            id: jid,
            unreadCount: 1,
            messages: [{ message: f.message('lost', base + 20) }],
          },
        ]);
        f.receipt(msg.key);
      },
    ],
    [
      'a newer message captured just before a stop',
      (f) => {
        f.receipt(stuck(f).key);
        f.ev.buffer();
        f.incoming(f.message('lost', base + 20));
      },
      // Only the message in the chat row tells.
      (store) => store.db.exec('UPDATE chats SET observed_at=0'),
    ],
    [
      'a snapshot captured just before a stop',
      async (f) => {
        f.receipt(stuck(f).key);
        await new Promise((resolve) => setTimeout(resolve, 5));
        f.ev.buffer();
        f.ev.emit('chats.upsert', [{ id: jid, unreadCount: 3 }]);
      },
    ],
    [
      'a marker still in the stored counters',
      (f) => f.receipt(stuck(f).key),
      (store) => count(store, -1),
    ],
    [
      'a journaled marker whose counter was replaced',
      (f) => {
        const msg = stuck(f);
        f.ev.emit('chats.update', [{ id: jid, unreadCount: -1 }]);
        f.receipt(msg.key);
      },
      (store) => count(store, 1),
    ],
    [
      'a synced mark-read read:false',
      (f) => f.receipt(stuck(f).key),
      (store) => {
        const sequence = Number(
          store.db
            .prepare(
              "SELECT sequence FROM events WHERE kind='participant-receipts'",
            )
            .get()!.sequence,
        );
        // Before the receipt: only the time of the marker keeps the chat unread.
        store.db
          .exec(`UPDATE events SET sequence=-sequence WHERE sequence<${sequence};
          UPDATE events SET sequence=sequence-1 WHERE sequence<0`);
        store.db.prepare('INSERT INTO events VALUES (-1,?,?,?)').run(
          base,
          'app-state.chat-action',
          JSON.stringify({
            kind: 'chat-action',
            source: 'sync',
            jid,
            timestamp: (base + 10) * 1000,
            action: { kind: 'mark-read', read: false },
          }),
        );
      },
    ],
    [
      'a receipt already refused for a marker',
      (f) => f.receipt(stuck(f).key),
      (store) => store.event('chat-read-insufficient', { jid }),
    ],
    [
      'an accepted CLI unread that a late counter resolved',
      async (f) => {
        const msg = stuck(f);
        f.receipt(msg.key);
        await f.runtime.execute({
          command: 'mark-read',
          jid,
          value: false,
          key: 'fictional-unread',
        });
        f.incoming(f.message('late', base + 5));
        f.receipt(msg.key);
      },
    ],
    [
      'a CLI unread on the linked PN',
      (f) => {
        f.receipt(stuck(f).key);
      },
      (store) => {
        store.observeMapping(jid, peerLid, 'lid-mapping.update');
        store.db.prepare('INSERT INTO requests VALUES (?,?)').run(
          'fictional-linked',
          JSON.stringify({
            key: 'fictional-linked',
            operation: { kind: 'mark-read', jid: peerLid, value: false },
          }),
        );
      },
    ],
    [
      'an unread count after the receipt',
      (f) => {
        f.receipt(stuck(f).key);
        f.ev.emit('chats.update', [{ id: jid, unreadCount: 2 }]);
      },
    ],
    [
      'a merged count that names only the read message',
      (f) => {
        const msg = stuck(f);
        f.receipt(msg.key);
        f.incoming(msg, 2);
      },
    ],
    [
      'a count for another message after the receipt',
      (f) => {
        const older = f.incoming(f.message('older', base + 5));
        f.receipt(stuck(f).key);
        f.incoming(older);
      },
    ],
    [
      'a chat snapshot after the receipt',
      (f) => {
        f.receipt(stuck(f).key);
        f.ev.emit('chats.upsert', [{ id: jid, unreadCount: 2 }]);
      },
    ],
    [
      'a history chunk after the receipt',
      (f) => {
        f.receipt(stuck(f).key);
        f.ev.emit('messaging-history.set', {
          chats: [{ id: jid, unreadCount: 2 }],
          contacts: [],
          messages: [],
        });
      },
    ],
    [
      'a deletion',
      (f) => {
        const msg = stuck(f);
        f.ev.emit('chats.delete', [jid]);
        f.ev.emit('chats.update', [{ id: jid, unreadCount: 1 }]);
        f.receipt(msg.key);
      },
    ],
    [
      "another person's receipt",
      (f) => f.receipt(stuck(f).key, base + 100, jid),
    ],
    [
      'a receipt without a read time',
      (f) =>
        f.ev.emit('message-receipt.update', [
          {
            key: stuck(f).key,
            receipt: { userJid: me, receiptTimestamp: base + 100 },
          },
        ]),
    ],
    [
      'a READ status without a receipt',
      (f) =>
        f.ev.emit('messages.update', [
          {
            key: stuck(f).key,
            update: { status: proto.WebMessageInfo.Status.READ },
          },
        ]),
    ],
  ];
for (const [name, live, edit] of staysUnread)
  test(`a chat with a receipt from before #88 stays unread after ${name}`, async () => {
    const directory = await before88(live, { edit });
    const before = stored(directory, (store) => store.chatView(jid));
    assert.equal(before?.unread, true);
    const { chat, reads, failed } = await upgrade(directory);
    // The start also gives the chat a number of unread messages.
    const { unreadMessages: _, ...state } = chat;
    const { unreadMessages: __, ...stateBefore } = before!;
    assert.deepEqual(state, JSON.parse(JSON.stringify(stateBefore)));
    assert.deepEqual([reads, failed], [[], []]);
  });

test("another member's receipt never reads a group on the next start", async () => {
  const directory = await before88((f) => {
    const msg = f.incoming(f.message('stuck', base + 10, group, author));
    f.receipt({ ...msg.key, participant: otherMember }, base + 20, otherMember);
  });
  assert.equal((await upgrade(directory, group)).chat.unread, true);
});

test('the repair leaves a pending CLI read alone', async () => {
  const directory = await before88(
    async (f) => {
      const msg = stuck(f);
      await f.runtime.execute({
        command: 'mark-read',
        jid,
        value: true,
        key: 'fictional-read',
      });
      f.receipt(msg.key);
    },
    {
      // Those builds kept an accepted read pending.
      edit: (store) => {
        store.set('cli-read', jid, null);
        store.set('pending-chat', jid, {
          unread: { key: 'fictional-read', value: false },
        });
      },
    },
  );
  const { chat, repaired } = await upgrade(directory);
  // The read repair settles it, by the server's acceptance.
  assert.equal(object(chat.unreadBasis).key, 'fictional-read');
  assert.equal(chat.readObservation, undefined);
  assert.deepEqual(repaired, []);
});

test('the receipt repair waits for credentials that name the account', async () => {
  const directory = await before88((f) => f.receipt(stuck(f).key));
  const creds = stored(directory, (store) => {
    const creds = store.get<object>('auth', 'creds')!;
    store.set('auth', 'creds', { ...creds, me: { id: meDevice } });
    return creds;
  });
  assert.equal((await upgrade(directory)).chat.unread, true);
  stored(directory, (store) => store.set('auth', 'creds', creds));
  assert.equal((await upgrade(directory)).chat.unread, false);
});

test('a failed receipt repair applies nothing, does not block the start, and runs whole on the next one', async () => {
  const directory = await before88((f) => f.receipt(stuck(f).key), {
    edit: (store) =>
      store.db
        .exec(`CREATE TRIGGER fictional_failure BEFORE INSERT ON values_store
        WHEN NEW.id='own-read-receipts' BEGIN SELECT RAISE(ABORT,'fictional'); END`),
  });
  const interrupted = await upgrade(directory);
  assert.equal(interrupted.chat.unread, true);
  assert.deepEqual(interrupted.failed, [{}]);
  assert.deepEqual(interrupted.reads, []);
  stored(directory, (store) => store.db.exec('DROP TRIGGER fictional_failure'));
  assert.equal((await upgrade(directory)).chat.unread, false);
});
