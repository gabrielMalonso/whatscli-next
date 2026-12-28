import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
