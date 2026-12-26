import assert from 'node:assert/strict';
import { createCipheriv, hkdfSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cleanMessage, initAuthCreds, makeEventBuffer, proto } from 'baileys';
import type {
  WAMessage,
  WAMessageKey,
  WAMessageUpdate,
  WASocket,
} from 'baileys';
import { pino } from 'pino';
import processMessage from 'baileys/lib/Utils/process-message.js';
import { createRuntime } from '../src/runtime.js';
import { messageOutput } from '../src/output.js';
import { Store } from '../src/store.js';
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

function editEvents(store: Store) {
  return (store.events(0) as { kind: string; data: unknown }[])
    .filter(({ kind }) => kind.startsWith('message-edit'))
    .map(({ kind, data }) => ({ kind, data }));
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

test('encrypted edits replace current text/search, preserve send time and secrets, and survive stale events and restart', () => {
  const f = fixture();
  let store = f.store;
  const message = original();
  try {
    store.observeChat({ id: peer, unreadCount: 0, archived: true });
    store.observeMessage(message, false);
    const chat = store.chatView(peer);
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
      const waiting = {
        jid: peer,
        id: message.key.id,
        reason: `missing-${missing}`,
      };
      assert.deepEqual(editEvents(store), [
        { kind: 'message-edit-unavailable', data: waiting },
        { kind: 'message-edit-unavailable', data: waiting },
      ]);
      store.close();
      store = new Store(f.directory);
      store.observeMessage(message);
      assert.deepEqual(editEvents(store).slice(2), [
        { kind: 'message-edited', data: { jid: peer, id: message.key.id } },
      ]);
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

test('deleting a message stays authoritative over earlier and later edits and across a restart', () => {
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
  const own = original({ remoteJid: peer, id: 'fictional-own', fromMe: true });
  const { runtime, ev, lookup } = runtimeFixture([message, own]);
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
    assert.ok(await lookup(message.key));
    assert.equal(await lookup(own.key), undefined);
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

/**
 * Since Baileys 7.2 the socket's `cleanMessage` rewrites an inbound encrypted
 * edit's target key into this account's perspective before `messages.upsert`,
 * and `processMessage` decrypts it itself into a derived `messages.update`.
 */
function received(envelope: WAMessage): WAMessage {
  cleanMessage(envelope, me, meLid);
  return envelope;
}

test('an encrypted edit received through the 7.2 socket replaces its original exactly once', async () => {
  for (const key of [
    {
      remoteJid: peer,
      id: 'fictional-direct',
      fromMe: false,
      participant: '',
    },
    {
      remoteJid: '120363000000000001@g.us',
      id: 'fictional-group',
      fromMe: false,
      participant: peer,
    },
    { remoteJid: peer, id: 'fictional-own', fromMe: true },
  ]) {
    const message = original(key);
    const { runtime, ev } = runtimeFixture([message]);
    // Outside the runtime's own wrapper: what the SDK itself derived.
    const emit = ev.emit.bind(ev);
    let derived = 0;
    ev.emit = ((event, value) => {
      if (event === 'messages.update')
        derived += (value as { update: WAMessageUpdate['update'] }[]).filter(
          ({ update }) =>
            update.message?.editedMessage?.message?.conversation ===
            'Fictional correction',
        ).length;
      return emit(event, value);
    }) as typeof ev.emit;
    try {
      const envelope = received(edit(message));
      const target = envelope.message!.secretEncryptedMessage!.targetMessageKey;
      if (!key.fromMe) {
        // The SDK, not the sender, now states the direction from our side.
        assert.equal(target?.fromMe, false, key.id);
        assert.equal(target?.remoteJid, key.remoteJid, key.id);
      }
      ev.emit('messages.upsert', { type: 'notify', messages: [envelope] });
      const creds = initAuthCreds();
      creds.me = { id: me, lid: meLid };
      await processMessage(envelope, {
        ev,
        creds,
        shouldProcessHistoryMsg: false,
        options: {},
        signalRepository: { lidMapping: undefined },
        getMessage: async () => message.message,
      } as unknown as Parameters<typeof processMessage>[1]);
      assert.equal(derived, 1, key.id);
      const rows = (await runtime.execute({
        command: 'messages',
        jid: key.remoteJid,
        limit: 10,
        offset: 0,
      })) as { id: string; text: string | null; editOf: unknown }[];
      assert.deepEqual(
        rows.map(({ id, text }) => ({ id, text })),
        [{ id: key.id, text: 'Fictional correction' }],
        key.id,
      );
      const events = (await runtime.execute({
        command: 'events',
        after: 0,
      })) as { kind: string }[];
      assert.equal(
        events.filter(({ kind }) => kind === 'message-edited').length,
        1,
        key.id,
      );
      assert.ok(
        !events.some(({ kind }) => kind === 'message-edit-unavailable'),
        key.id,
      );
    } finally {
      await runtime.close();
    }
  }
});

test('a 7.2-normalized encrypted edit still cannot claim another author or chat', () => {
  for (const change of ['participant', 'chat'] as const) {
    const { store } = fixture();
    const key = {
      remoteJid: '120363000000000001@g.us',
      id: 'fictional-group',
      fromMe: false,
      participant: peer,
    };
    const message = original(key);
    const envelope = received(edit(message));
    const target = envelope.message!.secretEncryptedMessage!.targetMessageKey!;
    if (change === 'participant') target.participant = '900000000000102@lid';
    if (change === 'chat') target.remoteJid = '120363000000000002@g.us';
    try {
      store.observeMessage(message);
      store.observeMessage(envelope);
      assert.equal(text(store, message.key), 'Fictional typo', change);
      assert.deepEqual(
        editEvents(store),
        [
          {
            kind: 'message-edit-unavailable',
            data: { reason: 'inconsistent-target' },
          },
        ],
        change,
      );
    } finally {
      store.close();
    }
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

test('applying an edit does not refresh the PN/LID identity evidence of the original key', () => {
  const { store } = fixture();
  const message = original({
    remoteJid: peer,
    remoteJidAlt: '12025550101@s.whatsapp.net',
    id: 'fictional-direct',
    fromMe: false,
    participant: '',
  });
  const evidence = () =>
    store.db.prepare('SELECT * FROM identity_mappings').all();
  try {
    store.observeMessage(message);
    // Older than any clock reading the edit could take.
    store.db.prepare('UPDATE identity_mappings SET observed_at=1').run();
    const before = evidence();
    assert.equal(before.length, 1);
    store.observeMessage(received(edit(message)));
    assert.equal(text(store, message.key), 'Fictional correction');
    assert.deepEqual(evidence(), before);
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

/** What the runtime stored before #79: every account-perspective encrypted edit was rejected. */
function observeBefore79(store: Store, messages: WAMessage[]): void {
  type Target = (
    this: Store,
    envelope: WAMessage,
    target: WAMessageKey,
  ) => WAMessageKey | undefined;
  const prototype = Store.prototype as unknown as {
    receiverRelativeTarget: Target;
  };
  const fixed = prototype.receiverRelativeTarget;
  prototype.receiverRelativeTarget = function (envelope, target) {
    return envelope.message?.protocolMessage
      ? fixed.call(this, envelope, target)
      : undefined;
  };
  try {
    for (const message of messages) store.observeMessage(message);
  } finally {
    prototype.receiverRelativeTarget = fixed;
  }
}

/** Every persisted projection except the journal and the repair's own marker. */
function persisted(store: Store) {
  return JSON.stringify(
    [
      'SELECT * FROM messages ORDER BY rowid',
      'SELECT * FROM message_text ORDER BY message_rowid',
      'SELECT * FROM message_arrivals ORDER BY sequence',
      'SELECT * FROM message_deletions ORDER BY jid,id',
      'SELECT * FROM chats ORDER BY jid',
      'SELECT * FROM requests ORDER BY key',
      'SELECT * FROM identity_mappings ORDER BY pn,lid,source',
      "SELECT * FROM values_store WHERE category!='store-repair' ORDER BY category,id",
    ].map((sql) => store.db.prepare(sql).all()),
  );
}

function journal(store: Store) {
  return store.events(0, { tail: 100 }) as {
    kind: string;
    data: unknown;
  }[];
}

const repairKeys = [
  {
    remoteJid: peer,
    remoteJidAlt: '12025550101@s.whatsapp.net',
    id: 'fictional-direct',
    fromMe: false,
    participant: '',
  },
  {
    remoteJid: '120363000000000001@g.us',
    id: 'fictional-group',
    fromMe: false,
    participant: peer,
  },
];

test('an encrypted edit left unresolved before #79 is applied once when the runtime starts', async () => {
  for (const key of repairKeys) {
    const f = fixture();
    const message = original(key);
    const envelope = received(edit(message));
    observeBefore79(f.store, [message, envelope]);
    assert.equal(text(f.store, message.key), 'Fictional typo', key.id);
    assert.deepEqual(
      f.store.messages(key.remoteJid).map((row) => row.key.id),
      [envelope.key.id, key.id],
      key.id,
    );
    assert.deepEqual(
      journal(f.store)
        .filter(({ kind }) => kind === 'message-edit-unavailable')
        .map(({ data }) => data),
      [{ reason: 'inconsistent-target' }],
      key.id,
    );
    const chats = f.store.db.prepare('SELECT * FROM chats').all();
    const identities = f.store.db
      .prepare('SELECT * FROM identity_mappings ORDER BY pn,lid,source')
      .all();
    f.store.close();
    // Startup never creates a socket, so it cannot send, read or announce anything.
    const start = () =>
      createRuntime({ dataDir: f.directory, connect: false }, () =>
        assert.fail('the repair must not connect'),
      );
    let runtime = start();
    let rows: unknown;
    let events: { sequence: number; kind: string; data: unknown }[];
    try {
      rows = await runtime.execute({
        command: 'messages',
        jid: key.remoteJid,
        limit: 10,
        offset: 0,
      });
      assert.deepEqual(
        (rows as { id: string; text: string | null; editOf: unknown }[]).map(
          ({ id, text, editOf }) => ({ id, text, editOf }),
        ),
        [{ id: key.id, text: 'Fictional correction', editOf: null }],
        key.id,
      );
      events = (await runtime.execute({
        command: 'events',
        after: 0,
      })) as typeof events;
      assert.deepEqual(
        events
          .filter(({ kind }) => kind.startsWith('message-edit'))
          .map(({ kind, data }) => ({ kind, data })),
        [
          {
            kind: 'message-edit-unavailable',
            data: { reason: 'inconsistent-target' },
          },
          {
            kind: 'message-edited',
            data: { jid: key.remoteJid, id: key.id },
          },
          {
            kind: 'message-edits-repaired',
            data: { repaired: 1, unresolved: 0 },
          },
        ],
        key.id,
      );
    } finally {
      await runtime.close();
    }
    const store = new Store(f.directory);
    const repaired = persisted(store);
    try {
      // The edit itself is not chat activity, read or identity evidence.
      assert.deepEqual(
        store.db.prepare('SELECT * FROM chats').all(),
        chats,
        key.id,
      );
      assert.deepEqual(
        store.db
          .prepare('SELECT * FROM identity_mappings ORDER BY pn,lid,source')
          .all(),
        identities,
        key.id,
      );
      assert.deepEqual(
        store.search('correction', 10, 0).map((row) => row.key.id),
        [key.id],
        key.id,
      );
    } finally {
      store.close();
    }
    runtime = start();
    try {
      assert.deepEqual(
        await runtime.execute({
          command: 'messages',
          jid: key.remoteJid,
          limit: 10,
          offset: 0,
        }),
        rows,
        key.id,
      );
      assert.deepEqual(
        await runtime.execute({ command: 'events', after: 0 }),
        events,
        key.id,
      );
    } finally {
      await runtime.close();
    }
    const again = new Store(f.directory);
    try {
      assert.equal(persisted(again), repaired, key.id);
    } finally {
      again.close();
    }
  }
});

test('the startup repair keeps the edit bindings: another author or chat stays unresolved', () => {
  for (const change of ['participant', 'chat'] as const) {
    const { store } = fixture();
    const message = original(repairKeys[1]);
    const envelope = received(edit(message));
    const target = envelope.message!.secretEncryptedMessage!.targetMessageKey!;
    if (change === 'participant') target.participant = '900000000000102@lid';
    if (change === 'chat') target.remoteJid = '120363000000000002@g.us';
    try {
      observeBefore79(store, [message, envelope]);
      const before = persisted(store);
      const events = journal(store).length;
      store.repairEncryptedEditTargets();
      assert.equal(text(store, message.key), 'Fictional typo', change);
      assert.equal(persisted(store), before, change);
      assert.deepEqual(
        journal(store)
          .slice(events)
          .map(({ kind, data }) => ({ kind, data })),
        [
          {
            kind: 'message-edit-unavailable',
            data: { reason: 'inconsistent-target' },
          },
          {
            kind: 'message-edits-repaired',
            data: { repaired: 0, unresolved: 1 },
          },
        ],
        change,
      );
      store.repairEncryptedEditTargets();
      assert.equal(journal(store).length, events + 2, change);
      assert.equal(persisted(store), before, change);
    } finally {
      store.close();
    }
  }
});

test('the startup repair leaves an already resolved edit untouched', () => {
  const { store } = fixture();
  const message = original(repairKeys[0]);
  try {
    store.observeMessage(message);
    store.observeMessage(received(edit(message)));
    assert.equal(text(store, message.key), 'Fictional correction');
    const before = persisted(store);
    const events = journal(store).length;
    store.repairEncryptedEditTargets();
    assert.equal(persisted(store), before);
    assert.equal(journal(store).length, events);
  } finally {
    store.close();
  }
});

test('a repaired edit whose original was never stored waits for it like a live edit', () => {
  const { store } = fixture();
  const message = original(repairKeys[1]);
  try {
    observeBefore79(store, [received(edit(message))]);
    store.repairEncryptedEditTargets();
    assert.deepEqual(
      journal(store)
        .slice(-2)
        .map(({ data }) => data),
      [
        {
          jid: message.key.remoteJid,
          id: message.key.id,
          reason: 'missing-original',
        },
        { repaired: 0, unresolved: 1 },
      ],
    );
    store.observeMessage(message);
    assert.equal(text(store, message.key), 'Fictional correction');
    assert.deepEqual(
      store.messages(message.key.remoteJid!).map((row) => row.key.id),
      [message.key.id],
    );
  } finally {
    store.close();
  }
});

test('an interrupted repair leaves nothing applied and runs again whole', () => {
  const { store } = fixture();
  const first = original(repairKeys[0]);
  const second = original({ ...repairKeys[0], id: 'fictional-second' });
  const prototype = Store.prototype as unknown as {
    applyMessageEdit: (this: Store, ...args: unknown[]) => boolean;
  };
  const apply = prototype.applyMessageEdit;
  try {
    observeBefore79(store, [
      first,
      second,
      received(edit(first)),
      received(edit(second, 20)),
    ]);
    const before = persisted(store);
    const events = journal(store).length;
    let calls = 0;
    prototype.applyMessageEdit = function (...args) {
      if (++calls === 2) throw new Error('fictional crash');
      return apply.apply(this, args);
    };
    assert.throws(() => store.repairEncryptedEditTargets(), /fictional crash/);
    prototype.applyMessageEdit = apply;
    assert.equal(persisted(store), before);
    assert.equal(journal(store).length, events);
    assert.equal(
      store.get('store-repair', 'encrypted-edit-targets'),
      undefined,
    );
    store.repairEncryptedEditTargets();
    assert.equal(text(store, first.key), 'Fictional correction');
    assert.equal(text(store, second.key), 'Fictional correction');
  } finally {
    prototype.applyMessageEdit = apply;
    store.close();
  }
});
