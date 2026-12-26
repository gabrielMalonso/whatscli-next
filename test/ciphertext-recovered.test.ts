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
import { decodeMessage, encode } from '../src/store-codec.js';
import { Store } from '../src/store.js';
import { revocation } from './helpers.js';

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

function fixture(seed: (store: Store) => void = () => {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ciphertext-recovered-'));
  const store = new Store(directory);
  store.set('auth', 'creds', { ...initAuthCreds(), me: { id: me } });
  store.observeChat({ id: jid, unreadCount: 1, archived: false });
  store.observeMessage(incoming('in-0', 1700000100));
  seed(store);
  store.close();
  return { directory, ...start(directory) };
}

function start(directory: string) {
  const ev = makeEventBuffer(logger);
  const patches: unknown[] = [];
  const runtime = createRuntime({ dataDir: directory, connect: true }, () => {
    return {
      ev,
      ws: { isClosed: true },
      chatModify: async (
        ...[mod]: Parameters<WASocket['chatModify']>
      ): Promise<void> => {
        patches.push(mod);
      },
      end: () => ev.emit('connection.update', { connection: 'close' }),
    } as unknown as WASocket;
  });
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

async function events(f: ReturnType<typeof start>, kind: string) {
  return (
    (await f.runtime.execute({ command: 'events', after: 0 })) as {
      kind: string;
      data: unknown;
    }[]
  )
    .filter((event) => event.kind === kind)
    .map(({ data }) => data);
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

/**
 * The stored result of the pre-fix merge: the decoded protobuf's null stub type
 * lives on its prototype, so spreading it kept the stored CIPHERTEXT, and the
 * arrival stayed unavailable. Text was indexed as for any write.
 */
function storeBeforeFix(store: Store, message: WAMessage): void {
  const { id } = message.key;
  const stored = store.db
    .prepare('SELECT rowid,json FROM messages WHERE jid=? AND id=?')
    .get(jid, id!)!;
  const previous = decodeMessage(String(stored.json));
  const merged = {
    ...previous,
    ...message,
    key: { ...previous.key, ...message.key },
  };
  assert.equal(merged.messageStubType, CIPHERTEXT);
  store.db
    .prepare('UPDATE messages SET json=? WHERE rowid=?')
    .run(encode(merged), Number(stored.rowid));
  store.db
    .prepare('INSERT INTO message_text VALUES (?,?,?,?)')
    .run(
      Number(stored.rowid),
      jid,
      Number(message.messageTimestamp),
      'fictional recovered reply',
    );
}

function seedBeforeFix(store: Store): void {
  store.observeMessage(placeholder('x', 1700000110));
  store.observeMessage(placeholder('y', 1700000115));
  store.observeMessage(placeholder('z', 1700000116));
  const { notification, update } = revocation(placeholder('z', 1700000116).key);
  store.observeMessage(notification);
  store.updateMessage(update);
  // A partial decryption failure: one part decrypted, another failed. It
  // keeps the content beside its error and stays unavailable.
  store.observeMessage({
    ...incoming('p', 1700000117, 'Fictional partial'),
    messageStubType: CIPHERTEXT,
    messageStubParameters: ['Fictional decryption failure'],
  });
  store.observeMessage(incoming('b', 1700000120, 'Fictional reply B'));
  storeBeforeFix(store, decoded('x', 1700000110));
}

test('the startup repair clears a recovered placeholder stub once, and only that', async () => {
  const f = fixture((store) => {
    seedBeforeFix(store);
    // The production state: X shows its text, yet the guard counts it unavailable.
    assert.deepEqual(
      store.unavailableIncoming(jid).messages.map(({ id }) => id),
      ['x', 'y', 'p'],
    );
  });
  try {
    assert.deepEqual(await events(f, 'ciphertext-stubs-repaired'), [
      { repaired: 1, undecrypted: 2 },
    ]);
    assert.deepEqual(await row(f, 'x'), {
      text: 'Fictional recovered reply',
      stubType: null,
    });
    // Unchanged: still undecrypted, and the deleted one stays deleted.
    assert.equal((await row(f, 'y'))?.stubType, CIPHERTEXT);
    assert.equal((await row(f, 'z'))?.text, null);
    assert.deepEqual(await row(f, 'p'), {
      text: 'Fictional partial',
      stubType: CIPHERTEXT,
    });
    // X moved forward as for a live delivery; Y stays the unavailable one before it.
    assert.deepEqual(await latest(f), {
      id: 'x',
      timestamp: 1700000110,
      available: true,
      notNewestByTimestamp: true,
    });
    const listing = object(
      await f.runtime.execute({
        command: 'incoming',
        jid,
        afterId: 'in-0',
        limit: 20,
      }),
    );
    assert.deepEqual(
      (listing.messages as { id: string; available: boolean }[]).map(
        ({ id, available }) => ({ id, available }),
      ),
      [
        { id: 'y', available: false },
        { id: 'p', available: false },
        { id: 'b', available: true },
        { id: 'x', available: true },
      ],
    );
    // No WhatsApp call, read or archive change came from the repair.
    assert.equal(f.patches.length, 0);
    const chat = object(await f.runtime.execute({ command: 'chat', jid }));
    assert.equal(chat.unread, true);
    assert.equal(chat.archived, false);
    // Y has still no content, so the guard keeps refusing; only Y is named.
    await assert.rejects(f.runtime.execute(markRead('x')), (error) => {
      const details = object((error as { details: unknown }).details);
      assert.equal(details.reason, 'unavailable-incoming');
      assert.deepEqual(
        (details.unavailableIncoming as { id: string }[]).map(({ id }) => id),
        ['y', 'p'],
      );
      return true;
    });
    assert.equal(f.patches.length, 0);
  } finally {
    await f.close();
  }
  const again = start(f.directory);
  try {
    assert.deepEqual(await events(again, 'ciphertext-stubs-repaired'), [
      { repaired: 1, undecrypted: 2 },
    ]);
    assert.deepEqual(await events(again, 'ciphertext-stubs-repair-failed'), []);
  } finally {
    await again.close();
  }
});

test('an interrupted stub repair leaves nothing applied and runs again whole', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ciphertext-recovered-'));
  const store = new Store(directory);
  const prototype = Store.prototype as unknown as {
    recordArrival: (this: Store, ...args: unknown[]) => void;
  };
  const record = prototype.recordArrival;
  const snapshot = () =>
    JSON.stringify(
      [
        'SELECT * FROM messages ORDER BY rowid',
        'SELECT * FROM message_arrivals ORDER BY sequence',
        "SELECT * FROM values_store WHERE category='store-repair'",
      ].map((sql) => store.db.prepare(sql).all()),
    );
  try {
    store.observeMessage(placeholder('x', 1700000110));
    store.observeMessage(placeholder('w', 1700000111));
    storeBeforeFix(store, decoded('x', 1700000110));
    storeBeforeFix(store, decoded('w', 1700000111));
    const before = snapshot();
    let calls = 0;
    prototype.recordArrival = function (...args) {
      if (++calls === 2) throw new Error('fictional crash');
      return record.apply(this, args);
    };
    assert.throws(
      () => store.repairRecoveredCiphertextStubs(),
      /fictional crash/,
    );
    prototype.recordArrival = record;
    assert.equal(snapshot(), before);
    store.repairRecoveredCiphertextStubs();
    assert.deepEqual(store.unavailableIncoming(jid), {
      messages: [],
      truncated: false,
    });
    const done = snapshot();
    store.repairRecoveredCiphertextStubs();
    assert.equal(snapshot(), done);
  } finally {
    prototype.recordArrival = record;
    store.close();
  }
});

test('a failed stub repair is reported without blocking the connection', async () => {
  const prototype = Store.prototype as unknown as {
    repairRecoveredCiphertextStubs: () => void;
  };
  const repair = prototype.repairRecoveredCiphertextStubs;
  prototype.repairRecoveredCiphertextStubs = () => {
    throw new Error('FICTIONAL_PRIVATE_BODY');
  };
  let f: ReturnType<typeof fixture> | undefined;
  try {
    f = fixture(seedBeforeFix);
  } finally {
    prototype.repairRecoveredCiphertextStubs = repair;
  }
  try {
    const failed = await events(f, 'ciphertext-stubs-repair-failed');
    assert.deepEqual(failed, [{}]);
    assert.doesNotMatch(
      JSON.stringify(await f.runtime.execute({ command: 'events', after: 0 })),
      /FICTIONAL_PRIVATE_BODY/,
    );
    f.receive(incoming('c', 1700000130, 'Fictional reply C'));
    assert.deepEqual(await latest(f), {
      id: 'c',
      timestamp: 1700000130,
      available: true,
    });
  } finally {
    await f.close();
  }
});
