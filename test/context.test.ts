import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createCipheriv, createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  generateWAMessageContent,
  getMediaKeys,
  initAuthCreds,
  makeEventBuffer,
  proto,
} from 'baileys';
import type {
  BaileysEventEmitter,
  SocketConfig,
  WAMessage,
  WAMessageKey,
  WASocket,
} from 'baileys';
import processMessage, {
  cleanMessage,
} from 'baileys/lib/Utils/process-message.js';
import { pino } from 'pino';
import { messageOutput } from '../src/output.js';
import { perform } from '../src/operations.js';
import { formatResponse } from '../src/response.js';
import { createRuntime } from '../src/runtime.js';
import { decode, encode, Store } from '../src/store.js';
import { revocation, temporary } from './helpers.js';

const pn = '12025550101@s.whatsapp.net';
const other = '12025550102@s.whatsapp.net';
const lid = '123450001@lid';
const group = '120363000000000001@g.us';
const message = (
  key: WAMessageKey = { remoteJid: pn, id: 'same-id', fromMe: false },
): WAMessage => ({
  key,
  messageTimestamp: 1700000000,
  message: { conversation: 'Fictional original body' },
});
const vcard =
  'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Fictional Contact\r\nTEL;waid=12025550102:+1 (202) 555-0102\r\nEND:VCARD\r\n';

function fixture(
  directory = temporary(),
  events: BaileysEventEmitter = new EventEmitter(),
) {
  let getMessage: SocketConfig['getMessage'] | undefined;
  let reuploads = 0;
  const fake = {
    ev: events,
    ws: { isClosed: true },
    end: async () => {
      events.emit('connection.update', { connection: 'close' });
    },
    updateMediaMessage: async () => {
      reuploads++;
      throw new Error('Unexpected media I/O');
    },
  };
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      getMessage = config.getMessage;
      return fake as unknown as WASocket;
    },
  );
  runtime.start();
  const emit: BaileysEventEmitter['emit'] = (name, value) =>
    events.emit(name, value);
  const list = async (jid = pn) =>
    (await runtime.execute({
      command: 'messages',
      jid,
      limit: 100,
      offset: 0,
    })) as ReturnType<typeof messageOutput>[];
  emit('connection.update', { connection: 'open' });
  return {
    runtime,
    emit,
    list,
    directory,
    getMessage: (key: WAMessageKey) => getMessage?.(key),
    reuploads: () => reuploads,
  };
}

async function sdkRevocation(
  events: BaileysEventEmitter,
  notification: WAMessage,
) {
  const creds = initAuthCreds();
  creds.me = { id: '12025550199@s.whatsapp.net', name: 'Fictional self' };
  // REVOKE only needs creds and events. Fail if the real SDK touches any I/O service.
  const unused = new Proxy(
    {},
    {
      get() {
        throw new Error('Unexpected SDK I/O');
      },
    },
  );
  const context = {
    creds,
    ev: events,
    shouldProcessHistoryMsg: false,
    options: {},
    keyStore: unused,
    signalRepository: unused,
    getMessage: async () => undefined,
  } as unknown as Parameters<typeof processMessage>[1];
  await processMessage(notification, context);
}

test('quotes expose only one embedded text/caption level through SDK wrappers, without nested secrets', () => {
  for (const quoted of [
    { conversation: 'Fictional quoted text' },
    {
      viewOnceMessageV2: {
        message: {
          imageMessage: {
            caption: 'Fictional quoted caption',
            mediaKey: Buffer.from('PRIVATE_MEDIA_KEY'),
          },
        },
      },
    },
    {
      documentWithCaptionMessage: {
        message: { documentMessage: { caption: 'Fictional quoted caption' } },
      },
    },
  ]) {
    const output = messageOutput({
      ...message(),
      message: {
        ephemeralMessage: {
          message: {
            extendedTextMessage: {
              text: 'Fictional reply',
              contextInfo: {
                stanzaId: 'quoted-id',
                participant: other,
                remoteJid: group,
                ephemeralSharedSecret: Buffer.from('PRIVATE_EPHEMERAL_SECRET'),
                quotedMessage: {
                  ...quoted,
                  messageContextInfo: {
                    messageSecret: Buffer.from('PRIVATE_MESSAGE_SECRET'),
                  },
                  senderKeyDistributionMessage: {
                    axolotlSenderKeyDistributionMessage:
                      Buffer.from('PRIVATE_SENDER_KEY'),
                  },
                },
              },
            },
          },
        },
      },
    });
    assert.deepEqual(output.quote?.reference, {
      jid: group,
      id: 'quoted-id',
      participant: other,
    });
    assert.equal(output.quote?.source, 'embedded');
    assert.equal(output.quote?.state, 'available');
    assert.match(output.quote?.text ?? '', /Fictional quoted/);
    assert.doesNotMatch(
      encode(output),
      /PRIVATE_|mediaKey|SharedSecret|messageSecret|senderKey/,
    );
  }
  const output = messageOutput({
    ...message(),
    message: {
      extendedTextMessage: {
        text: 'Reply',
        contextInfo: {
          quotedMessage: {
            extendedTextMessage: {
              text: 'One level',
              contextInfo: { quotedMessage: { conversation: 'NESTED_QUOTE' } },
            },
          },
        },
      },
    },
  });
  assert.equal(output.quote?.reference.id, null);
  assert.equal(output.quote?.reference.participant, null);
  assert.equal(output.quote?.text, 'One level');
  assert.doesNotMatch(encode(output), /NESTED_QUOTE/);
});

test('missing quote content stays unknown and never pulls a colliding body from another chat or author', () => {
  const store = new Store(temporary());
  try {
    store.observeMessage(message());
    const reply = {
      ...message({ remoteJid: other, id: 'reply', fromMe: false }),
      message: {
        extendedTextMessage: {
          text: 'Reply',
          contextInfo: { stanzaId: 'same-id' },
        },
      },
    };
    const quote = store.messageView(reply).quote;
    assert.equal(quote?.state, 'unknown');
    assert.equal(quote?.text, null);
    assert.equal(quote?.reference.jid, other);
    assert.equal(quote?.reference.participant, null);
  } finally {
    store.close();
  }
});

test('single and multiple cards expose shared names/phones with missing, incomplete and malformed states', () => {
  const card = messageOutput({
    ...message(),
    message: { contactMessage: { displayName: 'Shared label', vcard } },
  }).contacts?.cards[0];
  assert.equal(card?.name, 'Fictional Contact');
  assert.equal(card?.displayName, 'Shared label');
  assert.deepEqual(card?.phones, ['+1 (202) 555-0102']);
  assert.equal(card?.state, 'available');
  const cards = messageOutput({
    ...message(),
    message: {
      contactsArrayMessage: {
        contacts: [
          { vcard },
          { displayName: 'No vCard' },
          { vcard: 'BEGIN:VCARD\nFN:Name only\nEND:VCARD' },
          { vcard: 'BEGIN:VCARD\nFN:Broken\nTEL:invalid\nEND:VCARD' },
          { vcard: 'not a card' },
          {
            vcard:
              'BEGIN:VCARD\nFN:Folded\\, Name\nTEL;TYPE=CELL:020 555\n 0101\nEND:VCARD',
          },
          {
            vcard:
              'BEGIN:VCARD\nFN;ENCODING=b:TmFtZQ==\nTEL:+12025550102\nEND:VCARD',
          },
        ],
      },
    },
  }).contacts;
  assert.deepEqual(
    cards?.cards.map((item) => item.state),
    [
      'available',
      'missing',
      'incomplete',
      'malformed',
      'malformed',
      'available',
      'malformed',
    ],
  );
  assert.equal(cards?.cards[5]?.name, 'Folded, Name');
  assert.deepEqual(cards?.cards[5]?.phones, ['020 5550101']);
  assert.equal(
    messageOutput({ ...message(), message: { contactsArrayMessage: {} } })
      .contacts?.state,
    'missing',
  );
});

test('a waid only completes the number it ends with, written without its country', () => {
  const whole = (...lines: string[]) => {
    const card = messageOutput({
      ...message(),
      message: {
        contactMessage: {
          vcard: ['BEGIN:VCARD', 'FN:Fictional', ...lines, 'END:VCARD'].join(
            '\n',
          ),
        },
      },
    }).contacts?.cards[0];
    // What was written stays as it was.
    assert.equal(card?.phones.length, lines.length);
    return card?.wholePhones;
  };
  assert.deepEqual(
    whole(
      'TEL;type=CELL;waid=442055501010:020 5550 1010',
      'TEL;waid=12025550102:555-0102',
    ),
    { '020 5550 1010': '+442055501010', '555-0102': '+12025550102' },
  );
  // A Brazilian mobile, with and without the ninth digit.
  assert.deepEqual(whole('TEL;waid=551155550101:11 95555-0101'), undefined);
  assert.deepEqual(whole('TEL;waid=551185550101:(11) 98555-0101'), {
    '(11) 98555-0101': '+5511985550101',
  });
  assert.deepEqual(whole('TEL;waid=5511985550101:8555-0101'), {
    '8555-0101': '+5511985550101',
  });
  // Another number, one with its country, too few digits, and none at all.
  for (const line of [
    'TEL;waid=12025550103:555-0102',
    'TEL;waid=12025550102:+1 202 555-0102',
    'TEL;waid=12025550102:0102',
    'TEL;waid=0102:555-0102',
    'TEL:555-0102',
  ])
    assert.equal(whole(line), undefined, line);
});

test('received cards do not create verification or PN/LID associations', async () => {
  const f = fixture();
  try {
    f.emit('messages.upsert', {
      type: 'notify',
      messages: [{ ...message(), message: { contactMessage: { vcard } } }],
    });
    const contact = await f.runtime.execute({ command: 'contact', jid: other });
    assert.match(encode(contact), /"status":"unknown"/);
    assert.doesNotMatch(encode(contact), /whatsapp-confirmed|message-key/);
    assert.equal((await f.list())[0]?.contacts?.source, 'shared-content');
  } finally {
    await f.runtime.close();
  }
});

test('legitimate null/status updates preserve content; SDK REVOKE hides it and keeps receipts separate', async () => {
  const f = fixture();
  try {
    f.emit('messages.upsert', { type: 'notify', messages: [message()] });
    f.emit('messages.update', [
      {
        key: message().key,
        update: {
          message: null,
          status: proto.WebMessageInfo.Status.DELIVERY_ACK,
        },
      },
    ]);
    assert.equal((await f.list())[0]?.text, 'Fictional original body');
    const { notification, update } = revocation(message().key);
    f.emit('messages.upsert', { type: 'notify', messages: [notification] });
    f.emit('messages.update', [update]);
    const output = (await f.list()).find((item) => item.id === 'same-id');
    assert.equal(output?.deletion.status, 'deleted');
    assert.equal(output?.text, null);
    assert.equal(output?.media, null);
    assert.equal(output?.quote, null);
    assert.equal(output?.contacts, null);
    assert.deepEqual(
      await f.runtime.execute({
        command: 'search',
        query: 'original',
        limit: 100,
        offset: 0,
      }),
      [],
    );
    assert.equal(await f.getMessage(message().key), undefined);
  } finally {
    await f.runtime.close();
  }
});

test('delete before/after message, duplicates, late status/edit/history and restart never resurrect content', async () => {
  for (const before of [true, false]) {
    const directory = temporary();
    const f = fixture(directory);
    try {
      if (!before)
        f.emit('messages.upsert', { type: 'notify', messages: [message()] });
      f.emit('messages.delete', { keys: [message().key] });
      f.emit('messages.delete', { keys: [message().key] });
      f.emit('messages.upsert', { type: 'append', messages: [message()] });
      f.emit('messages.update', [
        {
          key: message().key,
          update: { status: proto.WebMessageInfo.Status.READ },
        },
      ]);
      f.emit('messages.update', [
        {
          key: message().key,
          update: {
            message: {
              editedMessage: {
                message: { conversation: 'Fictional edited body' },
              },
            },
          },
        },
      ]);
      f.emit('messaging-history.set', {
        chats: [],
        contacts: [],
        messages: [message()],
        isLatest: true,
      });
      assert.equal((await f.list())[0]?.text, null);
    } finally {
      await f.runtime.close();
    }
    const store = new Store(directory);
    store.observeMessage(message());
    try {
      assert.equal(store.messages(pn)[0]?.message, null);
      assert.equal(
        store.messageView(store.messages(pn)[0]!).deletion.status,
        'deleted',
      );
      assert.deepEqual(store.search('original', 100, 0), []);
      const audit = store.db
        .prepare('SELECT audit_json FROM message_deletions')
        .get();
      assert.equal(
        decode<WAMessage>(String(audit?.audit_json)).message?.conversation,
        'Fictional original body',
      );
      assert.throws(
        () => store.locateMessage({ jid: pn, id: 'same-id' }),
        /unavailable after deletion/,
      );
    } finally {
      store.close();
    }
  }
});

test('revocation before the original, including protocol wrappers, targets the SDK account-relative key', async () => {
  const f = fixture();
  const { notification } = revocation(message().key);
  try {
    f.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          ...notification,
          message: { ephemeralMessage: { message: notification.message! } },
        },
      ],
    });
    f.emit('messages.upsert', { type: 'append', messages: [message()] });
    const target = (await f.list()).find((item) => item.id === 'same-id');
    assert.equal(target?.text, null);
    assert.equal(target?.deletion.source, 'revoke');
  } finally {
    await f.runtime.close();
  }
});

test('a derived REVOKE before the original deletes it when our identity was learned only after the notification', async () => {
  const self = '12025550199@s.whatsapp.net';
  const f = fixture();
  const { notification, update } = revocation(message().key, {
    remoteJid: self,
    id: 'same-id',
    fromMe: true,
  });
  try {
    // Addressed to us, so it names no target until we know who we are.
    f.emit('messages.upsert', { type: 'notify', messages: [notification] });
    f.emit('creds.update', { me: { id: self, name: 'Fictional self' } });
    f.emit('messages.update', [update]);
    f.emit('messages.upsert', { type: 'append', messages: [message()] });
    const target = (await f.list()).find((item) => item.id === 'same-id');
    assert.equal(target?.text, null);
    assert.equal(target?.deletion.source, 'revoke');
  } finally {
    await f.runtime.close();
  }
});

test('real SDK administrative revocations preserve exact directions, require an identifiable original author and refuse a conflicting chat or participant target', async () => {
  const self = '12025550199@s.whatsapp.net';
  const elsewhere = '120363000000000002@g.us';
  const cases: {
    own: boolean;
    target: WAMessageKey;
    deleted: 'incoming' | 'own' | null;
  }[] = [
    { own: true, target: { fromMe: false }, deleted: null },
    {
      own: true,
      target: { fromMe: false, participant: pn },
      deleted: 'incoming',
    },
    { own: true, target: { fromMe: true }, deleted: 'own' },
    {
      own: false,
      target: { fromMe: true, participant: pn },
      deleted: 'incoming',
    },
    {
      own: false,
      target: { fromMe: false, participant: other },
      deleted: null,
    },
    // The raw notification names another participant, or another chat.
    {
      own: false,
      target: { fromMe: true, participant: other },
      deleted: null,
    },
    {
      own: false,
      target: { remoteJid: elsewhere, fromMe: true, participant: pn },
      deleted: null,
    },
    { own: true, target: {}, deleted: null },
    { own: true, target: { fromMe: false, participant: self }, deleted: null },
  ];
  for (const mode of ['immediate', 'buffered', 'merged'])
    for (const entry of cases) {
      const events = makeEventBuffer(pino({ level: 'silent' }));
      const f = fixture(temporary(), events);
      const incoming = {
        remoteJid: group,
        id: 'collision',
        fromMe: false,
        participant: pn,
      };
      const own = { ...incoming, fromMe: true, participant: self };
      const another = { ...incoming, participant: other };
      const foreign = { ...incoming, remoteJid: elsewhere };
      const seeds = () =>
        [incoming, own, another, foreign].map((key) => message(key));
      const content = await generateWAMessageContent(
        { delete: { remoteJid: group, id: 'collision', ...entry.target } },
        {
          upload: async () => {
            throw new Error('Unexpected SDK upload');
          },
        },
      );
      const notification = {
        ...message({
          remoteJid: group,
          id: 'notification',
          fromMe: entry.own,
          participant: entry.own ? self : pn,
        }),
        message: content,
      };
      try {
        f.emit('messages.upsert', {
          type: 'notify',
          messages: seeds(),
        });
        if (mode !== 'immediate') events.buffer();
        if (mode === 'merged')
          f.emit('messages.upsert', {
            type: 'append',
            messages: seeds(),
          });
        f.emit('messages.upsert', { type: 'notify', messages: [notification] });
        await sdkRevocation(events, notification);
        events.flush();
        f.emit('messages.upsert', {
          type: 'append',
          messages: seeds(),
        });
        const output = await f.list(group);
        assert.equal(
          output.find((item) => item.id === 'collision' && item.fromMe)?.text,
          entry.deleted === 'own' ? null : 'Fictional original body',
          `${mode}/${encode(entry)}`,
        );
        assert.equal(
          output.find(
            (item) =>
              item.id === 'collision' &&
              !item.fromMe &&
              item.participant === pn,
          )?.text,
          entry.deleted === 'incoming' ? null : 'Fictional original body',
        );
        assert.equal(
          output.find(
            (item) => item.id === 'collision' && item.participant === other,
          )?.text,
          'Fictional original body',
        );
        assert.equal(
          (await f.list(elsewhere))[0]?.text,
          'Fictional original body',
        );
      } finally {
        await f.runtime.close();
        events.destroy();
      }
      const reopened = new Store(f.directory);
      try {
        assert.equal(
          reopened.message(incoming)?.message?.conversation ?? null,
          entry.deleted === 'incoming' ? null : 'Fictional original body',
        );
        assert.equal(
          reopened.message(own)?.message?.conversation ?? null,
          entry.deleted === 'own' ? null : 'Fictional original body',
        );
        assert.equal(
          reopened.message(another)?.message?.conversation,
          'Fictional original body',
        );
        assert.equal(
          reopened.message(foreign)?.message?.conversation,
          'Fictional original body',
        );
      } finally {
        reopened.close();
      }
    }
});

test('received 1:1 revocations recognize authenticated self perspective without combining chats or choosing another author', async () => {
  const selfPn = '12025550199@s.whatsapp.net';
  const selfLid = '123450099@lid';
  const selfDevice = '12025550199:7@s.whatsapp.net';
  const selfLidDevice = '123450099:7@lid';
  const cases = [
    { chat: pn, remote: selfPn, participant: null, known: true, deleted: true },
    {
      chat: lid,
      remote: selfLid,
      participant: lid,
      known: true,
      deleted: true,
    },
    { chat: pn, remote: other, participant: null, known: true, deleted: false },
    {
      chat: pn,
      remote: selfPn,
      participant: null,
      known: false,
      deleted: false,
    },
    {
      chat: pn,
      remote: selfPn,
      participant: other,
      known: true,
      deleted: false,
    },
    {
      chat: group,
      remote: selfPn,
      participant: pn,
      known: true,
      deleted: false,
    },
  ];
  for (const mode of ['immediate', 'buffered', 'merged'])
    for (const entry of cases) {
      const events = makeEventBuffer(pino({ level: 'silent' }));
      const f = fixture(temporary(), events);
      const incoming = {
        remoteJid: entry.chat,
        id: 'collision',
        fromMe: false,
        participant: entry.chat === group ? pn : null,
      };
      const own = { remoteJid: entry.chat, id: 'collision', fromMe: true };
      const alias = {
        remoteJid: entry.chat === lid ? pn : lid,
        id: 'collision',
        fromMe: false,
      };
      const content = await generateWAMessageContent(
        {
          delete: {
            remoteJid: entry.remote,
            id: 'collision',
            fromMe: true,
            participant: entry.participant,
          },
        },
        {
          upload: async () => {
            throw new Error('Unexpected SDK upload');
          },
        },
      );
      const notification = {
        ...message({ ...incoming, id: 'notification' }),
        message: content,
      };
      cleanMessage(notification, selfDevice, selfLidDevice);
      try {
        if (entry.known)
          f.emit('creds.update', {
            me: { id: selfDevice, lid: selfLidDevice, name: 'Fictional self' },
          });
        f.emit('messages.upsert', {
          type: 'notify',
          messages: [message(incoming), message(own), message(alias)],
        });
        if (mode !== 'immediate') events.buffer();
        if (mode === 'merged')
          f.emit('messages.upsert', {
            type: 'append',
            messages: [message(incoming), message(own)],
          });
        f.emit('messages.upsert', { type: 'notify', messages: [notification] });
        await sdkRevocation(events, notification);
        events.flush();
        f.emit('messages.upsert', {
          type: 'append',
          messages: [message(incoming)],
        });
        const output = await f.list(entry.chat);
        assert.equal(
          output.find((item) => item.id === 'collision' && !item.fromMe)?.text,
          entry.deleted ? null : 'Fictional original body',
          `${mode}/${encode(entry)}`,
        );
        assert.equal(
          output.find((item) => item.id === 'collision' && item.fromMe)?.text,
          'Fictional original body',
        );
        const search = (await f.runtime.execute({
          command: 'search',
          jid: entry.chat,
          query: 'original',
          limit: 100,
          offset: 0,
        })) as ReturnType<typeof messageOutput>[];
        assert.equal(
          search.some((item) => item.id === 'collision' && !item.fromMe),
          !entry.deleted,
        );
        assert.equal(
          (await f.getMessage(incoming))?.conversation ?? null,
          entry.deleted ? null : 'Fictional original body',
        );
      } finally {
        await f.runtime.close();
        events.destroy();
      }
      const reopened = new Store(f.directory);
      try {
        assert.equal(
          reopened.message(incoming)?.message?.conversation ?? null,
          entry.deleted ? null : 'Fictional original body',
        );
        assert.equal(
          reopened.message(own)?.message?.conversation,
          'Fictional original body',
        );
        assert.equal(
          reopened.message(alias)?.message?.conversation,
          'Fictional original body',
        );
      } finally {
        reopened.close();
      }
    }
});

test('a derived REVOKE without its notification cannot guess a target before the original or after restart', async () => {
  const f = fixture();
  const key = message().key;
  try {
    f.emit('messages.update', [
      {
        key,
        update: {
          message: null,
          messageStubType: proto.WebMessageInfo.StubType.REVOKE,
          key: { ...key, id: 'missing-notification' },
        },
      },
    ]);
    f.emit('messages.upsert', { type: 'notify', messages: [message()] });
    assert.equal((await f.list())[0]?.text, 'Fictional original body');
    assert.match(
      encode(await f.runtime.execute({ command: 'events', after: 0 })),
      /unverified-revoke-notification/,
    );
  } finally {
    await f.runtime.close();
  }
  const reopened = new Store(f.directory);
  try {
    assert.equal(
      reopened.message(key)?.message?.conversation,
      'Fictional original body',
    );
  } finally {
    reopened.close();
  }
});

test('exact deletion keys isolate colliding chats, directions, participants and PN/LID histories', () => {
  const store = new Store(temporary());
  const incoming = {
    remoteJid: group,
    id: 'same-id',
    fromMe: false,
    participant: pn,
  };
  const keys = [
    incoming,
    { ...incoming, participant: other },
    { ...incoming, fromMe: true },
    { remoteJid: pn, id: 'same-id', fromMe: false },
    { remoteJid: lid, id: 'same-id', fromMe: false },
    // Its author is unknown, so not even its own key may delete it.
    { remoteJid: group, id: 'same-id', fromMe: false },
  ];
  try {
    for (const key of keys) store.observeMessage(message(key));
    store.deleteMessages({ keys: [incoming] });
    assert.equal(store.message(incoming)?.message, null);
    const othersRemain = () => {
      for (const key of keys.slice(1))
        assert.equal(
          store.message(key)?.message?.conversation,
          'Fictional original body',
        );
    };
    othersRemain();
    store.deleteMessages({
      keys: [{ remoteJid: group, id: 'same-id', fromMe: false }],
    });
    store.deleteMessages({
      keys: [{ remoteJid: group, id: 'same-id', participant: other }],
    });
    othersRemain();
    assert.match(encode(store.events(0)), /message-deletion-unknown/);
  } finally {
    store.close();
  }
});

test('download selects the stored message by direction and participant, and refuses an ambiguous ID', async () => {
  const f = fixture();
  const key = { remoteJid: group, id: 'same-id', fromMe: false };
  try {
    f.emit('messages.upsert', {
      type: 'notify',
      messages: [
        message({ ...key, fromMe: true }),
        message({ ...key, participant: pn }),
        message({ ...key, participant: other }),
      ],
    });
    // The stored messages are text, so a unique selection stops at the media check.
    for (const [selector, expected] of [
      [{}, /Ambiguous/],
      [{ fromMe: false }, /Ambiguous/],
      [{ fromMe: true }, /no downloadable media/],
      [{ fromMe: false, participant: pn }, /no downloadable media/],
      [{ fromMe: false, participant: lid }, /not stored/],
    ] as const)
      await assert.rejects(
        f.runtime.execute({
          command: 'download',
          jid: group,
          messageId: key.id,
          path: join(f.directory, 'never-created.bin'),
          ...selector,
        }),
        expected,
      );
  } finally {
    await f.runtime.close();
  }
});

test('own group deletion survives participant enrichment', async () => {
  const f = fixture();
  const key = { remoteJid: group, id: 'same-id', fromMe: true };
  try {
    f.emit('messages.upsert', { type: 'notify', messages: [message(key)] });
    f.emit('messages.delete', { keys: [{ ...key, participant: pn }] });
    f.emit('messages.upsert', {
      type: 'notify',
      messages: [message({ ...key, participant: lid })],
    });
    assert.equal((await f.list(group)).length, 1);
    assert.equal((await f.list(group))[0]?.text, null);
    assert.equal(await f.getMessage(key), undefined);
  } finally {
    await f.runtime.close();
  }
});

test('deletion does not rewrite immutable intents, receipt evidence or idempotency keys', async () => {
  const directory = temporary();
  const store = new Store(directory);
  const operation = {
    kind: 'send' as const,
    jid: pn,
    text: 'Fictional outbound intent',
  };
  const sent = await perform(
    store,
    'immutable',
    operation,
    () => {},
    async (id) => message({ remoteJid: pn, id, fromMe: true }),
  );
  const key = { remoteJid: pn, id: sent.messageId, fromMe: true };
  store.deleteMessages({ keys: [key] });
  store.updateMessage({
    key,
    update: { status: proto.WebMessageInfo.Status.READ },
  });
  assert.equal(store.request('immutable')?.read, 'read');
  assert.deepEqual(store.request('immutable')?.operation, operation);
  store.close();
  const reopened = new Store(directory);
  try {
    const repeated = await perform(
      reopened,
      'immutable',
      operation,
      () => {
        throw new Error('Unexpected validation');
      },
      async () => {
        throw new Error('Unexpected resend');
      },
    );
    assert.equal(repeated.messageId, sent.messageId);
    assert.equal(repeated.read, 'read');
    assert.equal(reopened.message(key)?.message, null);
  } finally {
    reopened.close();
  }
});

test('chat-wide deletes hide known rows and old/undated arrivals, while newer messages and other chats remain available', () => {
  const directory = temporary();
  const store = new Store(directory);
  store.observeMessage(message());
  store.observeMessage(message({ ...message().key, remoteJid: other }));
  const incompleteGroup = {
    remoteJid: group,
    id: 'incomplete-author',
    fromMe: false,
  };
  store.observeMessage(message(incompleteGroup));
  store.deleteMessages({ jid: group, all: true });
  store.deleteMessages({ jid: pn, all: true });
  store.close();
  const reopened = new Store(directory);
  try {
    assert.equal(reopened.message(incompleteGroup)?.message, null);
    assert.equal(reopened.deletion(incompleteGroup)?.status, 'deleted');
    reopened.observeMessage(message({ ...message().key, id: 'late-old' }));
    reopened.observeMessage({
      key: { ...message().key, id: 'undated' },
      message: { conversation: 'Undated body' },
    });
    reopened.observeMessage({
      ...message({ ...message().key, id: 'new' }),
      messageTimestamp: Math.floor(Date.now() / 1000) + 60,
    });
    assert.equal(reopened.message(message().key)?.message, null);
    assert.equal(
      reopened.message({ ...message().key, id: 'late-old' })?.message,
      null,
    );
    assert.equal(
      reopened.deletion({ ...message().key, id: 'late-old' })?.status,
      'unknown',
    );
    assert.equal(
      reopened.message({ ...message().key, id: 'undated' })?.message,
      null,
    );
    assert.equal(
      reopened.message({ ...message().key, id: 'new' })?.message?.conversation,
      'Fictional original body',
    );
    assert.equal(
      reopened.message({ ...message().key, remoteJid: other })?.message
        ?.conversation,
      'Fictional original body',
    );
    assert.equal(reopened.search('original', 100, 0, pn).length, 1);
  } finally {
    reopened.close();
  }
});

test('video notes and Lottie stickers show their media, and a video note downloads', async (t) => {
  const f = fixture();
  const body = Buffer.from('Fictional video note');
  const mediaKey = Buffer.alloc(32, 7);
  const { cipherKey, iv, macKey } = await getMediaKeys(mediaKey, 'ptv');
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const ciphertext = Buffer.concat([cipher.update(body), cipher.final()]);
  const mac = createHmac('sha256', macKey!).update(iv).update(ciphertext);
  const encrypted = Buffer.concat([ciphertext, mac.digest().subarray(0, 10)]);
  const fetched = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(encrypted),
  );
  const received = (id: string, content: proto.IMessage): WAMessage => ({
    ...message({ remoteJid: pn, id, fromMe: false }),
    message: content,
  });
  const download = (messageId: string) =>
    f.runtime.execute({
      command: 'download',
      jid: pn,
      messageId,
      path: join(f.directory, `${messageId}.bin`),
    });
  try {
    f.emit('messages.upsert', {
      type: 'notify',
      messages: [
        received('note', {
          ptvMessage: {
            url: 'https://mmg.whatsapp.net/fictional',
            directPath: '/fictional',
            mimetype: 'video/mp4',
            fileLength: body.length,
            mediaKey,
          },
        }),
        received('lottie', {
          lottieStickerMessage: {
            message: {
              stickerMessage: { mimetype: 'application/was', fileLength: 9 },
            },
          },
        }),
      ],
    });
    const rows = new Map(
      (await f.list()).map((row) => [row.id, [row.contentType, row.media]]),
    );
    assert.deepEqual(rows.get('note'), [
      'ptvMessage',
      { mimetype: 'video/mp4', fileName: null, bytes: body.length },
    ]);
    assert.deepEqual(rows.get('lottie'), [
      'lottieStickerMessage',
      { mimetype: 'application/was', fileName: null, bytes: 9 },
    ]);
    await download('note');
    assert.deepEqual(readFileSync(join(f.directory, 'note.bin')), body);
    // The SDK cannot download this one: refused before any file or request.
    await assert.rejects(download('lottie'), /no downloadable media/);
    assert.equal(existsSync(join(f.directory, 'lottie.bin')), false);
    assert.equal(fetched.mock.callCount(), 1);
  } finally {
    await f.runtime.close();
  }
});

test('deleted media cannot reach download/reupload or SDK getMessage, and no file is created', async () => {
  const f = fixture();
  const path = join(f.directory, 'must-not-exist.bin');
  try {
    f.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          ...message(),
          message: {
            imageMessage: {
              caption: 'Fictional private caption',
              mediaKey: Buffer.from('PRIVATE_MEDIA_KEY'),
              directPath: '/private',
            },
          },
        },
      ],
    });
    f.emit('messages.delete', { keys: [message().key] });
    await assert.rejects(
      f.runtime.execute({
        command: 'download',
        jid: pn,
        messageId: 'same-id',
        path,
      }),
      /unavailable after deletion/,
    );
    assert.equal(f.reuploads(), 0);
    assert.equal(existsSync(path), false);
    assert.equal(await f.getMessage(message().key), undefined);
    assert.doesNotMatch(
      encode(await f.list()),
      /caption|PRIVATE_|directPath|mediaKey/,
    );
    assert.deepEqual(
      await f.runtime.execute({
        command: 'search',
        query: 'caption',
        limit: 100,
        offset: 0,
      }),
      [],
    );
  } finally {
    await f.runtime.close();
  }
});

test('quoted snapshots of a known deleted target are hidden without crossing chat/author boundaries', () => {
  const store = new Store(temporary());
  const key = {
    remoteJid: group,
    id: 'same-id',
    fromMe: false,
    participant: pn,
  };
  const reply = (jid: string, participant?: string): WAMessage => ({
    ...message(),
    key: { remoteJid: jid, id: 'reply', fromMe: false },
    message: {
      extendedTextMessage: {
        text: 'Reply',
        contextInfo: {
          stanzaId: 'same-id',
          ...(participant ? { participant } : {}),
          quotedMessage: { conversation: 'Quoted snapshot' },
        },
      },
    },
  });
  try {
    store.deleteMessages({ keys: [key] });
    assert.equal(store.messageView(reply(group, pn)).quote?.state, 'deleted');
    assert.equal(store.messageView(reply(group, pn)).quote?.text, null);
    assert.equal(store.messageView(reply(group)).quote?.state, 'unknown');
    assert.equal(store.messageView(reply(group)).quote?.text, null);
    assert.equal(
      store.messageView(reply(other, pn)).quote?.text,
      'Quoted snapshot',
    );
    assert.equal(
      store.messageView(reply(group, other)).quote?.text,
      'Quoted snapshot',
    );
  } finally {
    store.close();
  }
});

test('a new reply with no quote ID cannot expose a cleared chat snapshot through history or after restart', async () => {
  const f = fixture();
  const reply: WAMessage = {
    ...message({ ...message().key, id: 'new-reply' }),
    messageTimestamp: Math.floor(Date.now() / 1000) + 60,
    message: {
      extendedTextMessage: {
        text: 'New reply',
        contextInfo: {
          participant: pn,
          quotedMessage: { imageMessage: { caption: 'Cleared caption' } },
        },
      },
    },
  };
  try {
    f.emit('messages.upsert', { type: 'notify', messages: [message()] });
    f.emit('messages.delete', { jid: pn, all: true });
    f.emit('messages.upsert', { type: 'notify', messages: [reply] });
    const quote = (await f.list()).find(
      (item) => item.id === 'new-reply',
    )?.quote;
    assert.equal(quote?.state, 'unknown');
    assert.equal(quote?.text, null);
    assert.equal(quote?.contentType, null);
  } finally {
    await f.runtime.close();
  }
  const reopened = new Store(f.directory);
  try {
    const output = reopened
      .messages(pn)
      .map((item) => reopened.messageView(item));
    assert.doesNotMatch(encode(output), /Cleared caption/);
    assert.equal(
      output.find((item) => item.id === 'new-reply')?.quote?.state,
      'unknown',
    );
  } finally {
    reopened.close();
  }
});

test('a group deletion reaches a history copy whose author is only on the message, in either order', async () => {
  const author = '900000000000201@lid';
  const history = (id: string, participant = author): WAMessage => ({
    key: { remoteJid: group, id, fromMe: false },
    participant,
    messageTimestamp: 1700000000,
    message: { conversation: 'Fictional original body' },
  });
  const f = fixture(temporary(), makeEventBuffer(pino({ level: 'silent' })));
  const store = (messages: WAMessage[]) =>
    f.emit('messages.upsert', { messages, type: 'append' });
  const revoke = (id: string) =>
    f.emit('messages.upsert', {
      messages: [
        {
          key: {
            remoteJid: group,
            id: `revoke-${id}`,
            fromMe: false,
            participant: author,
          },
          messageTimestamp: 1700000001,
          message: {
            protocolMessage: {
              type: proto.Message.ProtocolMessage.Type.REVOKE,
              key: { remoteJid: group, id, fromMe: true },
            },
          },
        },
      ],
      type: 'notify',
    });
  const remove = (id: string) =>
    f.emit('messages.delete', {
      keys: [{ remoteJid: group, id, fromMe: false, participant: author }],
    });
  try {
    store([history('revoked'), history('removed')]);
    revoke('revoked');
    remove('removed');
    revoke('revoked-first');
    remove('removed-first');
    store([history('revoked-first'), history('removed-first')]);
    // Another author's message with a deleted ID is not that message.
    store([history('kept', '900000000000202@lid')]);
    remove('kept');
    const rows = await f.list(group);
    for (const id of ['revoked', 'removed', 'revoked-first', 'removed-first']) {
      const row = rows.find((message) => message.id === id);
      assert.equal(row?.participant, author, id);
      assert.equal(row?.text, null, id);
      assert.equal(row?.deletion.status, 'deleted', id);
    }
    const found = (await f.runtime.execute({
      command: 'search',
      query: 'Fictional original body',
      limit: 20,
      offset: 0,
    })) as { id: string }[];
    assert.deepEqual(
      found.map(({ id }) => id),
      ['kept'],
    );
  } finally {
    await f.runtime.close();
  }
});

test('a quote names the mentions of the quoted message only, and hides them with its text', () => {
  const people = ['123450001@lid', '12025550101@s.whatsapp.net'];
  const text = (
    mentionedJid: string[],
    quotedMessage?: Record<string, unknown>,
  ) => ({
    extendedTextMessage: {
      text: 'Fictional @123450001',
      contextInfo: {
        mentionedJid,
        ...(quotedMessage ? { stanzaId: 'quoted-id', quotedMessage } : {}),
      },
    },
  });
  const answer = (
    quoted: Record<string, unknown>,
    hidden?: 'deleted' | 'unknown',
  ) =>
    messageOutput(
      { ...message(), message: text(['123450009@lid'], quoted) },
      { quoteVisibility: () => hidden },
    );
  const output = answer(text([...people, people[0]!]));
  assert.deepEqual(output.quote?.mentions, people);
  assert.deepEqual(output.mentions, ['123450009@lid']);
  assert.deepEqual(
    answer({ imageMessage: { contextInfo: { mentionedJid: people } } }).quote
      ?.mentions,
    people,
  );
  // Through a wrapper, as the text is read.
  assert.deepEqual(
    answer({ ephemeralMessage: { message: text(people) } }).quote?.mentions,
    people,
  );
  // None of its own; a quote inside the quoted message is not read.
  for (const quoted of [
    { conversation: '@123450001' },
    text([]),
    text([], text(people)),
  ])
    assert.equal('mentions' in answer(quoted).quote!, false);
  for (const hidden of ['deleted', 'unknown'] as const) {
    const { quote } = answer(text(people), hidden);
    assert.equal(quote?.state, hidden);
    assert.equal(quote?.text, null);
    assert.equal('mentions' in quote!, false);
  }
  // The compact response keeps the field.
  const { data } = formatResponse('messages', { ok: true, data: [output] });
  const [row] = data as { quote: { mentions?: string[] } }[];
  assert.deepEqual(row!.quote.mentions, people);
});

test('a forwarded message says so, and a quote or a deletion does not', () => {
  const output = (contextInfo: object, deletion?: 'deleted') =>
    messageOutput(
      {
        ...message(),
        message: { imageMessage: { contextInfo } },
      },
      deletion
        ? { deletion: { status: deletion, source: 'revoke', observedAt: 1 } }
        : {},
    );
  assert.equal(output({ isForwarded: true }).forwarded, true);
  assert.equal(output({ forwardingScore: 5 }).forwarded, true);
  const sticker = { stickerMessage: { contextInfo: { isForwarded: true } } };
  assert.equal(
    messageOutput({
      ...message(),
      message: { lottieStickerMessage: { message: sticker } },
    }).forwarded,
    true,
  );
  const forwarded = {
    extendedTextMessage: { text: 'x', contextInfo: { isForwarded: true } },
  };
  for (const row of [
    output({}),
    output({ isForwarded: false, forwardingScore: 0 }),
    output({ stanzaId: 'quoted-id', quotedMessage: forwarded }),
    output({ isForwarded: true }, 'deleted'),
  ])
    assert.equal('forwarded' in row, false);
});

test('a mention of everyone is told by its mark, also in a quote, and never by the word alone', () => {
  const text = (nonJidMentions?: number, more: object = {}) => ({
    extendedTextMessage: {
      text: 'Fictional @all',
      contextInfo: { nonJidMentions, ...more },
    },
  });
  const output = (content: Record<string, unknown>) =>
    messageOutput({ ...message(), message: content });
  assert.equal(output(text(1)).mentionsEveryone, true);
  // One of more marks, of which only this one is known.
  assert.equal(output(text(3)).mentionsEveryone, true);
  for (const nonJidMentions of [undefined, 0, 2])
    assert.ok(!('mentionsEveryone' in output(text(nonJidMentions))));
  const answer = output(
    text(0, { stanzaId: 'quoted', quotedMessage: text(1) }),
  );
  assert.ok(!('mentionsEveryone' in answer));
  assert.equal(answer.quote!.mentionsEveryone, true);
});

test('decision: a disappearing message says how long it lasts, and nothing else does', () => {
  const output = (content: proto.IMessage, fields: object = {}) =>
    messageOutput({ ...message(), ...fields, message: content }).disappearing;
  const text = (contextInfo: proto.IContextInfo) => ({
    extendedTextMessage: { text: 'Fictional', contextInfo },
  });
  const week = 604_800;
  assert.deepEqual(output(text({ expiration: week })), { seconds: week });
  // History can give the time only beside the content.
  assert.deepEqual(
    output({ conversation: 'Fictional' }, { ephemeralDuration: 86_400 }),
    { seconds: 86_400 },
  );
  const wrapped = (content: proto.IMessage) => ({
    ephemeralMessage: { message: content },
  });
  assert.deepEqual(output(wrapped(text({}))), { seconds: null });
  const { EPHEMERAL_SETTING } = proto.Message.ProtocolMessage.Type;
  for (const content of [
    text({}),
    text({ expiration: 0 }),
    text({ stanzaId: 'quoted-id', quotedMessage: text({ expiration: week }) }),
    // The change of the chat's setting is no message.
    wrapped({ protocolMessage: { type: EPHEMERAL_SETTING } }),
  ])
    assert.equal(output(content), undefined);
  const deletion = {
    status: 'deleted',
    source: 'revoke',
    observedAt: 1,
  } as const;
  const gone = { ...message(), message: text({ expiration: week }) };
  assert.equal('disappearing' in messageOutput(gone, { deletion }), false);
});

test('mentions name the exact JIDs of the message, and only when there are any', () => {
  const mention = (
    mentionedJid: string[],
    quotedMessage?: Record<string, unknown>,
  ) => ({
    extendedTextMessage: {
      text: '@123450001 and @12025550101',
      contextInfo: {
        mentionedJid,
        ...(quotedMessage ? { stanzaId: 'quoted-id', quotedMessage } : {}),
      },
    },
  });
  const output = (content: Record<string, unknown>) =>
    messageOutput({ ...message(), message: content });
  const people = ['123450001@lid', '12025550101@s.whatsapp.net'];
  assert.deepEqual(output(mention([...people, people[0]!])).mentions, people);
  assert.deepEqual(
    output({ imageMessage: { contextInfo: { mentionedJid: people } } })
      .mentions,
    people,
  );
  for (const content of [
    { conversation: '@123450001' },
    mention([]),
    // The quoted message's own mentions are not this message's.
    mention([], mention(people)),
  ])
    assert.equal('mentions' in output(content), false);
  assert.equal(
    'mentions' in
      messageOutput(
        { ...message(), message: mention(people) },
        {
          deletion: { status: 'deleted', source: 'revoke', observedAt: 1 },
        },
      ),
    false,
  );
});
