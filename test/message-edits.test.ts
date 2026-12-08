import assert from 'node:assert/strict';
import { createCipheriv, hkdfSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initAuthCreds, makeEventBuffer, proto } from 'baileys';
import type { WAMessage, WAMessageKey, WASocket } from 'baileys';
import { pino } from 'pino';
import processMessage from 'baileys/lib/Utils/process-message.js';
import { createRuntime } from '../src/runtime.js';
import { messageOutput } from '../src/output.js';
import { Store, encode } from '../src/store.js';
import type { CommandError } from '../src/errors.js';

const peer = '900000000000101@lid';
const me = '12025550199@s.whatsapp.net';
const meLid = '900000000000199@lid';
const base = 1700000000;
const secret = Buffer.alloc(32, 7);
const context = { messageSecret: secret };

function original(
  key: WAMessageKey = {
    remoteJid: peer,
    id: 'fictional-original',
    fromMe: false,
    participant: '',
  },
): WAMessage {
  return {
    key,
    messageTimestamp: base,
    message: proto.Message.fromObject({
      conversation: 'Fictional typo',
      messageContextInfo: context,
    }),
  };
}

function edit(
  message: WAMessage,
  seconds = 14,
  text = 'Fictional correction',
  legacy = false,
): WAMessage {
  const author = message.key.fromMe
    ? meLid
    : message.key.participant || message.key.remoteJid!;
  const target = {
    ...message.key,
    remoteJid:
      message.key.fromMe || message.key.participant
        ? (message.key.remoteJid ?? null)
        : meLid,
    fromMe: true,
  };
  const protocolMessage = {
    key: target,
    type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
    editedMessage: { conversation: text },
    timestampMs: (base + seconds) * 1000,
  };
  const encIv = Buffer.alloc(12, seconds);
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      secret,
      Buffer.alloc(32),
      Buffer.from(message.key.id + author + author + 'Message Edit'),
      32,
    ),
  );
  const cipher = createCipheriv('aes-256-gcm', key, encIv);
  const encPayload = Buffer.concat([
    cipher.update(proto.Message.encode({ protocolMessage }).finish()),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const envelope = proto.WebMessageInfo.fromObject({
    key: {
      ...message.key,
      participant: message.key.participant || null,
      id: `fictional-edit-${seconds}`,
    },
    messageTimestamp: base + seconds,
    message: legacy
      ? { protocolMessage }
      : {
          secretEncryptedMessage: {
            targetMessageKey: target,
            secretEncType:
              proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT,
            encIv,
            encPayload,
          },
        },
  });
  assert.ok(envelope.key);
  return { ...envelope, key: envelope.key };
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'message-edits-'));
  const store = new Store(directory);
  store.set('auth', 'creds', {
    ...initAuthCreds(),
    me: { id: me, lid: meLid, name: 'Fictional owner' },
  });
  return { directory, store };
}

function runtimeFixture(messages: WAMessage[] = []) {
  const f = fixture();
  for (const message of messages) f.store.observeMessage(message, false);
  f.store.close();
  const ev = makeEventBuffer(pino({ level: 'silent' }));
  let lookup:
    ((key: WAMessageKey) => Promise<proto.IMessage | undefined>) | undefined;
  const runtime = createRuntime(
    { dataDir: f.directory, connect: true },
    (config) => {
      lookup = config.getMessage;
      return {
        ev,
        ws: { isClosed: true },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  assert.ok(lookup);
  return { runtime, ev, lookup };
}

function text(store: Store, key: WAMessageKey) {
  const message = store.message(key);
  assert.ok(message);
  return messageOutput(message).text;
}

test('resolved edits do not consume history/search pages and remain privately available', () => {
  const { store } = fixture();
  const message = original();
  const legacy = edit(message, 14, 'Legacy correction', true);
  const latest = edit(message, 25, 'Fictional latest');
  try {
    store.observeMessage(message);
    store.observeMessage({
      key: { ...message.key, id: 'fictional-next-message' },
      messageTimestamp: base + 2,
      message: { conversation: 'Fictional next message' },
    });
    store.observeMessage(latest);
    store.observeMessage(legacy);
    store.observeMessage(latest);
    assert.deepEqual(
      [0, 1, 2].map((offset) =>
        store.messages(peer, 1, offset).map((row) => row.key.id),
      ),
      [['fictional-next-message'], [message.key.id], []],
    );
    assert.deepEqual(
      [0, 1, 2].map((offset) =>
        store.search('', 1, offset, peer).map((row) => row.key.id),
      ),
      [['fictional-next-message'], [message.key.id], []],
    );
    assert.equal(text(store, message.key), 'Fictional latest');
    assert.ok(store.message(latest.key)?.message?.secretEncryptedMessage);
    assert.ok(store.message(legacy.key)?.message?.protocolMessage);
    // The same envelope ID in a different direction is independent evidence.
    const other = { ...latest, key: { ...latest.key, fromMe: true } };
    store.observeMessage(other);
    assert.equal(store.messages(peer, 1)[0]?.key.fromMe, true);
    store.deleteMessages({ jid: peer, all: true });
    assert.equal(store.message(latest.key)?.message, null);
    assert.equal(store.message(legacy.key)?.message, null);
  } finally {
    store.close();
  }
});

test('upgrade hides previously applied envelopes without reapplying edits or losing private rows', () => {
  const f = fixture();
  let store = f.store;
  const message = original();
  const envelope = edit(message);
  try {
    store.observeMessage(message);
    store.observeMessage(envelope);
    store.db
      .prepare(
        "DELETE FROM values_store WHERE category='resolved-message-edit'",
      )
      .run();
    store.set('migration', 'resolved-message-edits-v1', false);
    store.db
      .prepare(
        `INSERT INTO message_text SELECT rowid,jid,timestamp,'' FROM messages WHERE id=?`,
      )
      .run(envelope.key.id!);
    const events = store.events(0);
    assert.equal(store.messages(peer).length, 2);
    store.close();
    store = new Store(f.directory);
    assert.deepEqual(
      store.messages(peer).map((row) => row.key.id),
      [message.key.id],
    );
    assert.deepEqual(
      store.search('', 10, 0).map((row) => row.key.id),
      [message.key.id],
    );
    assert.equal(text(store, message.key), 'Fictional correction');
    assert.ok(store.message(envelope.key)?.message?.secretEncryptedMessage);
    assert.deepEqual(store.events(0), events);
    store.close();
    store = new Store(f.directory);
    assert.deepEqual(
      store.messages(peer).map((row) => row.key.id),
      [message.key.id],
    );
    assert.deepEqual(store.events(0), events);
  } finally {
    store.close();
  }
});

test('encrypted edits replace current text/search, preserve send time and secrets, and survive stale events and restart', () => {
  const f = fixture();
  let store = f.store;
  const message = original();
  try {
    store.observeChat({ id: peer, unreadCount: 0, archived: true });
    store.observeMessage(message, false);
    const chat = store.chatView(peer);
    store.captureMessageRange(edit(message));
    store.observeMessage(edit(message), true, 'notify');
    assert.equal(text(store, message.key), 'Fictional correction');
    assert.equal(store.search('typo', 10, 0).length, 0);
    assert.equal(store.search('correction', 10, 0)[0]?.key.id, message.key.id);
    assert.equal(store.message(message.key)?.messageTimestamp, base);
    assert.deepEqual(store.chatView(peer), chat);
    assert.deepEqual(
      Buffer.from(
        store.message(message.key)!.message!.messageContextInfo!.messageSecret!,
      ),
      secret,
    );
    store.close();
    store = new Store(f.directory);
    store.observeMessage(edit(message, 25, 'Fictional latest'));
    store.observeMessage(edit(message));
    store.observeMessage(message);
    store.updateMessage({
      key: message.key,
      update: {
        message: {
          editedMessage: { message: { conversation: 'Stale SDK edit' } },
        },
        messageTimestamp: base + 14,
      },
    });
    assert.equal(text(store, message.key), 'Fictional latest');
    assert.equal(store.message(message.key)?.messageTimestamp, base);
    assert.doesNotMatch(
      JSON.stringify(store.messageView(store.message(message.key)!)),
      /messageSecret|encPayload|encIv/,
    );
  } finally {
    store.close();
  }
});

test('edits arriving before the original or its secret are recovered without a network connection', () => {
  for (const missing of ['original', 'secret'] as const) {
    const f = fixture();
    let store = f.store;
    const message = original();
    try {
      if (missing === 'secret')
        store.observeMessage({
          ...message,
          message: { conversation: 'Fictional typo' },
        });
      store.observeMessage(edit(message, 25, 'Fictional latest'));
      store.observeMessage(edit(message));
      assert.equal(
        store
          .messages(peer)
          .filter((row) => row.message?.secretEncryptedMessage).length,
        2,
      );
      store.close();
      store = new Store(f.directory);
      store.observeMessage(message);
      assert.equal(text(store, message.key), 'Fictional latest');
      assert.equal(store.search('latest', 10, 0).length, 1);
      assert.deepEqual(
        store.messages(peer).map((row) => row.key.id),
        [message.key.id],
      );
    } finally {
      store.close();
    }
  }
});

test('upgrade recovers already persisted opaque edits transactionally and only once', () => {
  const f = fixture();
  const message = original();
  f.store.observeMessage(message);
  const envelope = edit(message);
  f.store.db
    .prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)')
    .run(peer, envelope.key.id!, 0, '', base + 14, encode(envelope));
  f.store.set('migration', 'message-edits-v1', false);
  f.store.close();
  let store = new Store(f.directory);
  try {
    assert.equal(text(store, message.key), 'Fictional correction');
    const events = store.events(0);
    store.close();
    store = new Store(f.directory);
    assert.deepEqual(store.events(0), events);
    assert.equal(text(store, message.key), 'Fictional correction');
  } finally {
    store.close();
  }
});

test('same-author edits work for incoming groups and our own linked-device messages without SDK resend lookup', () => {
  for (const key of [
    {
      remoteJid: '120363000000000001@g.us',
      id: 'fictional-group',
      fromMe: false,
      participant: peer,
    },
    { remoteJid: peer, id: 'fictional-own', fromMe: true },
  ]) {
    const { store } = fixture();
    const message = original(key);
    try {
      store.observeMessage(message);
      store.observeMessage(edit(message));
      assert.equal(text(store, message.key), 'Fictional correction');
    } finally {
      store.close();
    }
  }
});

test('invalid authentication, foreign targets, direction and participant collisions cannot replace a body', () => {
  for (const change of [
    'payload',
    'iv',
    'chat',
    'direction',
    'participant',
    'inner-target',
  ] as const) {
    const { store } = fixture();
    const message = original();
    const envelope = edit(message);
    const encrypted = envelope.message!.secretEncryptedMessage!;
    try {
      store.observeMessage(message);
      if (change === 'payload') encrypted.encPayload = Buffer.alloc(48, 1);
      if (change === 'iv') encrypted.encIv = Buffer.alloc(11);
      if (change === 'chat')
        encrypted.targetMessageKey!.remoteJid = '12025550102@s.whatsapp.net';
      if (change === 'direction') encrypted.targetMessageKey!.fromMe = false;
      if (change === 'participant')
        envelope.key.participant = '900000000000102@lid';
      if (change === 'inner-target') {
        const wrong = edit({
          ...message,
          key: { ...message.key, id: 'fictional-other-target' },
        });
        encrypted.encPayload =
          wrong.message!.secretEncryptedMessage!.encPayload ?? null;
      }
      store.observeMessage(envelope);
      assert.equal(text(store, message.key), 'Fictional typo', change);
      assert.ok(
        store.messages(peer).some((row) => row.key.id === envelope.key.id),
      );
      assert.doesNotMatch(
        JSON.stringify(store.events(0)),
        /messageSecret|encPayload|encIv|Fictional typo/,
      );
    } finally {
      store.close();
    }
  }
});

test('deletion and chat boundaries remain authoritative over edits and upgrade recovery', () => {
  for (const before of [true, false]) {
    const f = fixture();
    const message = original();
    let store = f.store;
    try {
      store.observeMessage(message);
      if (before) store.deleteMessages({ keys: [message.key] });
      store.observeMessage(edit(message));
      if (!before) store.deleteMessages({ keys: [message.key] });
      store.close();
      store = new Store(f.directory);
      store.observeMessage(edit(message, 25));
      store.observeMessage(message);
      assert.equal(text(store, message.key), null);
      assert.equal(store.search('correction', 10, 0).length, 0);
    } finally {
      store.close();
    }
  }
});

test('legacy envelopes preserve the secret and derived SDK updates cannot supply edit authority', () => {
  for (const sdk of [false, true]) {
    const { store } = fixture();
    const message = original();
    try {
      store.observeMessage(message);
      if (sdk)
        store.updateMessage({
          key: message.key,
          update: {
            message: {
              editedMessage: { message: { conversation: 'Legacy corrected' } },
            },
          },
        });
      assert.equal(text(store, message.key), 'Fictional typo');
      store.observeMessage(edit(message, 10, 'Legacy corrected', true));
      assert.equal(text(store, message.key), 'Legacy corrected');
      store.observeMessage(edit(message, 20, 'Encrypted latest'));
      assert.equal(text(store, message.key), 'Encrypted latest');
    } finally {
      store.close();
    }
  }
});

for (const foreignTarget of [false, true]) {
  test(`buffered original and legacy edit preserve original evidence (foreign target=${foreignTarget})`, async () => {
    const { runtime, ev } = runtimeFixture();
    const message = original();
    const envelope = edit(message, 14, 'Legacy corrected', true);
    if (foreignTarget)
      envelope.message!.protocolMessage!.key!.remoteJid =
        '12025550102@s.whatsapp.net';
    try {
      ev.buffer();
      ev.emit('messages.upsert', {
        type: 'notify',
        messages: [message, envelope],
      });
      const creds = initAuthCreds();
      creds.me = { id: me, lid: meLid };
      await processMessage(envelope, {
        ev,
        creds,
        shouldProcessHistoryMsg: false,
        options: {},
        getMessage: async () => undefined,
      } as unknown as Parameters<typeof processMessage>[1]);
      ev.flush();
      const rows = (await runtime.execute({
        command: 'messages',
        jid: peer,
        limit: 10,
        offset: 0,
      })) as { id: string; text: string; timestamp: number }[];
      const current = rows.find(({ id }) => id === message.key.id);
      assert.equal(
        current?.text,
        foreignTarget ? 'Fictional typo' : 'Legacy corrected',
      );
      assert.equal(current?.timestamp, base);
      ev.emit('messages.upsert', {
        type: 'notify',
        messages: [edit(message, 25, 'Encrypted latest')],
      });
      const updated = (await runtime.execute({
        command: 'search',
        query: 'Encrypted latest',
        limit: 10,
        offset: 0,
      })) as { text: string; timestamp: number }[];
      assert.equal(updated[0]?.text, 'Encrypted latest');
      assert.equal(updated[0]?.timestamp, base);
    } finally {
      await runtime.close();
    }
  });
}

test('runtime projects buffered encrypted upserts and keeps automatic resend content withheld', async () => {
  const message = original();
  const { runtime, ev, lookup } = runtimeFixture([message]);
  try {
    ev.buffer();
    ev.emit('messages.upsert', { type: 'notify', messages: [edit(message)] });
    ev.flush();
    const result = await runtime.execute({
      command: 'search',
      query: 'correction',
      limit: 10,
      offset: 0,
    });
    assert.equal(
      (result as { text: string }[])[0]?.text,
      'Fictional correction',
    );
    const history = (await runtime.execute({
      command: 'messages',
      jid: peer,
      limit: 1,
      offset: 0,
    })) as { id: string; text: string }[];
    assert.equal(history.length, 1);
    assert.equal(history[0]?.id, message.key.id);
    assert.equal(history[0]?.text, 'Fictional correction');
    assert.ok(lookup);
    assert.equal(await lookup({ ...message.key, fromMe: true }), undefined);
    ev.emit('chats.update', [
      {
        id: peer,
        messages: [
          { message: edit(message, 25, 'Fictional chat update correction') },
        ],
      },
    ]);
    const later = await runtime.execute({
      command: 'search',
      query: 'chat update correction',
      limit: 10,
      offset: 0,
    });
    assert.equal(
      (later as { text: string }[])[0]?.text,
      'Fictional chat update correction',
    );
  } finally {
    await runtime.close();
  }
});

const group = '120363000000000009@g.us';

/** Our phone's history record of another person's edit: account perspective, author only on the message. */
function historyEdit(
  targetId: string,
  author = peer,
  envelopeAuthor = peer,
): WAMessage {
  const envelope = proto.WebMessageInfo.fromObject({
    key: { remoteJid: group, fromMe: false, id: `fictional-history-edit` },
    participant: envelopeAuthor,
    messageTimestamp: base + 30,
    message: {
      protocolMessage: {
        key: {
          remoteJid: group,
          fromMe: false,
          id: targetId,
          participant: author,
        },
        type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
        timestampMs: (base + 30) * 1000,
        editedMessage: {
          documentMessage: {
            mimetype: 'application/pdf',
            fileName: 'fictional.pdf',
            fileLength: 397,
            caption: 'Fictional nota fiscal',
            mediaKey: Buffer.alloc(32, 1),
            directPath: '/fictional/path',
          },
        },
      },
    },
  });
  assert.ok(envelope.key);
  return { ...envelope, key: envelope.key };
}

test('a plain edit whose original is not stored stands in for it until the original arrives', () => {
  const f = fixture();
  let store = f.store;
  const envelope = historyEdit('fictional-missing');
  try {
    store.observeMessage(envelope);
    store.observeMessage({
      key: {
        remoteJid: group,
        fromMe: false,
        id: 'fictional-reaction',
        participant: '900000000000102@lid',
      },
      messageTimestamp: base + 40,
      message: {
        reactionMessage: {
          key: {
            remoteJid: group,
            fromMe: false,
            id: 'fictional-missing',
            participant: peer,
          },
          text: '✅',
          senderTimestampMs: (base + 40) * 1000,
        },
      },
    });
    const row = store.messages(group).find((m) => m.key.id === envelope.key.id);
    assert.ok(row);
    const view = store.messageView(row);
    assert.equal(view.text, 'Fictional nota fiscal');
    assert.equal(view.contentType, 'documentMessage');
    assert.deepEqual(view.media, {
      mimetype: 'application/pdf',
      fileName: 'fictional.pdf',
      bytes: 397,
    });
    assert.deepEqual(view.editOf, {
      jid: group,
      id: 'fictional-missing',
      participant: peer,
    });
    assert.deepEqual(
      view.reactions.map((reaction) => reaction.emoji),
      ['✅'],
    );
    assert.deepEqual(
      store.search('nota', 10, 0).map((m) => m.key.id),
      [envelope.key.id],
    );
    const media = store.mediaMessage({ jid: group, id: envelope.key.id! });
    assert.equal(media.message?.documentMessage?.directPath, '/fictional/path');
    assert.equal(media.key.id, envelope.key.id);
    assert.throws(
      () => store.mediaMessage({ jid: group, id: 'fictional-missing' }),
      (error: CommandError) =>
        error.code === 'PRECONDITION_FAILED' &&
        JSON.stringify(error.details) ===
          JSON.stringify({ edits: [envelope.key.id] }),
    );
    store.close();
    store = new Store(f.directory);
    // History sync stores the original with its author on the message only.
    store.observeMessage({
      key: { remoteJid: group, fromMe: false, id: 'fictional-missing' },
      participant: peer,
      messageTimestamp: base,
      message: {
        documentMessage: { mimetype: 'application/pdf', fileName: 'old.pdf' },
      },
    });
    assert.deepEqual(
      store.messages(group).map((m) => m.key.id),
      ['fictional-reaction', 'fictional-missing'],
    );
    const original = store.message({
      remoteJid: group,
      id: 'fictional-missing',
      fromMe: false,
      participant: '',
    });
    assert.ok(original);
    assert.equal(messageOutput(original).text, 'Fictional nota fiscal');
    assert.deepEqual(
      store.search('nota', 10, 0).map((m) => m.key.id),
      ['fictional-missing'],
    );
  } finally {
    store.close();
  }
});

test('an account-perspective edit applies to a stored original only from its own author', () => {
  for (const author of [peer, '900000000000102@lid']) {
    const { store } = fixture();
    const key = {
      remoteJid: group,
      id: 'fictional-target',
      fromMe: false,
      participant: peer,
    };
    try {
      store.observeMessage({
        key,
        messageTimestamp: base,
        message: { conversation: 'Fictional typo' },
      });
      // A different envelope author naming someone else's message is not an edit of it.
      store.observeMessage(historyEdit('fictional-target', peer, author));
      assert.equal(
        text(store, key),
        author === peer ? 'Fictional nota fiscal' : 'Fictional typo',
      );
      const envelope = store
        .messages(group)
        .find((m) => m.key.id === 'fictional-history-edit');
      assert.equal(envelope === undefined, author === peer);
      if (envelope) assert.equal(store.messageView(envelope).editOf, null);
    } finally {
      store.close();
    }
  }
});

test('upgrade materializes stored orphan edits and indexes their text once', () => {
  const f = fixture();
  const envelope = historyEdit('fictional-missing');
  f.store.db
    .prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)')
    .run(group, envelope.key.id!, 0, '', base + 30, encode(envelope));
  f.store.set('migration', 'orphan-message-edits-v1', false);
  f.store.close();
  const store = new Store(f.directory);
  try {
    assert.deepEqual(
      store.search('nota', 10, 0).map((m) => m.key.id),
      [envelope.key.id],
    );
  } finally {
    store.close();
  }
});

test('deleting a missing original withholds the edit standing in for it, search included', () => {
  const { store } = fixture();
  const envelope = historyEdit('fictional-missing');
  try {
    store.observeMessage(envelope);
    assert.equal(store.search('nota', 10, 0).length, 1);
    store.deleteMessages({
      keys: [
        {
          remoteJid: group,
          id: 'fictional-missing',
          fromMe: false,
          participant: peer,
        },
      ],
    });
    assert.equal(store.search('nota', 10, 0).length, 0);
    const row = store.messages(group).find((m) => m.key.id === envelope.key.id);
    assert.ok(row);
    const view = store.messageView(row);
    assert.equal(view.deletion.status, 'deleted');
    assert.equal(view.text, null);
  } finally {
    store.close();
  }
});
