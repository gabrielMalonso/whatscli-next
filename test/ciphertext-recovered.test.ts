import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { initAuthCreds, makeEventBuffer, proto } from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import processMessage from 'baileys/lib/Utils/process-message.js';
import { NO_MESSAGE_FOUND_ERROR_TEXT } from 'baileys/lib/Utils/decode-wa-message.js';
import { pino } from 'pino';
import { object } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { appStateSeam, patchReply } from './fixtures/app-state.js';

process.umask(0o077);
const me = '12025550100@s.whatsapp.net';
const jid = '12025550101@s.whatsapp.net';
const logger = pino({ level: 'silent' });
const CIPHERTEXT = proto.WebMessageInfo.StubType.CIPHERTEXT;

const incoming = (id: string, at: number, text = 'Fictional reply') =>
  ({
    key: { remoteJid: jid, id, fromMe: false },
    messageTimestamp: at,
    message: { conversation: text },
  }) satisfies WAMessage;

/** The stub decryptMessageNode emits when a placeholder resend is requested. */
const placeholder = (id: string, at: number): WAMessage => ({
  key: { remoteJid: jid, id, fromMe: false },
  messageTimestamp: at,
  messageStubType: CIPHERTEXT,
  messageStubParameters: [NO_MESSAGE_FOUND_ERROR_TEXT],
});

/** What the phone returns for a placeholder resend: an encoded WebMessageInfo. */
const resendBytes = (
  id: string,
  at: number,
  message: proto.IMessage = { conversation: 'Fictional recovered reply' },
) =>
  proto.WebMessageInfo.encode({
    key: { remoteJid: jid, id, fromMe: false },
    messageTimestamp: at,
    message,
  }).finish();

/** The SDK's own decoding of those bytes (history sync decodes the same way). */
const decoded = (...args: Parameters<typeof resendBytes>): WAMessage =>
  proto.WebMessageInfo.decode(resendBytes(...args)) as WAMessage;

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'ciphertext-recovered-'));
  const store = new Store(directory);
  store.set('auth', 'creds', { ...initAuthCreds(), me: { id: me } });
  store.observeChat({ id: jid, unreadCount: 1, archived: false });
  store.observeMessage(incoming('in-0', 1700000100));
  store.close();
  return start(directory);
}

function start(directory: string) {
  const ev = makeEventBuffer(logger);
  const patches: unknown[] = [];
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
          patches.push(patch);
          // Names no collection, so the marks stay pending.
          appState.reply(patch, patches.length, patchReply());
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  return {
    directory,
    runtime,
    ev,
    patches,
    receive: (message: WAMessage) =>
      ev.emit('messages.upsert', { messages: [message], type: 'notify' }),
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
}

const latest = async (f: ReturnType<typeof start>) =>
  object(await f.runtime.execute({ command: 'chat', jid })).latestIncoming;

async function row(f: ReturnType<typeof start>, id: string) {
  const rows = (await f.runtime.execute({
    command: 'messages',
    jid,
    limit: 20,
    offset: 0,
  })) as { id: string; text: string | null; stubType: number | null }[];
  const found = rows.find((message) => message.id === id);
  return found && { text: found.text, stubType: found.stubType };
}

const markRead = (ifLatestIncoming: string) => ({
  command: 'mark-read' as const,
  jid,
  key: `read-${ifLatestIncoming}`,
  value: true,
  ifLatestIncoming,
});

/** The SDK's handling of the phone's PEER_DATA_OPERATION placeholder resend response. */
async function resend(f: ReturnType<typeof start>, bytes: Uint8Array) {
  const creds = initAuthCreds();
  creds.me = { id: me };
  await processMessage(
    {
      key: { remoteJid: me, id: 'fictional-pdo', fromMe: true },
      messageTimestamp: 1700000300,
      message: {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type
            .PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE,
          peerDataOperationRequestResponseMessage: {
            stanzaId: 'fictional-request',
            peerDataOperationResult: [
              {
                placeholderMessageResendResponse: {
                  webMessageInfoBytes: bytes,
                },
              },
            ],
          },
        },
      },
    },
    {
      ev: f.ev,
      creds,
      shouldProcessHistoryMsg: false,
      options: {},
      getMessage: async () => undefined,
    } as unknown as Parameters<typeof processMessage>[1],
  );
  f.ev.flush();
}

test('a placeholder resend replaces the undecrypted stub (after a restart, decoded protobuf)', async () => {
  const f = fixture();
  try {
    f.receive(placeholder('x', 1700000110));
    f.receive(incoming('b', 1700000120, 'Fictional reply B'));
    assert.deepEqual(await row(f, 'x'), { text: null, stubType: CIPHERTEXT });
    await resend(f, resendBytes('x', 1700000110));
    assert.deepEqual(await row(f, 'x'), {
      text: 'Fictional recovered reply',
      stubType: null,
    });
    // Gaining content moves it after B, as any live delivery of a placeholder.
    assert.deepEqual(await latest(f), {
      id: 'x',
      timestamp: 1700000110,
      available: true,
      notNewestByTimestamp: true,
    });
    await f.runtime.execute(markRead('x'));
    assert.equal(f.patches.length, 1);
  } finally {
    await f.close();
  }
});

test('history sync content replaces the undecrypted stub', async () => {
  const f = fixture();
  try {
    f.receive(placeholder('x', 1700000110));
    f.ev.emit('messaging-history.set', {
      chats: [],
      contacts: [],
      messages: [decoded('x', 1700000110)],
      syncType: proto.HistorySync.HistorySyncType.RECENT,
    });
    f.ev.flush();
    assert.deepEqual(await row(f, 'x'), {
      text: 'Fictional recovered reply',
      stubType: null,
    });
    assert.deepEqual(await latest(f), {
      id: 'x',
      timestamp: 1700000110,
      available: true,
    });
  } finally {
    await f.close();
  }
});

test('a decoded resend without readable content keeps the placeholder unavailable', async () => {
  const f = fixture();
  try {
    f.receive(placeholder('x', 1700000110));
    await resend(
      f,
      resendBytes('x', 1700000110, {
        messageContextInfo: { messageSecret: new Uint8Array(32) },
      }),
    );
    assert.equal((await row(f, 'x'))?.stubType, CIPHERTEXT);
    assert.deepEqual(await latest(f), {
      id: 'x',
      timestamp: 1700000110,
      available: false,
    });
  } finally {
    await f.close();
  }
});

test('an update without content keeps an undecrypted or partially decrypted message unavailable', async () => {
  const f = fixture();
  try {
    f.receive(placeholder('x', 1700000110));
    // One part of the stanza decrypted, another failed: content beside its error.
    f.receive({
      ...incoming('p', 1700000120, 'Fictional partial'),
      messageStubType: CIPHERTEXT,
      messageStubParameters: ['Fictional decryption failure'],
    });
    const status = proto.WebMessageInfo.Status.READ;
    for (const id of ['x', 'p'])
      f.ev.emit('messages.update', [
        { key: { remoteJid: jid, id, fromMe: false }, update: { status } },
      ]);
    f.ev.flush();
    assert.deepEqual(await row(f, 'x'), { text: null, stubType: CIPHERTEXT });
    assert.deepEqual(await row(f, 'p'), {
      text: 'Fictional partial',
      stubType: CIPHERTEXT,
    });
    assert.deepEqual(await latest(f), {
      id: 'p',
      timestamp: 1700000120,
      available: false,
    });
  } finally {
    await f.close();
  }
});

const stub = {
  messageStubType: CIPHERTEXT,
  messageStubParameters: ['Fictional decryption failure'],
};
const reactionMessage = {
  key: { remoteJid: jid, id: 'in-0', fromMe: true },
  text: '👍',
};
const context = {
  messageContextInfo: { messageSecret: new Uint8Array(32) },
};

/** Whether a row with this content beside the stub blocks a guarded read. */
async function blocks(message: proto.IMessage | undefined) {
  const f = fixture();
  try {
    f.receive(placeholder('x', 1700000110));
    f.receive({
      ...placeholder('x', 1700000110),
      ...(message ? { message } : {}),
    });
    const key = { remoteJid: jid, id: 'x', fromMe: false };
    f.ev.emit('messages.update', [
      { key, update: { status: proto.WebMessageInfo.Status.READ } },
      { key, update: stub },
    ]);
    f.ev.flush();
    const guard = object(await latest(f)).id as string;
    try {
      await f.runtime.execute(markRead(guard));
    } catch (error) {
      const { details } = error as { details?: Record<string, unknown> };
      assert.equal(details?.reason, 'unavailable-incoming');
      assert.equal(f.patches.length, 0);
      return true;
    }
    assert.equal(guard, 'in-0');
    assert.equal(f.patches.length, 1);
    return false;
  } finally {
    await f.close();
  }
}

test('beside a decryption failure only an envelope stops counting', async () => {
  const text = { conversation: 'Fictional partial' };
  const cases: [string, boolean, proto.IMessage | undefined][] = [
    ['no content', true, undefined],
    ['empty', true, {}],
    ['context only', true, context],
    [
      'sender key only',
      true,
      { senderKeyDistributionMessage: { groupId: 'fictional' } },
    ],
    ['text', true, { ...text, ...context }],
    ['image', true, { imageMessage: { caption: 'Fictional' } }],
    ['wrapped text', true, { ephemeralMessage: { message: text } }],
    ['text beside a reaction', true, { reactionMessage, ...text }],
    ['reaction', false, { reactionMessage, ...context }],
    [
      'reaction removal',
      false,
      { reactionMessage: { ...reactionMessage, text: '' } },
    ],
    [
      'wrapped reaction',
      false,
      { ephemeralMessage: { message: { reactionMessage } } },
    ],
  ];
  for (const [name, expected, message] of cases)
    assert.equal(await blocks(message), expected, name);
});

test('stored reactions left under the stub are excluded once at startup; other rows keep blocking', async () => {
  const seed = fixture();
  for (const id of ['r1', 'r2', 'text', 'none'])
    seed.receive(placeholder(id, 1700000110));
  await seed.close();
  // Rows as builds before #38 left them, flagged unavailable by the placeholder.
  const db = new DatabaseSync(join(seed.directory, 'probe.sqlite'));
  const write = (id: string, message: proto.IMessage) =>
    db.prepare('UPDATE messages SET json=? WHERE id=?').run(
      JSON.stringify({
        ...placeholder(id, 1700000110),
        ...stub,
        message,
      }),
      id,
    );
  write('r1', { messageContextInfo: {}, reactionMessage });
  write('r2', { reactionMessage: { ...reactionMessage, text: '' } });
  write('text', { conversation: 'Fictional partial' });
  db.prepare("DELETE FROM values_store WHERE category='store-repair'").run();
  const flags = () =>
    db
      .prepare(
        "SELECT id,excluded,unavailable FROM message_arrivals WHERE id<>'in-0' ORDER BY sequence",
      )
      .all()
      .map((row) => [row.id, row.excluded, row.unavailable]);
  const before = flags();
  assert.deepEqual(before[0], ['r1', 0, 1]);
  try {
    for (let run = 0; run < 2; run++) {
      const f = start(seed.directory);
      try {
        await assert.rejects(
          f.runtime.execute(markRead('none')),
          (error: { details?: Record<string, unknown> }) => {
            assert.deepEqual(
              (error.details?.unavailableIncoming as { id: string }[]).map(
                ({ id }) => id,
              ),
              ['text', 'none'],
            );
            return true;
          },
        );
      } finally {
        await f.close();
      }
      assert.deepEqual(flags(), [
        ['r1', 1, 0],
        ['r2', 1, 0],
        ['text', 0, 1],
        ['none', 0, 1],
      ]);
    }
    const events = db
      .prepare(
        "SELECT json FROM events WHERE kind='envelope-arrivals-repaired'",
      )
      .all();
    assert.deepEqual(
      events.map((row) => JSON.parse(String(row.json))),
      [{ excluded: 2 }],
    );
  } finally {
    db.close();
  }
});
