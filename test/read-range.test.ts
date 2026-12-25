import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  chatModificationToAppPatch,
  makeEventBuffer,
  proto,
  toNumber,
} from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import { pino } from 'pino';
import { CommandError } from '../src/errors.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';

// read/unread cite the range WhatsApp Web builds (constructMessageRange), or
// WhatsApp Web discards the mark. All chats, IDs and times are fictional.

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
 * keeps any other as an orphan until the missing messages arrive.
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
  const last = Math.max(...incoming.map((entry) => entry.timestamp));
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
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    () =>
      ({
        ev,
        ws: { isClosed: true },
        chatModify: async (
          ...[mod, target, options]: Parameters<WASocket['chatModify']>
        ) => {
          assert.equal(target, chat);
          // The pinned SDK encodes the patch exactly as it would send it.
          const patch = chatModificationToAppPatch(mod, target);
          const value = proto.SyncActionValue.decode(
            proto.SyncActionValue.encode(patch.syncAction).finish(),
          );
          const range =
            value.markChatAsReadAction?.messageRange ??
            value.archiveChatAction?.messageRange;
          assert.ok(range);
          sent.push({
            kind: Object.keys(mod)[0]!,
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
          ev.emit('app-state.update', {
            kind: 'patch-response',
            collection: 'regular_low',
            version: sent.length,
            serverVersion: sent.length,
            status: 'version-matched',
            requestId: options!.requestId!,
          });
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      }) as unknown as WASocket,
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
    // The newest-second boundary the CLI sent before (archive still sends
    // it) cites only reply-2, and WhatsApp Web discards it.
    const boundary = await f.mark('archive', true);
    assert.deepEqual(boundary, {
      last: T + 1,
      messages: [{ id: 'reply-2', fromMe: true, timestamp: T + 1 }],
    });
    assert.equal(webOutcome(boundary, web), 'discarded');
  } finally {
    await f.close();
  }
});

test('one reply: the newest incoming message and the reply', async () => {
  const f = fixture(jid, [
    text('in-1', false, T - 40),
    text('in-2', false, T - 30),
    text('in-3', false, T - 20),
    text('reply', true, T),
  ]);
  try {
    const range = await f.mark('mark-read', true);
    assert.deepEqual(range, {
      last: T - 20,
      messages: [
        { id: 'in-3', fromMe: false, timestamp: T - 20 },
        { id: 'reply', fromMe: true, timestamp: T },
      ],
    });
    assert.equal(
      webOutcome(
        range,
        webRange([
          { id: 'in-3', fromMe: false, timestamp: T - 20 },
          { id: 'reply', fromMe: true, timestamp: T },
        ]),
      ),
      'applied',
    );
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
  ]);
  try {
    const range = await f.mark('mark-read', false);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['own-1', 'own-2']);
  } finally {
    await f.close();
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

test('archive names a history-sync author too, and refuses an unknown one before any intent', async () => {
  const named = fixture(group, [
    {
      ...text('g-history', false, T),
      participant: '200000000000302:4@lid',
    },
  ]);
  try {
    for (const value of [true, false])
      assert.deepEqual(await named.mark('archive', value), {
        last: T,
        messages: [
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
  const anonymous = fixture(group, [text('g-anonymous', false, T)]);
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
});
