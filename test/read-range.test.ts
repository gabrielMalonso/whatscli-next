import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeEventBuffer, proto, toNumber } from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import { pino } from 'pino';
import { CommandError } from '../src/errors.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { appStateSeam, patchIntent } from './fixtures/app-state.js';

// read/unread cite the range WhatsApp Web builds (constructMessageRange), and
// archive one that encloses it, or WhatsApp Web discards the change. All chats,
// IDs and times are fictional.

const jid = '200000000000201@lid';
const group = '120363000000000201@g.us';
const T = 1700000300;
const logger = pino({ level: 'silent' });

type Entry = {
  id: string;
  fromMe: boolean;
  timestamp: number;
  participant?: string;
};
type Range = { last: number; messages: Entry[] };

/**
 * WhatsApp Web's comparison: X encloses Y when every message Y lists that X
 * does not is older than X's boundary.
 */
const encloses = (x: Range, y: Range): boolean =>
  y.messages.every(
    (entry) =>
      x.messages.some((other) => other.id === entry.id) ||
      entry.timestamp < x.last,
  );

/**
 * What WhatsApp Web does with a received mark against its local range: it
 * applies an equal range or one that encloses its own, discards one its own
 * range encloses (read=true then applies only to a chat marked -1), and
 * keeps any other as an orphan until the missing messages arrive. An archive
 * is only sure to apply in the first case.
 */
const webOutcome = (received: Range, local: Range) =>
  encloses(received, local)
    ? 'applied'
    : encloses(local, received)
      ? 'discarded'
      : 'orphan';

/** WhatsApp Web's own range, from messages with the server's timestamps. */
const webRange = (messages: Entry[]): Range => {
  const incoming = messages.filter((entry) => !entry.fromMe);
  const last = Math.max(
    ...(incoming.length ? incoming : messages).map((entry) => entry.timestamp),
  );
  return {
    last,
    messages: messages.filter((entry) =>
      entry.fromMe ? entry.timestamp >= last : entry.timestamp === last,
    ),
  };
};

type Seed = Omit<WAMessage, 'key'> & {
  key: { id: string; fromMe: boolean; participant?: string };
};
const text = (
  id: string,
  fromMe: boolean,
  messageTimestamp: number,
  extra: Partial<Seed> = {},
): Seed => ({
  key: { id, fromMe },
  messageTimestamp,
  message: { conversation: 'Fictional fixture' },
  ...extra,
});

function fixture(chat: string, messages: Seed[]) {
  const directory = mkdtempSync(join(tmpdir(), 'read-range-'));
  const seed = new Store(directory);
  seed.observeChat({ id: chat, unreadCount: 3, archived: false });
  for (const message of messages)
    seed.observeMessage({
      ...message,
      key: { remoteJid: chat, ...message.key },
    } as WAMessage);
  seed.close();
  const ev = makeEventBuffer(logger);
  const sent: { kind: string; range: Range }[] = [];
  const appState = appStateSeam();
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      appState.connect(config);
      return {
        ev,
        ws: { isClosed: true },
        ...appState.one,
        appPatch: async (...[patch]: Parameters<WASocket['appPatch']>) => {
          const intent = patchIntent(patch);
          assert.equal(intent.jid, chat);
          // The pinned SDK encodes the patch exactly as it would send it.
          const value = proto.SyncActionValue.decode(
            proto.SyncActionValue.encode(patch.syncAction).finish(),
          );
          const range =
            value.markChatAsReadAction?.messageRange ??
            value.archiveChatAction?.messageRange;
          assert.ok(range);
          sent.push({
            kind: intent.command === 'archive' ? 'archive' : 'markRead',
            range: {
              last: toNumber(range.lastMessageTimestamp!),
              messages: range.messages!.map(({ key, timestamp }) => ({
                id: key!.id!,
                fromMe: key!.fromMe!,
                timestamp: toNumber(timestamp!),
                ...(key!.participant ? { participant: key!.participant } : {}),
              })),
            },
          });
          appState.reply(patch, sent.length);
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  let n = 0;
  return {
    sent,
    mark: async (command: 'mark-read' | 'archive', value: boolean) => {
      await runtime.execute({
        command,
        value,
        jid: chat,
        key: `fictional-${command}-${++n}`,
      });
      return sent.at(-1)!.range;
    },
    runtime,
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
}

const ids = (range: Range) =>
  range.messages.map((entry) => entry.id).sort((a, b) => a.localeCompare(b));

test('two replies stored a second apart both enter the range, so WhatsApp Web applies read and unread', async () => {
  // Four incoming messages, an edit envelope stored as incoming, then two
  // replies the CLI stored with its send clock (T and T+1); the server
  // stamped both T+1, as WhatsApp Web shows them.
  const f = fixture(jid, [
    text('in-1', false, T - 256),
    text('in-2', false, T - 250),
    text('in-3', false, T - 230),
    text('in-4', false, T - 221),
    {
      key: { id: 'in-3-edit', fromMe: false },
      messageTimestamp: T - 216,
      message: {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
          key: { remoteJid: jid, id: 'in-3', fromMe: false },
          editedMessage: { conversation: 'Fictional edit' },
        },
      },
    },
    text('reply-1', true, T),
    text('reply-2', true, T + 1),
  ]);
  try {
    const web = webRange([
      { id: 'in-4', fromMe: false, timestamp: T - 221 },
      { id: 'reply-1', fromMe: true, timestamp: T + 1 },
      { id: 'reply-2', fromMe: true, timestamp: T + 1 },
    ]);
    for (const value of [true, false]) {
      const range = await f.mark('mark-read', value);
      assert.equal(range.last, T - 221);
      assert.deepEqual(ids(range), ['in-4', 'reply-1', 'reply-2']);
      assert.deepEqual(
        range.messages.find((entry) => entry.id === 'reply-1'),
        { id: 'reply-1', fromMe: true, timestamp: T },
      );
      assert.equal(webOutcome(range, web), 'applied');
    }
    // The newest second alone, which the CLI sent before, cites only reply-2,
    // and WhatsApp Web discards it.
    const newestSecond: Range = {
      last: T + 1,
      messages: [{ id: 'reply-2', fromMe: true, timestamp: T + 1 }],
    };
    assert.equal(webOutcome(newestSecond, web), 'discarded');
  } finally {
    await f.close();
  }
});

test('the newest message is incoming: every incoming message of that second, no older reply', async () => {
  const f = fixture(jid, [
    text('reply', true, T - 30),
    text('in-old', false, T - 5),
    text('in-a', false, T),
    text('in-b', false, T),
    text('in-c', false, T),
  ]);
  try {
    const range = await f.mark('mark-read', false);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['in-a', 'in-b', 'in-c']);
    assert.equal(
      webOutcome(
        range,
        webRange([
          { id: 'in-a', fromMe: false, timestamp: T },
          { id: 'in-b', fromMe: false, timestamp: T },
          { id: 'in-c', fromMe: false, timestamp: T },
        ]),
      ),
      'applied',
    );
  } finally {
    await f.close();
  }
});

test('a reply stored up to 2 s before the newest incoming message enters; without that margin WhatsApp Web discards the mark', async () => {
  // reply-near was stored at T-1 by the send clock; the server stamped it T,
  // the same second as the incoming message. reply-far is really older.
  const f = fixture(jid, [
    text('reply-far', true, T - 2),
    text('reply-near', true, T - 1),
    text('in', false, T),
  ]);
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['in', 'reply-far', 'reply-near']);
    const web = webRange([
      { id: 'reply-far', fromMe: true, timestamp: T - 2 },
      { id: 'reply-near', fromMe: true, timestamp: T },
      { id: 'in', fromMe: false, timestamp: T },
    ]);
    // The extra older reply does not matter; the near one is required.
    assert.equal(webOutcome(range, web), 'applied');
    const withoutMargin: Range = {
      last: T,
      messages: range.messages.filter(
        (entry) => !entry.fromMe || entry.timestamp >= T,
      ),
    };
    assert.equal(webOutcome(withoutMargin, web), 'discarded');
  } finally {
    await f.close();
  }
});

test('an incoming message the CLI has not stored keeps the range discarded', async () => {
  const f = fixture(jid, [text('in-1', false, T - 10), text('reply', true, T)]);
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(
      webOutcome(
        range,
        webRange([
          { id: 'in-1', fromMe: false, timestamp: T - 10 },
          { id: 'reply', fromMe: true, timestamp: T },
          { id: 'in-unseen', fromMe: false, timestamp: T + 5 },
        ]),
      ),
      'discarded',
    );
  } finally {
    await f.close();
  }
});

test('a group range names each incoming author, normalized, also from history sync', async () => {
  const f = fixture(group, [
    text('g-in-1', false, T, {
      key: {
        id: 'g-in-1',
        fromMe: false,
        participant: '200000000000301:7@lid',
      },
    }),
    // History sync can carry the author on the message only.
    {
      ...text('g-in-2', false, T),
      participant: '200000000000302@lid',
    },
    text('g-reply', true, T + 3),
  ]);
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(range.last, T);
    assert.deepEqual(
      [...range.messages].sort((a, b) => a.id.localeCompare(b.id)),
      [
        {
          id: 'g-in-1',
          fromMe: false,
          timestamp: T,
          participant: '200000000000301@lid',
        },
        {
          id: 'g-in-2',
          fromMe: false,
          timestamp: T,
          participant: '200000000000302@lid',
        },
        { id: 'g-reply', fromMe: true, timestamp: T + 3 },
      ],
    );
  } finally {
    await f.close();
  }
});

test('a group incoming message without a recorded author is refused before any intent', async () => {
  const f = fixture(group, [text('g-anonymous', false, T)]);
  try {
    await assert.rejects(
      f.runtime.execute({
        command: 'mark-read',
        value: true,
        jid: group,
        key: 'fictional-anonymous',
      }),
      (error) =>
        error instanceof CommandError &&
        error.code === 'PRECONDITION_FAILED' &&
        error.details?.reason === 'incomplete-message-key',
    );
    assert.equal(f.sent.length, 0);
    assert.equal(
      await f.runtime.execute({
        command: 'request',
        key: 'fictional-anonymous',
      }),
      null,
    );
  } finally {
    await f.close();
  }
});

test('without incoming messages the newest own message sets the boundary', async () => {
  const f = fixture(jid, [
    text('own-old', true, T - 60),
    text('own-1', true, T - 1),
    text('own-2', true, T),
    // No message of the chat there, so no boundary either.
    text('own-reaction', true, T + 60, {
      message: {
        reactionMessage: {
          text: '👍',
          key: { remoteJid: jid, id: 'own-2', fromMe: true },
        },
      },
    }),
  ]);
  try {
    const range = await f.mark('mark-read', false);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['own-1', 'own-2']);
  } finally {
    await f.close();
  }
});

test('a range lists the newest first, and what a read leaves out past 1000 is the oldest of our own', () => {
  const store = new Store(mkdtempSync(join(tmpdir(), 'whatscli-range-')));
  const listed = (
    range: proto.SyncActionValue.ISyncActionMessageRange | null,
  ) => (range?.messages ?? []).map(({ key }) => key?.id);
  try {
    store.transaction(() => {
      for (const one of [
        text('in-1', false, T),
        ...Array.from({ length: 1000 }, (_, n) =>
          text(`own-${n}`, true, T + n),
        ),
        text('in-2', false, T),
      ])
        store.observeMessage(
          { ...one, key: { ...one.key, remoteJid: jid } },
          false,
        );
    });
    assert.deepEqual(listed(store.chatReadRange(jid)), [
      'in-2',
      'in-1',
      ...Array.from({ length: 998 }, (_, n) => `own-${999 - n}`),
    ]);
    store.observeMessage(
      {
        ...text('own-last', true, T + 999),
        key: { id: 'own-last', fromMe: true, remoteJid: jid },
      },
      false,
    );
    assert.deepEqual(listed(store.chatArchiveRange(jid)), [
      'own-last',
      'own-999',
      'own-998',
      'own-997',
    ]);
  } finally {
    store.close();
  }
});

test('reactions, envelopes and system stubs stay out; undecryptable messages count', async () => {
  const f = fixture(jid, [
    text('in-old', false, T - 30),
    {
      key: { id: 'in-ciphertext', fromMe: false },
      messageTimestamp: T - 10,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    },
    text('reply', true, T - 5),
    {
      key: { id: 'in-reaction', fromMe: false },
      messageTimestamp: T,
      message: {
        reactionMessage: {
          key: { remoteJid: jid, id: 'reply', fromMe: true },
          text: '👍',
        },
      },
    },
    {
      key: { id: 'in-stub', fromMe: false },
      messageTimestamp: T + 1,
      messageStubType: proto.WebMessageInfo.StubType.E2E_ENCRYPTED,
    },
    {
      key: { id: 'own-reaction', fromMe: true },
      messageTimestamp: T + 2,
      message: {
        reactionMessage: {
          key: { remoteJid: jid, id: 'in-old', fromMe: false },
          text: '👍',
        },
      },
    },
    {
      key: { id: 'own-revoke', fromMe: true },
      messageTimestamp: T + 3,
      message: {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.REVOKE,
          key: { remoteJid: jid, id: 'reply', fromMe: true },
        },
      },
    },
    {
      key: { id: 'own-stub', fromMe: true },
      messageTimestamp: T + 4,
      messageStubType: proto.WebMessageInfo.StubType.E2E_ENCRYPTED,
    },
    // Sent from the phone, undecryptable here; WhatsApp Web has its content.
    {
      key: { id: 'own-ciphertext', fromMe: true },
      messageTimestamp: T + 5,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    },
  ]);
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(range.last, T - 10);
    assert.deepEqual(ids(range), ['in-ciphertext', 'own-ciphertext', 'reply']);
  } finally {
    await f.close();
  }
});

const own = (id: string, timestamp: number): Entry => ({
  id,
  fromMe: true,
  timestamp,
});
const incoming = (id: string, timestamp: number): Entry => ({
  id,
  fromMe: false,
  timestamp,
});

for (const [name, stored, web, last, cited, outcome] of [
  [
    'two own sends in a row, the first stored a second early',
    [own('a', T - 1), own('b', T)],
    [own('a', T), own('b', T)],
    T,
    ['a', 'b'],
    'applied',
  ],
  [
    'two own sends in a row, both stored a second early',
    [own('a', T - 1), own('b', T - 1)],
    [own('a', T), own('b', T)],
    T - 1,
    ['a', 'b'],
    'applied',
  ],
  [
    'an own send that the CLI does not have',
    [own('b', T - 1)],
    [own('a', T), own('b', T)],
    T - 1,
    ['b'],
    'discarded',
  ],
  [
    'an older own message that WhatsApp Web has too',
    [own('older', T - 2), own('b', T)],
    [own('older', T - 2), own('b', T)],
    T,
    ['b', 'older'],
    'applied',
  ],
  [
    'an older own message that WhatsApp Web does not have',
    [own('older', T - 2), own('b', T)],
    [own('b', T)],
    T,
    ['b', 'older'],
    'applied',
  ],
  [
    'an own message past the margin',
    [own('older', T - 3), own('b', T)],
    [own('older', T - 3), own('b', T)],
    T,
    ['b'],
    'applied',
  ],
  [
    'an own send stored a second before an incoming message of its second',
    [own('b', T - 1), incoming('i', T)],
    [incoming('i', T), own('b', T)],
    T,
    ['b', 'i'],
    'applied',
  ],
  [
    'an own send before a later incoming message',
    [own('b', T + 4), incoming('i', T + 5)],
    [own('b', T + 4), incoming('i', T + 5)],
    T + 5,
    ['b', 'i'],
    'applied',
  ],
  [
    'an older incoming message inside the margin stays out',
    [incoming('i', T - 1), own('b', T)],
    [incoming('i', T - 1), own('b', T)],
    T,
    ['b'],
    'applied',
  ],
  [
    'an incoming message that the CLI does not have',
    [own('b', T)],
    [own('b', T), incoming('i', T + 5)],
    T,
    ['b'],
    'discarded',
  ],
] as [string, Entry[], Entry[], number, string[], string][]) {
  test(`archive range: ${name}`, async () => {
    const f = fixture(
      jid,
      stored.map(({ id, fromMe, timestamp }) => text(id, fromMe, timestamp)),
    );
    try {
      for (const value of [true, false]) {
        const range = await f.mark('archive', value);
        assert.equal(range.last, last);
        assert.deepEqual(ids(range), cited);
        assert.equal(webOutcome(range, webRange(web)), outcome);
      }
    } finally {
      await f.close();
    }
  });
}

test('the newest second alone made WhatsApp Web ignore the archive', () => {
  const newestSecond: Range = { last: T, messages: [own('b', T)] };
  for (const other of [own('a', T), incoming('i', T)])
    assert.equal(
      webOutcome(newestSecond, webRange([other, own('b', T)])),
      'discarded',
    );
});

test('only own messages of the chat enter an archive through the margin, and none makes it refused', async () => {
  const f = fixture(group, [
    // Refused in the newest second; here it stays out.
    text('g-anonymous', false, T - 1),
    { ...text('g-own', true, T - 1), participant: 'fictional-not-a-jid' },
    {
      key: { id: 'g-own-ciphertext', fromMe: true },
      messageTimestamp: T - 1,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    },
    {
      ...text('g-own-failed', true, T - 1),
      status: proto.WebMessageInfo.Status.ERROR,
    },
    {
      key: { id: 'g-own-stub', fromMe: true },
      messageTimestamp: T - 1,
      messageStubType: proto.WebMessageInfo.StubType.E2E_ENCRYPTED,
    },
    text('g-own-reaction', true, T - 1, {
      message: {
        reactionMessage: {
          key: { remoteJid: group, id: 'g-own', fromMe: true },
          text: '👍',
        },
      },
    }),
    text('g-last', true, T),
  ]);
  try {
    assert.deepEqual(ids(await f.mark('archive', true)), [
      'g-last',
      'g-own',
      'g-own-ciphertext',
      'g-own-failed',
    ]);
  } finally {
    await f.close();
  }
});

test('archive names a history-sync author too, and refuses an unusable one before any intent', async () => {
  const named = fixture(group, [
    {
      ...text('g-history', false, T),
      participant: '200000000000302:4@lid',
    },
    // A late placeholder resend since Baileys 7.3.
    {
      ...text('g-resent', false, T),
      key: { id: 'g-resent', fromMe: false, participant: '' },
      participant: '200000000000303:4@lid',
    },
    // The SDK sends a ready range as it is: the CLI drops the device itself.
    {
      ...text('g-own', true, T),
      key: {
        id: 'g-own',
        fromMe: true,
        participant: '200000000000399:7@lid',
      },
    },
    // An own one goes as it is stored, without an author that only the message has.
    { ...text('g-own-history', true, T), participant: '200000000000399@lid' },
  ]);
  try {
    for (const value of [true, false])
      assert.deepEqual(await named.mark('archive', value), {
        last: T,
        messages: [
          { id: 'g-own-history', fromMe: true, timestamp: T },
          {
            id: 'g-own',
            fromMe: true,
            timestamp: T,
            participant: '200000000000399@lid',
          },
          {
            id: 'g-resent',
            fromMe: false,
            timestamp: T,
            participant: '200000000000303@lid',
          },
          {
            id: 'g-history',
            fromMe: false,
            timestamp: T,
            participant: '200000000000302@lid',
          },
        ],
      });
  } finally {
    await named.close();
  }
  for (const author of [{}, { participant: 'fictional-not-a-jid' }]) {
    const anonymous = fixture(group, [text('g-anonymous', false, T, author)]);
    try {
      await assert.rejects(
        anonymous.mark('archive', true),
        (error) =>
          error instanceof CommandError &&
          error.code === 'PRECONDITION_FAILED' &&
          error.details?.reason === 'incomplete-message-key',
      );
      assert.equal(anonymous.sent.length, 0);
      assert.equal(
        await anonymous.runtime.execute({
          command: 'request',
          key: 'fictional-archive-1',
        }),
        null,
      );
    } finally {
      await anonymous.close();
    }
  }
});
