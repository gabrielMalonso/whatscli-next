import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeEventBuffer, proto } from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import { pino } from 'pino';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import type { UnreadBase } from '../src/store-types.js';

// How many unread messages a chat has: docs/internals/read-unread.md.

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'unread-messages-'));

// Fictional identities only.
const pn = '12025550101@s.whatsapp.net';
const lid = '123450001@lid';
const otherPn = '12025550102@s.whatsapp.net';
const me = '12025550199@s.whatsapp.net';
const base = 1700000000;

const message = (
  jid: string,
  id: string,
  timestamp: number,
  extra: Partial<WAMessage> = {},
): WAMessage => ({
  key: { remoteJid: jid, id, fromMe: false },
  messageTimestamp: timestamp,
  message: { conversation: `Fictional ${id}` },
  ...extra,
});

/** A live message: announced, stored, and counted as an SDK `+1`. */
const arrive = (store: Store, msg: WAMessage, counted = true) => {
  store.announceMessages([msg], true);
  store.observeMessage(msg, true, 'notify');
  store.event('messages.upsert', { type: 'notify', keys: [msg.key] });
  if (counted)
    store.observeChat(
      { id: msg.key.remoteJid!, unreadCount: 1, messages: [{ message: msg }] },
      'update',
    );
};
const zero = (store: Store, jid = pn) =>
  store.observeChat({ id: jid, unreadCount: 0 }, 'update');
/** A history snapshot: the phone's own total, up to `timestamp`. */
const snapshot = (store: Store, unreadCount: number, timestamp: number) =>
  total(store, pn, unreadCount, timestamp);
/** A read synced from another device, at its own time. */
const synced = (store: Store, timestamp: number) => {
  store.set('chat-read-action', pn, { version: 1, read: true, timestamp });
  zero(store);
};
const receipt = (store: Store, id: string, readAt = base + 500, jid = pn) =>
  store.observeOwnReadReceipt({ remoteJid: jid, id, fromMe: false }, readAt);
const count = (store: Store, jid = pn) => store.chatView(jid)?.unreadMessages;
const exactly = (n: number) => ({ count: n });
const atLeast = (n: number) => ({ count: n, atLeast: true });

const total = (store: Store, id: string, unreadCount: number, at: number) =>
  store.observeChat({ id, unreadCount, conversationTimestamp: at }, 'history');
const known = (store: Store) =>
  store.observeMapping(pn, lid, 'lid-mapping.update', 1);
const conflict = (store: Store) =>
  store.observeMapping(otherPn, lid, 'message-key', 2);
/** The author's "delete for everyone". */
const revoke = (id: string) =>
  message(pn, `revoke-${id}`, base + 200, {
    message: proto.Message.fromObject({
      protocolMessage: {
        type: proto.Message.ProtocolMessage.Type.REVOKE,
        key: { id, fromMe: true },
      },
    }),
  });

function withStore(use: (store: Store) => void): void {
  const store = new Store(temporary());
  try {
    use(store);
  } finally {
    store.close();
  }
}

/** Read up to m0, then m1..mN unread. */
function unread(store: Store, n: number, jid = pn): void {
  arrive(store, message(jid, 'm0', base));
  zero(store, jid);
  for (let i = 1; i <= n; i++) arrive(store, message(jid, `m${i}`, base + i));
}

test('counts what arrived after an observed zero, until the newest is read', () =>
  withStore((store) => {
    unread(store, 0);
    assert.equal(count(store), undefined);
    for (const n of [1, 2, 3]) {
      arrive(store, message(pn, `m${n}`, base + n));
      assert.deepEqual(count(store), exactly(n));
    }
    assert.equal(store.chatView(pn)?.unreadCount, null);
    assert.deepEqual(
      store.chats(100, 0, { unread: true }).map((row) => row.unreadMessages),
      [exactly(3)],
    );
    receipt(store, 'm1');
    assert.deepEqual(count(store), exactly(2));
    // An older receipt takes nothing back.
    receipt(store, 'm0', base + 600);
    assert.deepEqual(count(store), exactly(2));
    receipt(store, 'm3', base + 700);
    assert.equal(store.chatView(pn)?.unread, false);
    assert.equal(count(store), undefined);
    arrive(store, message(pn, 'm4', base + 1000));
    assert.deepEqual(count(store), exactly(1));
  }));

test('a message of the read second, or late, is a doubt until a later read', () =>
  withStore((store) => {
    unread(store, 0);
    arrive(store, message(pn, 'same-second', base));
    assert.equal(count(store), undefined);
    arrive(store, message(pn, 'm1', base + 1));
    assert.deepEqual(count(store), atLeast(1));
    receipt(store, 'm1', base + 4);
    // Older than the message just read, and arrived after the receipt.
    arrive(store, message(pn, 'late', base - 5));
    arrive(store, message(pn, 'm2', base + 9));
    assert.deepEqual(count(store), atLeast(1));
    receipt(store, 'm2', base + 10);
    arrive(store, message(pn, 'm3', base + 11));
    assert.deepEqual(count(store), exactly(1));
  }));

test('a history total is exact, and only later messages add to it', () =>
  withStore((store) => {
    snapshot(store, 4, base + 50);
    assert.deepEqual(count(store), exactly(4));
    // The chunk's messages are inside the total, however few are stored.
    store.observeMessage(message(pn, 'h1', base + 49));
    store.observeMessage(message(pn, 'h2', base + 50));
    assert.deepEqual(count(store), exactly(4));
    arrive(store, message(pn, 'm1', base + 60));
    arrive(store, message(pn, 'm2', base + 61));
    assert.deepEqual(count(store), exactly(6));
    // Read before the total's newest message: already out of the total.
    receipt(store, 'h1', base + 49);
    assert.deepEqual(count(store), exactly(6));
    // A receipt inside the total leaves an unknown part of it.
    receipt(store, 'h1', base + 55);
    assert.deepEqual(count(store), atLeast(3));
    receipt(store, 'm1', base + 62);
    assert.deepEqual(count(store), exactly(1));
    // Only a snapshot provably later than the read replaces it.
    snapshot(store, 9, base + 60);
    assert.deepEqual(count(store), exactly(1));
    const later = Math.ceil(Date.now() / 1000) + 60;
    snapshot(store, 9, later);
    // It may have been made without the message that arrived before it.
    assert.deepEqual(count(store), atLeast(9));
  }));

test('an SDK increment is never a total', () => {
  withStore((store) => {
    arrive(store, message(pn, 'm1', base));
    assert.equal(store.chatView(pn)?.unread, true);
    assert.equal(count(store), undefined);
  });
  // Nor is the count of a chat upsert.
  withStore((store) => {
    store.observeChat({ id: pn, unreadCount: 3 }, 'snapshot');
    assert.equal(count(store), undefined);
  });
});

const pinOf = (id: string, timestamp: number) =>
  message(pn, id, timestamp, {
    message: { pinInChatMessage: { key: { id: 'm1' }, type: 1 } },
  });

test('a pin that an older build counted does not keep a read chat unread', () =>
  withStore((store) => {
    arrive(store, message(pn, 'm1', base + 1));
    arrive(store, pinOf('pin', base + 2), false);
    store.set('counter-frontier', pn, { timestamp: base + 2, ids: ['pin'] });
    assert.equal(store.chatView(pn)?.unread, true);
    receipt(store, 'm1');
    assert.equal(store.chatView(pn)?.unread, false);
  }));

test('a pin not stored yet is no message that a read could miss', () =>
  withStore((store) => {
    arrive(store, message(pn, 'm1', base + 1));
    const chat = { id: pn, messages: [{ message: pinOf('pin', base + 2) }] };
    store.observeChat(chat, 'update');
    assert.deepEqual(store['evidence'].unstoredInState(pn), []);
  }));

test('only messages with their own bubble count', () =>
  withStore((store) => {
    unread(store, 2);
    const key = { remoteJid: pn, id: 'm1', fromMe: false };
    const type = proto.Message.ProtocolMessage.Type;
    const extras: proto.IMessage[] = [
      { reactionMessage: { key, text: '👍' } },
      { pinInChatMessage: { key, type: 1 } },
      { pollUpdateMessage: { pollCreationMessageKey: key } },
      { protocolMessage: { type: type.EPHEMERAL_SETTING } },
      {
        protocolMessage: {
          type: type.MESSAGE_EDIT,
          key,
          editedMessage: { conversation: 'Fictional edit' },
        },
      },
    ];
    for (const [i, content] of extras.entries())
      arrive(
        store,
        message(pn, `extra${i}`, base + 10 + i, {
          message: proto.Message.fromObject(content),
        }),
        false,
      );
    arrive(
      store,
      message(pn, 'own', base + 20, {
        key: { remoteJid: pn, id: 'own', fromMe: true },
      }),
      false,
    );
    store.observeChat({ id: pn, archived: true }, 'update');
    assert.deepEqual(count(store), exactly(2));
    // Older builds kept a pin as a message that arrived.
    store.db.exec("UPDATE message_arrivals SET excluded=0 WHERE id='extra1'");
    assert.deepEqual(count(store), exactly(2));
    assert.equal(store.latestIncoming(pn)?.id, 'extra2');
    // A mark does not name it either: WhatsApp Web has it as a system notice.
    arrive(
      store,
      message(pn, 'pin', base + 30, { message: { pinInChatMessage: { key } } }),
      false,
    );
    assert.deepEqual(
      store.ranges
        .chatReadRange(pn)
        ?.messages?.some((one) => one.key?.id === 'pin'),
      false,
    );
  }));

test('what may be missing makes the number a lower bound', () => {
  const stub = proto.WebMessageInfo.StubType;
  for (const [name, change, expected] of [
    [
      'undecryptable',
      (store: Store) =>
        arrive(
          store,
          message(pn, 'x', base + 10, {
            message: null,
            messageStubType: stub.CIPHERTEXT,
          }),
          false,
        ),
      atLeast(2),
    ],
    [
      'missed call',
      (store: Store) =>
        arrive(
          store,
          message(pn, 'x', base + 10, {
            message: null,
            messageStubType: stub.CALL_MISSED_VOICE,
          }),
          false,
        ),
      atLeast(2),
    ],
    [
      'announced and never stored',
      (store: Store) =>
        store.announceMessages([message(pn, 'x', base + 10)], true),
      atLeast(2),
    ],
    [
      'counted and never stored',
      (store: Store) =>
        store.observeChat(
          {
            id: pn,
            unreadCount: 1,
            messages: [{ message: message(pn, 'x', base + 10) }],
          },
          'update',
        ),
      atLeast(2),
    ],
    [
      'late, older than the read point',
      (store: Store) => arrive(store, message(pn, 'x', base - 10)),
      atLeast(2),
    ],
    [
      'history newer than the read point, which may be read',
      (store: Store) => store.observeMessage(message(pn, 'x', base + 10)),
      undefined,
    ],
    [
      'history older than the read point',
      (store: Store) => store.observeMessage(message(pn, 'x', base - 10)),
      exactly(2),
    ],
  ] as const)
    withStore((store) => {
      unread(store, 2);
      change(store);
      assert.deepEqual(count(store), expected, name);
    });
});

test('a deleted message stops counting', () => {
  withStore((store) => {
    unread(store, 3);
    arrive(store, revoke('m2'), false);
    assert.deepEqual(count(store), exactly(2));
  });
  // Nothing is left to count, and the chat is still unread: unknown.
  withStore((store) => {
    unread(store, 1);
    arrive(store, revoke('m1'), false);
    assert.equal(store.chatView(pn)?.unread, true);
    assert.equal(count(store), undefined);
  });
  // Inside a total, whether it was one of the unread is not known.
  withStore((store) => {
    store.observeMessage(message(pn, 'h1', base));
    snapshot(store, 3, base + 1);
    arrive(store, revoke('h1'), false);
    assert.deepEqual(count(store), atLeast(2));
  });
});

/** Total 4 up to base + 4, with messages h1..hN of it stored. */
function totalOfFour(store: Store, stored: readonly number[]): void {
  snapshot(store, 4, base + 4);
  for (const n of stored) store.observeMessage(message(pn, `h${n}`, base + n));
  assert.deepEqual(count(store), exactly(4));
}

test('a repeated or unordered history chunk never undoes a read or a deletion', () => {
  const again = (store: Store) => snapshot(store, 4, base + 4);
  withStore((store) => {
    totalOfFour(store, [1, 2, 3, 4]);
    zero(store);
    arrive(store, message(pn, 'm1', base + 10));
    again(store);
    assert.deepEqual(count(store), exactly(1));
  });
  withStore((store) => {
    totalOfFour(store, [1, 2, 3, 4]);
    receipt(store, 'h3', base + 20);
    again(store);
    assert.deepEqual(count(store), atLeast(1));
    // Newer than the message read, but not than the read itself.
    snapshot(store, 4, base + 19);
    assert.deepEqual(count(store), atLeast(1));
  });
  // A zero made before a late message arrived.
  withStore((store) => {
    unread(store, 0);
    arrive(store, message(pn, 'late', base - 10));
    snapshot(store, 0, base + 5);
    arrive(store, message(pn, 'm1', base + 30));
    assert.deepEqual(count(store), atLeast(1));
  });
  // A total made before the chat was deleted.
  withStore((store) => {
    store.observeMessage(message(pn, 'h1', base));
    store.observeChatDeletion(pn);
    snapshot(store, 3, base + 5);
    arrive(store, message(pn, 'm1', base + 30));
    assert.deepEqual(count(store), atLeast(1));
  });
  withStore((store) => {
    totalOfFour(store, [1, 2, 3, 4]);
    arrive(store, revoke('h2'), false);
    again(store);
    assert.deepEqual(count(store), atLeast(3));
  });
  // Two totals for one moment: the lower one.
  for (const [first, second] of [
    [4, 2],
    [2, 4],
  ] as const)
    withStore((store) => {
      snapshot(store, first, base + 4);
      snapshot(store, second, base + 4);
      assert.deepEqual(count(store), atLeast(2));
    });
  // A read known before the chunk, of a message not stored.
  withStore((store) => {
    receipt(store, 'never-stored', base + 5);
    snapshot(store, 4, base + 4);
    assert.equal(count(store), undefined);
    arrive(store, message(pn, 'm1', base + 10));
    assert.deepEqual(count(store), atLeast(1));
  });
});

test('a change to a message of the total that is not stored makes it a lower bound', () => {
  withStore((store) => {
    totalOfFour(store, [4]);
    arrive(store, revoke('never-stored'), false);
    assert.deepEqual(count(store), atLeast(3));
  });
  withStore((store) => {
    totalOfFour(store, [4]);
    receipt(store, 'never-stored', base + 5);
    assert.equal(count(store), undefined);
    arrive(store, message(pn, 'm1', base + 10));
    assert.deepEqual(count(store), atLeast(1));
  });
});

test('a partly read total stays a lower bound until a read goes past its end', () =>
  withStore((store) => {
    // h3 is unread and was never stored.
    totalOfFour(store, [1, 2, 4]);
    receipt(store, 'h1', base + 20);
    assert.deepEqual(count(store), atLeast(2));
    receipt(store, 'h2', base + 21);
    assert.deepEqual(count(store), atLeast(1));
    arrive(store, message(pn, 'm1', base + 30));
    // Another message of that last second may still be unread.
    receipt(store, 'h4', base + 31);
    assert.deepEqual(count(store), atLeast(1));
    receipt(store, 'm1', base + 32);
    arrive(store, message(pn, 'm2', base + 40));
    assert.deepEqual(count(store), exactly(1));
  }));

test('a message that arrived before a total may be missing from it', () =>
  withStore((store) => {
    arrive(store, message(pn, 'live', base + 3));
    snapshot(store, 1, base + 4);
    assert.deepEqual(count(store), atLeast(1));
  }));

test('a joined total does not hide what the other half had unread', () => {
  withStore((store) => {
    snapshot(store, 3, base);
    known(store);
    total(store, lid, 2, base + 50);
    assert.deepEqual(count(store), atLeast(2));
  });
  withStore((store) => {
    arrive(store, message(pn, 'm0', base));
    synced(store, base * 1000 + 500);
    for (const n of [1, 2]) arrive(store, message(pn, `m${n}`, base + n));
    known(store);
    total(store, lid, 1, base + 50);
    assert.deepEqual(count(store), atLeast(2));
  });
  // Read in the same second under each JID.
  withStore((store) => {
    known(store);
    arrive(store, message(lid, 'l1', base));
    arrive(store, message(pn, 'p1', base));
    receipt(store, 'l1', base + 2, lid);
    receipt(store, 'p1', base + 2);
    arrive(store, message(pn, 'p2', base));
    assert.equal(count(store), undefined);
    arrive(store, message(pn, 'p3', base + 5));
    assert.deepEqual(count(store), atLeast(1));
  });
  // A deletion under the other JID.
  withStore((store) => {
    known(store);
    store.observeMessage(message(pn, 'p1', base));
    total(store, lid, 3, base + 50);
    arrive(store, revoke('p1'), false);
    assert.deepEqual(count(store), atLeast(2));
  });
  // A late message stays a doubt for either half after a conflict.
  withStore((store) => {
    unread(store, 0);
    known(store);
    arrive(store, message(lid, 'l1', base + 10));
    zero(store, lid);
    arrive(store, message(pn, 'late', base - 5));
    arrive(store, message(pn, 'p2', base + 20));
    conflict(store);
    assert.deepEqual(count(store), atLeast(1));
  });
});

test('group messages of one second count, until one of them is read', () => {
  const group = '120363000000000001@g.us';
  const from = (id: string, participant: string, at: number) =>
    message(group, id, at, {
      key: { remoteJid: group, id, fromMe: false, participant },
    });
  withStore((store) => {
    arrive(store, from('g0', lid, base));
    zero(store, group);
    arrive(store, from('g1', lid, base + 1));
    arrive(store, from('g2', '123450002@lid', base + 1));
    assert.deepEqual(count(store, group), exactly(2));
    store.observeOwnReadReceipt(
      { remoteJid: group, id: 'g1', fromMe: false, participant: lid },
      base + 5,
    );
    assert.equal(count(store, group), undefined);
    arrive(store, from('g3', lid, base + 9));
    assert.deepEqual(count(store, group), atLeast(1));
  });
});

test('a manual mark has no number; a newer message counts from the last read point', () =>
  withStore((store) => {
    unread(store, 2);
    store.observeChat({ id: pn, unreadCount: -1 }, 'update');
    assert.equal(store.chatView(pn)?.unread, true);
    assert.equal(count(store), undefined);
    store.observeChat({ id: pn, markedAsUnread: false }, 'update');
    arrive(store, message(pn, 'm3', base + 3));
    const { unread: state } = store.chatView(pn)!;
    assert.equal(state, true);
    assert.deepEqual(count(store), exactly(3));
  }));

test('a pending mark has no number', () =>
  withStore((store) => {
    unread(store, 2);
    store.set('pending-chat', pn, { unread: { key: 'k', value: false } });
    assert.equal(count(store), undefined);
  }));

test('a joined person has one number over both halves', () =>
  withStore((store) => {
    unread(store, 2);
    store.observeMapping(pn, lid, 'lid-mapping.update', 1);
    arrive(store, message(lid, 'l1', base + 10));
    // The same message under both halves counts once.
    store.observeMessage(message(lid, 'm2', base + 2), true);
    for (const jid of [pn, lid])
      assert.deepEqual(count(store, jid), exactly(3));
    assert.deepEqual(
      store.chats(100).map((row) => row.unreadMessages),
      [exactly(3)],
    );
    receipt(store, 'l1', base + 500, lid);
    for (const jid of [pn, lid]) assert.equal(count(store, jid), undefined);
    arrive(store, message(lid, 'l2', base + 20));
    // No receipt named the messages of the PN half.
    for (const jid of [pn, lid])
      assert.deepEqual(count(store, jid), atLeast(1));
    receipt(store, 'l2', base + 600, lid);
    arrive(store, message(lid, 'l3', base + 30));
    for (const jid of [pn, lid])
      assert.deepEqual(count(store, jid), exactly(1));
    // After a conflict each chat answers with what it knows alone.
    store.observeMapping(otherPn, lid, 'message-key', 2);
    assert.deepEqual(count(store, lid), exactly(1));
  }));

test('an older synced read takes nothing newer, and a buffered message is not counted after a chat deletion', () => {
  withStore((store) => {
    arrive(store, message(pn, 'm0', base));
    synced(store, base * 1000 + 500);
    arrive(store, message(pn, 'm1', base + 1));
    receipt(store, 'm1', base + 5);
    arrive(store, message(pn, 'm2', base + 6));
    synced(store, (base + 5) * 1000 + 500);
    arrive(store, message(pn, 'm3', base + 8));
    assert.deepEqual(count(store), exactly(2));
    // A newer one reads up to its own time.
    synced(store, (base + 7) * 1000);
    arrive(store, message(pn, 'm4', base + 9));
    assert.deepEqual(count(store), exactly(2));
  });
  // Late, from before the synced read: read there too.
  withStore((store) => {
    arrive(store, message(pn, 'm0', base));
    synced(store, (base + 60) * 1000);
    arrive(store, message(pn, 'm1', base + 10));
    arrive(store, message(pn, 'm2', base + 100));
    assert.deepEqual(count(store), atLeast(1));
  });
  withStore((store) => {
    const m1 = message(pn, 'm1', base + 1);
    arrive(store, message(pn, 'm0', base));
    store.announceMessages([m1], true);
    store.observeChatDeletion(pn);
    store.observeMessage(m1, true, 'notify');
    arrive(store, message(pn, 'm2', base + 2));
    assert.deepEqual(count(store), atLeast(1));
  });
});

test('deleting the LID chat covers a message of the PN half still in the buffer', () =>
  withStore((store) => {
    known(store);
    const p1 = message(pn, 'p1', base + 1);
    store.announceMessages([p1], true);
    store.observeChatDeletion(lid);
    arrive(store, p1);
    assert.equal(count(store), undefined);
    arrive(store, message(pn, 'p2', base + 5));
    assert.deepEqual(count(store), atLeast(1));
  }));

test('a receipt under one JID leaves a doubt about older messages under the other', () =>
  withStore((store) => {
    arrive(store, message(lid, 'l1', base));
    arrive(store, message(pn, 'p1', base + 2));
    known(store);
    receipt(store, 'p1', base + 3);
    arrive(store, message(pn, 'p2', base + 5));
    assert.deepEqual(count(store), atLeast(1));
  }));

test('a receipt inside a total never goes back past an earlier read or deletion', () =>
  withStore((store) => {
    arrive(store, message(pn, 'm0', base + 5));
    zero(store);
    arrive(store, message(pn, 'late', base + 1));
    arrive(store, message(pn, 'm1', base + 7));
    snapshot(store, 2, base + 8);
    receipt(store, 'late', base + 20);
    // Only m1 is left: m0 was read before the total.
    assert.deepEqual(count(store), atLeast(1));
    store.observeMessage(revoke('m1'), true, 'notify');
    assert.equal(count(store), undefined);
  }));

test('a late message from before a chat deletion can be read out of a total', () =>
  withStore((store) => {
    arrive(store, message(pn, 'm0', base + 3));
    store.observeChatDeletion(pn);
    arrive(store, message(pn, 'late', base + 1));
    arrive(store, message(pn, 'm1', base + 7));
    snapshot(store, 2, base + 7);
    receipt(store, 'late', base + 20);
    assert.deepEqual(count(store), atLeast(1));
    store.observeMessage(revoke('m1'), true, 'notify');
    assert.equal(count(store), undefined);
  }));

test('a total of a joined person says nothing once the two JIDs separate', () =>
  withStore((store) => {
    known(store);
    arrive(store, message(pn, 'm1', base));
    total(store, lid, 1, base);
    assert.equal(count(store, lid)?.count, 1);
    conflict(store);
    assert.equal(count(store, lid), undefined);
  }));

test('counting stops at 1,000', () =>
  withStore((store) => {
    unread(store, 1);
    store.transaction(() => {
      for (let i = 0; i < 1005; i++)
        arrive(store, message(pn, `n${i}`, base + 5 + i), false);
    });
    assert.deepEqual(count(store), atLeast(1000));
  }));

/** A runtime on a data directory, through the SDK's own event names. */
function connect(directory: string) {
  const ev = makeEventBuffer(pino({ level: 'silent' }));
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    () =>
      ({
        ev,
        ws: { isClosed: true },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      }) as unknown as WASocket,
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  // Own receipts need to know the account.
  ev.emit('creds.update', { me: { id: me } });
  return {
    ev,
    chat: async () =>
      (await runtime.execute({ command: 'chat', jid: pn })) as Record<
        string,
        unknown
      >,
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
}

test('the runtime tells a history total from live increments, across restart', async () => {
  const directory = temporary();
  let f = connect(directory);
  const live = (id: string, at: number) => {
    const msg = message(pn, id, at);
    f.ev.buffer();
    f.ev.emit('messages.upsert', { messages: [msg], type: 'notify' });
    f.ev.emit('chats.update', [
      { id: pn, unreadCount: 1, messages: [{ message: msg }] },
    ]);
    f.ev.flush();
  };
  try {
    f.ev.emit('messaging-history.set', {
      chats: [{ id: pn, unreadCount: 5, conversationTimestamp: base + 10 }],
      contacts: [],
      messages: [message(pn, 'h', base + 10)],
    });
    assert.deepEqual((await f.chat()).unreadMessages, exactly(5));
    live('m1', base + 20);
    live('m2', base + 21);
    assert.deepEqual((await f.chat()).unreadMessages, exactly(7));
    // This build's own deletions are no trace of an older build.
    f.ev.emit('chats.delete', [otherPn]);
  } finally {
    await f.close();
  }
  f = connect(directory);
  try {
    assert.deepEqual((await f.chat()).unreadMessages, exactly(7));
    f.ev.emit('message-receipt.update', [
      {
        key: { remoteJid: pn, id: 'm1', fromMe: false },
        receipt: { userJid: me, readTimestamp: Math.ceil(Date.now() / 1000) },
      },
    ]);
  } finally {
    await f.close();
  }
});

test("a late message is a doubt even while the read is in the SDK's buffer", async () => {
  const f = connect(temporary());
  const live = (id: string, at: number) => {
    const msg = message(pn, id, at);
    f.ev.emit('messages.upsert', { messages: [msg], type: 'notify' });
    f.ev.emit('chats.update', [
      { id: pn, unreadCount: 1, messages: [{ message: msg }] },
    ]);
  };
  try {
    live('m0', base);
    f.ev.buffer();
    f.ev.emit('message-receipt.update', [
      {
        key: { remoteJid: pn, id: 'm0', fromMe: false },
        receipt: { userJid: me, readTimestamp: base + 1 },
      },
    ]);
    live('late', base - 8);
    f.ev.flush();
    live('m1', base + 9);
    assert.deepEqual((await f.chat()).unreadMessages, atLeast(1));
  } finally {
    await f.close();
  }
});

/** As an older build left a history total: three of its messages stored. */
function olderTotal(store: Store, unreadCount: number): void {
  store.event('history-chunk', { chats: 1 });
  store.observeChat({ id: pn, unreadCount, conversationTimestamp: base + 3 });
  for (const n of [1, 2, 3])
    store.observeMessage(message(pn, `m${n}`, base + n));
}

test('a chat deleted before the first start has only a lower bound', () =>
  withStore((store) => {
    known(store);
    arrive(store, message(pn, 'm1', base));
    receipt(store, 'm1', base + 1);
    arrive(store, message(lid, 'm2', base + 2));
    store.observeChatDeletion(lid);
    store.db.exec("DELETE FROM values_store WHERE category='unread-base'");
    store.unreadNumber.seed();
    arrive(store, message(lid, 'm3', base + 10));
    assert.deepEqual(count(store), atLeast(1));
  }));

test('a chat an older build changed after a rollback is seeded again', () =>
  withStore((store) => {
    store.unreadNumber.seed();
    unread(store, 3);
    assert.deepEqual(count(store), exactly(3));
    // Nothing changed outside this build: the numbers stay.
    store.unreadNumber.seed();
    assert.deepEqual(count(store), exactly(3));
    // An older build keeps no base and does not copy the state order.
    const base0 = store.get('unread-base', pn);
    const order = store.get('unread-bases-order', 'all');
    zero(store);
    store.event('chats.update', [{ id: pn, unreadCount: 0 }]);
    arrive(store, message(pn, 'm4', Math.ceil(Date.now() / 1000) + 5));
    store.set('unread-base', pn, base0);
    store.set('unread-bases-order', 'all', order);
    assert.deepEqual(count(store), exactly(4));
    // A seed that fails is tried again, whatever changes in between.
    store.db.exec(`CREATE TRIGGER fictional_failure BEFORE INSERT ON events
      WHEN NEW.kind='unread-bases-seeded'
      BEGIN SELECT RAISE(ABORT, 'fictional disk failure'); END`);
    assert.throws(() => store.unreadNumber.seed(), /fictional disk failure/);
    assert.equal(count(store), undefined);
    arrive(store, message(otherPn, 'other', base));
    store.db.exec('DROP TRIGGER fictional_failure');
    store.unreadNumber.seed();
    assert.deepEqual(count(store), atLeast(1));
  }));

test('a chat only deleted by an older build after a rollback is seeded again', () =>
  withStore((store) => {
    store.unreadNumber.seed();
    unread(store, 2);
    const kept = store.get('unread-base', pn);
    store.observeChatDeletion(pn);
    store.event('chats.delete', [pn]);
    // As an older build leaves it: no base moved.
    store.set('unread-base', pn, kept);
    store.unreadNumber.seed();
    arrive(store, message(pn, 'm3', Math.ceil(Date.now() / 1000) + 5));
    assert.deepEqual(count(store), atLeast(1));
  }));

test('a chat an older build only saw partly read after a rollback is seeded again', () => {
  for (const start of [
    (store: Store) => unread(store, 3),
    (store: Store) => {
      for (const n of [1, 2, 3]) arrive(store, message(pn, `m${n}`, base + n));
      snapshot(store, 3, base + 3);
    },
  ])
    withStore((store) => {
      store.unreadNumber.seed();
      start(store);
      const kept = store.get('unread-base', pn);
      receipt(store, 'm2', base + 10);
      store.unreadNumber.seed();
      assert.notEqual(count(store)?.count, 3);
      // As an older build leaves it: the receipt noted, the base not moved.
      store.set('unread-base', pn, kept);
      assert.equal(count(store)?.count, 3);
      store.unreadNumber.seed();
      assert.deepEqual(count(store), atLeast(1));
      // Nor when the chat had no base yet.
      store.set('unread-base', pn, null);
      store.unreadNumber.seed();
      assert.deepEqual(count(store), atLeast(1));
    });
});

test('a seeded total with an earlier receipt is not seeded again, and a new receipt is noticed', () =>
  withStore((store) => {
    const live = (id: string, at: number) => {
      arrive(store, message(pn, id, at));
      store.event('chats.update', [{ id: pn, unreadCount: 1 }]);
    };
    live('m1', base + 1);
    receipt(store, 'm1', base + 2);
    for (const n of [6, 7, 8]) live(`m${n}`, base + n);
    store.event('history-chunk', { chats: 5 });
    // As an older build leaves it.
    for (const category of ['unread-base', 'unread-late'])
      store.set(category, pn, null);
    const seeds = () =>
      (store.events(0) as { kind: string }[]).filter(
        ({ kind }) => kind === 'unread-bases-seeded',
      ).length;
    store.unreadNumber.seed();
    const seeded = store.get('unread-base', pn);
    assert.equal(store.get<{ total: number }>('unread-base', pn)?.total, 1);
    store.unreadNumber.seed();
    assert.equal(seeds(), 1);
    receipt(store, 'm6', base + 20);
    store.set('unread-base', pn, seeded);
    store.unreadNumber.seed();
    assert.equal(seeds(), 2);
    // The first build with this number noted no receipt: seeded once more.
    const { seen, ...earlier } = store.get<UnreadBase>('unread-base', pn)!;
    assert.ok(seen);
    store.set('unread-base', pn, earlier);
    for (let start = 0; start < 3; start++) store.unreadNumber.seed();
    assert.equal(seeds(), 3);
  }));

test('a chat with very many messages from history does not stop the seed', () =>
  withStore((store) => {
    total(store, pn, 3, base);
    store.set('unread-base', pn, null);
    store.db.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<150000)
      INSERT INTO messages SELECT '${pn}','h'||i,0,'',${base}+i,json_object(
        'key',json_object('remoteJid','${pn}','id','h'||i,'fromMe',json('false')),
        'messageTimestamp',${base}+i,
        'message',json_object('conversation','Fictional')) FROM n;
      INSERT INTO message_arrivals(jid,id,participant)
        SELECT jid,id,participant FROM messages`);
    store.unreadNumber.seed();
    assert.deepEqual(count(store), atLeast(3));
  }));

test('reading the message before an unavailable one leaves a doubt', () =>
  withStore((store) => {
    arrive(store, message(pn, 'm0', base));
    const unavailable = message(pn, 'x', base + 1, {
      message: null,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    });
    arrive(store, unavailable, false);
    receipt(store, 'm0', base + 2);
    arrive(store, message(pn, 'm2', base + 5));
    assert.deepEqual(count(store), atLeast(1));
    receipt(store, 'm2', base + 6);
    arrive(store, message(pn, 'm3', base + 7));
    assert.deepEqual(count(store), exactly(1));
  }));

test('a synced read in the second of a message still in the buffer leaves a doubt', () =>
  withStore((store) => {
    unread(store, 1);
    const buffered = [2, 4].map((n) => message(pn, `m${n}`, base + n));
    store.announceMessages(buffered, true);
    synced(store, (base + 2) * 1000 + 500);
    for (const one of buffered) arrive(store, one);
    arrive(store, message(pn, 'm5', base + 5));
    // m2 may have come after the read, within its second.
    assert.deepEqual(count(store), atLeast(2));
  }));

test('the first start gives existing chats a lower bound, once', async () => {
  for (const [name, seed, expected] of [
    [
      'a history total',
      (store: Store) => {
        store.event('history-chunk', { chats: 1 });
        store.observeChat({
          id: pn,
          unreadCount: 3,
          conversationTimestamp: base,
        });
      },
      atLeast(3),
    ],
    [
      'a total without a chunk',
      (store: Store) => store.observeChat({ id: pn, unreadCount: 3 }),
      atLeast(3),
    ],
    [
      'a 1, which may be an increment',
      (store: Store) => {
        store.event('history-chunk', { chats: 1 });
        store.observeChat({ id: pn, unreadCount: 1 });
      },
      atLeast(1),
    ],
    [
      'a journaled count',
      (store: Store) => {
        store.event('history-chunk', { chats: 1 });
        store.event('chats.update', [{ id: pn, unreadCount: 2 }]);
        store.observeChat({ id: pn, unreadCount: 2 });
      },
      atLeast(2),
    ],
    [
      'a manual mark',
      (store: Store) => store.observeChat({ id: pn, unreadCount: -1 }),
      undefined,
    ],
    [
      'a receipt for part of them',
      (store: Store) => {
        store.observeChat({ id: pn, unreadCount: 3 });
        for (const n of [1, 2, 3])
          arrive(store, message(pn, `m${n}`, base + n));
        receipt(store, 'm1');
      },
      atLeast(2),
    ],
    [
      'a receipt for part of a total whose messages are not all stored',
      (store: Store) => {
        olderTotal(store, 5);
        receipt(store, 'm1', base + 5);
      },
      // Which of the rest is unread, nothing says.
      undefined,
    ],
    [
      'a total with one message deleted since',
      (store: Store) => {
        olderTotal(store, 5);
        arrive(store, revoke('m2'), false);
      },
      atLeast(4),
    ],
    [
      'a receipt for part of a total, then an own message',
      (store: Store) => {
        olderTotal(store, 3);
        receipt(store, 'm1', base + 5);
        store.observeMessage(
          {
            ...message(pn, 'own', base + 9),
            key: { remoteJid: pn, id: 'own', fromMe: true },
          },
          true,
          'notify',
        );
      },
      undefined,
    ],
    [
      'a total with one message deleted since, then an own message',
      (store: Store) => {
        olderTotal(store, 3);
        arrive(store, revoke('m1'), false);
        store.observeMessage(
          {
            ...message(pn, 'own', base + 9),
            key: { remoteJid: pn, id: 'own', fromMe: true },
          },
          true,
          'notify',
        );
      },
      atLeast(2),
    ],
    [
      'a receipt before a chunk about other chats',
      (store: Store) => {
        olderTotal(store, 5);
        receipt(store, 'm1', base + 5);
        store.event('history-chunk', { chats: 1 });
      },
      undefined,
    ],
    [
      "a synced read whose zero the SDK's buffer merged into a count",
      (store: Store) => {
        for (const n of [1, 2, 3])
          arrive(store, message(pn, `m${n}`, base + n));
        receipt(store, 'm1', base + 2);
        store.event('app-state.chat-action', {
          jid: pn,
          source: 'sync',
          action: { kind: 'mark-read', read: true },
          timestamp: (base + 5) * 1000,
        });
        store.event('chats.update', [{ id: pn, unreadCount: 1 }]);
        arrive(store, message(pn, 'm4', base + 9));
      },
      atLeast(1),
    ],
    [
      'a message stored after the deletion of the same buffer window',
      (store: Store) => {
        arrive(store, message(pn, 'm0', base));
        store.observeChatDeletion(pn);
        store.event('chats.delete', [pn]);
        store.db
          .prepare("UPDATE events SET at=? WHERE kind='chats.delete'")
          .run((base + 6) * 1000);
        arrive(store, message(pn, 'm1', base + 5));
        arrive(store, message(pn, 'm2', base + 9));
      },
      atLeast(1),
    ],
    [
      'history stored after a deletion, then one message',
      (store: Store) => {
        store.observeMessage(message(pn, 'm0', base));
        store.observeChatDeletion(pn);
        for (const n of [1, 2])
          store.observeMessage(message(pn, `h${n}`, base + n));
        arrive(store, message(pn, 'm3', base + 9));
      },
      atLeast(1),
    ],
    ...[pn, lid].map(
      (half) =>
        [
          "this CLI's own read, after a receipt and ended by a newer message",
          (store: Store) => {
            known(store);
            for (const n of [1, 2, 3])
              arrive(store, message(pn, `m${n}`, base + n));
            receipt(store, 'm1', base + 2);
            store.event('chat-read-effective', {
              jid: half,
              source: 'server-accepted',
              at: (base + 5) * 1000,
            });
            arrive(store, message(pn, 'm4', base + 9));
          },
          atLeast(1),
        ] as const,
    ),
    [
      'a chat deleted after it was read, with one message since',
      (store: Store) => {
        unread(store, 3);
        store.event('chat-read-effective', { jid: pn, at: base * 1000 });
        store.observeChatDeletion(pn);
        arrive(store, message(pn, 'm4', base + 9));
      },
      atLeast(1),
    ],
    [
      'a joined person deleted under the LID, with an old receipt under the PN',
      (store: Store) => {
        known(store);
        arrive(store, message(pn, 'm1', base));
        for (const n of [2, 3]) arrive(store, message(lid, `m${n}`, base + n));
        receipt(store, 'm1', base + 5);
        store.observeChatDeletion(lid);
        arrive(store, message(lid, 'm4', base + 9));
      },
      atLeast(1),
    ],
    [
      'a person whose empty PN half is read',
      (store: Store) => {
        known(store);
        store.observeChat({ id: pn, unreadCount: 0 });
        store.event('history-chunk', { chats: 1 });
        store.observeChat({
          id: lid,
          unreadCount: 3,
          conversationTimestamp: base,
        });
      },
      atLeast(3),
    ],
  ] as const) {
    const directory = temporary();
    const store = new Store(directory);
    seed(store);
    // Older builds kept no base.
    store.db.exec("DELETE FROM values_store WHERE category='unread-base'");
    store.close();
    for (const start of ['first start', 'second start']) {
      const f = connect(directory);
      try {
        assert.deepEqual(
          (await f.chat()).unreadMessages,
          expected,
          `${name}, ${start}`,
        );
      } finally {
        await f.close();
      }
    }
  }
});
