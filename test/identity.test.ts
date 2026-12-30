import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { BaileysEventEmitter, USyncQuery, WASocket } from 'baileys';
import { sqliteAuth } from '../src/auth.js';
import { internationalPhone, sameBrazilMobile } from '../src/identity.js';
import { parseCommand } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { appStateSeam } from './fixtures/app-state.js';
import { askedPhone, phoneAnswer } from './fixtures/phone-answer.js';
import type { Said } from './fixtures/phone-answer.js';
import { CommandError } from '../src/errors.js';
import { temporary } from './helpers.js';

/** A refusal whose details carry the stable reason and, when there is one, the next command. */
const refusedWith =
  (details: Record<string, unknown>) =>
  (error: unknown): boolean => {
    assert.ok(error instanceof CommandError);
    assert.equal(error.code, 'PRECONDITION_FAILED');
    assert.deepEqual(error.details, details);
    return true;
  };

const phone = '+12025550101';
const pn = '12025550101@s.whatsapp.net';
const otherPn = '12025550102@s.whatsapp.net';
const lid = '123450001@lid';
const otherLid = '123450002@lid';

function fixture(directory = temporary(), allowedJid?: string) {
  const events = new EventEmitter();
  let lookups = 0;
  let sends = 0;
  let patches = 0;
  const appState = appStateSeam();
  let response: readonly Said[] | undefined = [{ jid: pn, type: 'in' }];
  let failLookup = false;
  let failSend = false;
  let returnJid = pn;
  const fake = {
    ev: events,
    ws: { isClosed: true },
    end: async () => {
      events.emit('connection.update', { connection: 'close' });
    },
    executeUSyncQuery: async (query: USyncQuery) => {
      // A send asks for the route.
      if (query.protocols[0]?.name === 'lid') return undefined;
      lookups++;
      assert.equal(askedPhone(query), phone);
      if (failLookup) throw new Error('SDK_PRIVATE_SECRET');
      return phoneAnswer(query, response);
    },
    sendMessage: async (
      jid: string,
      _content: unknown,
      options: { messageId: string },
    ) => {
      sends++;
      assert.equal(jid, pn);
      // The intent is already queryable before network invocation.
      assert.equal(
        (
          (await runtime.execute({
            command: 'request',
            key: 'first-send',
          })) as { messageId: string }
        ).messageId,
        options.messageId,
      );
      if (failSend) throw new Error('SDK_PRIVATE_SECRET');
      return {
        key: { remoteJid: returnJid, fromMe: true, id: options.messageId },
        messageTimestamp: 10,
        message: { conversation: 'Fictional first contact' },
      };
    },
    ...appState.one,
    appPatch: async (...[patch]: Parameters<WASocket['appPatch']>) => {
      appState.reply(patch, ++patches);
    },
  };
  // Deliberately partial SDK boundary: no real connection or transport can be constructed.
  const runtime = createRuntime(
    {
      dataDir: directory,
      connect: true,
      ...(allowedJid ? { allowedJid } : {}),
    },
    (config) => {
      appState.connect(config);
      return fake as unknown as WASocket;
    },
  );
  runtime.start();
  const emit: BaileysEventEmitter['emit'] = (name, value) =>
    events.emit(name, value);
  emit('connection.update', { connection: 'open' });
  return {
    runtime,
    emit,
    directory,
    counts: () => ({ lookups, sends, patches }),
    response(value: typeof response) {
      response = value;
    },
    failLookup() {
      failLookup = true;
    },
    failSend() {
      failSend = true;
    },
    returnJid(value: string) {
      returnJid = value;
    },
  };
}

test('phone resolution requires an explicit international prefix and never accepts names or LIDs', () => {
  assert.equal(internationalPhone(phone), phone);
  assert.deepEqual(parseCommand({ command: 'resolve', phone }), {
    command: 'resolve',
    phone,
  });
  for (const invalid of [
    '',
    '12025550101',
    '02025550101',
    '+012025550101',
    '+1 (202) 555-0101',
    ' +12025550101',
    '+123',
    '+1234567890123456',
    lid,
    'Fictional Name',
  ]) {
    assert.throws(() => internationalPhone(invalid), /international/);
    assert.throws(() => parseCommand({ command: 'resolve', phone: invalid }));
  }
  assert.throws(() => parseCommand({ command: 'resolve' }), /phone/);
  assert.throws(
    () => parseCommand({ command: 'contact', jid: '120363000000000001@g.us' }),
    /PN or LID/,
  );
});

test('mapping lookup preserves unknown, known, forward and reverse conflicts across restart', () => {
  const directory = temporary();
  const store = new Store(directory);
  assert.equal(store.contactView(lid).phone, null);
  assert.equal(store.contactView(lid).mapping.status, 'unknown');
  store.observeMapping(pn, lid, 'lid-mapping.update', 100);
  assert.equal(store.contactView(lid).phone, phone);
  assert.equal(store.contactView(pn).mapping.lid, lid);
  store.observeMapping(otherPn, lid, 'contacts.update', 200);
  assert.equal(store.contactView(pn).mapping.status, 'conflict');
  assert.equal(store.contactView(lid).phone, null);
  assert.equal(store.contactView(lid).mapping.status, 'conflict');
  store.observeMapping(otherPn, otherLid, 'messaging-history.set', 300);
  assert.equal(store.contactView(otherLid).mapping.status, 'conflict');
  store.close();
  const reopened = new Store(directory);
  try {
    assert.equal(reopened.contactView(lid).mapping.status, 'conflict');
    assert.equal(reopened.contactView(pn).mapping.evidence[0]?.observedAt, 100);
    assert.equal(reopened.contactView(pn).source, 'local');
    assert.equal(reopened.contactView(pn).historical, true);
  } finally {
    reopened.close();
  }
});

test('a renamed contact has the new name under both JIDs, whatever old messages called them', (t) => {
  const store = new Store(temporary());
  t.after(() => store.close());
  let now = 1000;
  t.mock.method(Date, 'now', () => ++now);
  store.observeMapping(pn, lid, 'lid-mapping.update', 1);
  /** The first name of each answer, which is the one that clients show. */
  const names = () =>
    [pn, lid].flatMap((jid) => [
      store.contactSummary(jid)?.labels.find(({ field }) => field === 'name')
        ?.value,
      store.contactView(jid).contacts.find(({ metadata }) => metadata.name)
        ?.metadata.name?.value,
    ]);
  const everywhere = (name: string) => Array<string>(4).fill(name);

  store.observeContact({ id: lid, name: 'Old' }, 'messaging-history.set');
  assert.deepEqual(names(), everywhere('Old'));
  store.observeContact({ id: pn, name: 'Saved' }, 'contacts.upsert');
  assert.deepEqual(names(), everywhere('Saved'));
  // More old messages come later, with the name that the chat had then.
  store.observeContact({ id: lid, name: 'Old' }, 'messaging-history.set');
  assert.deepEqual(names(), everywhere('Saved'));
  // Both are contacts: the last change counts.
  store.observeContact({ id: lid, name: 'Newer' }, 'contacts.upsert');
  assert.deepEqual(names(), everywhere('Newer'));
  store.observeContact({ id: pn, name: 'Newest' }, 'contacts.upsert');
  assert.deepEqual(names(), everywhere('Newest'));
  // What they call themselves changes nothing of it.
  store.observeContact({ id: lid, notify: 'Me' }, 'contacts.update');
  assert.deepEqual(names(), everywhere('Newest'));

  // Contradictory evidence joins no names.
  store.observeMapping(otherPn, lid, 'message-key', 2);
  assert.deepEqual(names(), ['Newest', 'Newest', 'Newer', 'Newer']);
});

test('the SDK key store records both directions of a PN/LID pair and nothing malformed', async () => {
  const store = new Store(temporary());
  try {
    const pairs = () =>
      store.db
        .prepare('SELECT pn,lid,source FROM identity_mappings ORDER BY pn')
        .all()
        .map((row) => ({ ...row }));
    const { keys } = sqliteAuth(store).state;
    const set = (entries: Record<string, unknown>) =>
      keys.set({ 'lid-mapping': entries as Record<string, string> });
    await set({
      '012025550101': '123450001',
      '12025550101:7': '123450001',
      '12025550103': 123450003,
      '12025550104': ['123450004'],
      '12025550105': '0123450005',
      '12025550106': null,
      '123450007_reverse': { user: '12025550107' },
      _reverse: '12025550108',
    });
    assert.deepEqual(pairs(), []);
    await set({
      '12025550101': '123450001',
      '123450002_reverse': '12025550102',
    });
    assert.deepEqual(pairs(), [
      { pn, lid, source: 'baileys.key-store' },
      { pn: otherPn, lid: otherLid, source: 'baileys.key-store' },
    ]);
  } finally {
    store.close();
  }
});

test('SDK history, contacts, mappings and alternate message keys retain provenance with safe metadata', async () => {
  const f = fixture();
  try {
    const contact = {
      id: lid,
      phoneNumber: pn,
      name: 'Fictional Contact',
      secretKey: 'SDK_PRIVATE_SECRET',
    };
    f.emit('messaging-history.set', {
      chats: [],
      messages: [],
      contacts: [contact],
      lidPnMappings: [{ pn, lid }],
    });
    f.emit('contacts.upsert', [{ id: pn, username: 'fictional-user' }]);
    f.emit('contacts.update', [{ id: lid, notify: 'Fictional Display' }]);
    f.emit('lid-mapping.update', { pn, lid });
    f.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            remoteJid: lid,
            remoteJidAlt: pn,
            id: 'fictional',
            fromMe: false,
          },
          message: { conversation: 'Example' },
        },
      ],
    });
    const result = await f.runtime.execute({ command: 'contact', jid: lid });
    const json = JSON.stringify(result);
    assert.match(json, /Fictional Contact/);
    assert.match(json, /Fictional Display/);
    assert.match(json, /fictional-user/);
    for (const source of [
      'messaging-history.set',
      'contacts.update',
      'lid-mapping.update',
      'message-key',
    ])
      assert.ok(json.includes(source));
    assert.doesNotMatch(json, /SDK_PRIVATE_SECRET|secretKey/);
    assert.doesNotMatch(
      JSON.stringify(await f.runtime.execute({ command: 'events', after: 0 })),
      /SDK_PRIVATE_SECRET|secretKey/,
    );
  } finally {
    await f.runtime.close();
  }
});

test('resolve persists exact verification; first send has no invented chat or alias authorization', async () => {
  const f = fixture();
  try {
    await assert.rejects(
      f.runtime.execute({
        command: 'send',
        jid: pn,
        key: 'first-send',
        text: 'Example',
      }),
      refusedWith({
        reason: 'recipient-not-observed',
        next: 'resolve --phone +12025550101',
      }),
    );
    const resolved = await f.runtime.execute({ command: 'resolve', phone });
    assert.equal((resolved as { jid: string }).jid, pn);
    assert.equal(await f.runtime.execute({ command: 'chat', jid: pn }), null);
    assert.deepEqual(
      await f.runtime.execute({ command: 'chats', limit: 100, offset: 0 }),
      [],
    );
    f.emit('lid-mapping.update', { pn, lid });
    await assert.rejects(
      f.runtime.execute({
        command: 'send',
        jid: lid,
        key: 'lid-send',
        text: 'Example',
      }),
      /verification/,
    );
    const sent = await f.runtime.execute({
      command: 'send',
      jid: pn,
      key: 'first-send',
      text: 'Example',
    });
    assert.equal((sent as { attempt: string }).attempt, 'sdk-returned');
    assert.equal(await f.runtime.execute({ command: 'chat', jid: pn }), null);
    assert.deepEqual(
      await f.runtime.execute({
        command: 'chats',
        unread: 'unknown',
        limit: 100,
        offset: 0,
      }),
      [],
    );
    await assert.rejects(
      f.runtime.execute({
        command: 'archive',
        jid: pn,
        key: 'archive',
        value: true,
      }),
      // Not a send, so verifying the phone is not a way forward.
      refusedWith({ reason: 'recipient-not-observed' }),
    );
    await assert.rejects(
      f.runtime.execute({
        command: 'mark-read',
        jid: pn,
        key: 'read',
        value: true,
      }),
      /observed conversation/,
    );
    assert.deepEqual(f.counts(), { lookups: 1, sends: 1, patches: 0 });
    // A later independently observed phone echo can establish the conversation.
    f.emit('messages.upsert', {
      type: 'append',
      messages: [
        {
          key: {
            remoteJid: pn,
            fromMe: true,
            id: (sent as { messageId: string }).messageId,
          },
          messageTimestamp: 10,
          message: { conversation: 'Example' },
        },
      ],
    });
    await f.runtime.execute({
      command: 'archive',
      jid: pn,
      key: 'archive',
      value: true,
    });
    assert.equal(f.counts().patches, 1);
  } finally {
    await f.runtime.close();
  }
});

test('missing, partial, ambiguous, alternate and negative SDK replies cannot authorize a first send', async () => {
  const f = fixture();
  try {
    const partial = 'missing-or-partial-response';
    const alternate = 'alternate-jid-not-accepted';
    const cases: [Parameters<typeof f.response>[0], string][] = [
      [undefined, partial],
      [[], partial],
      [[{ jid: pn }], partial],
      [[{ jid: pn, type: 'invalid' }], partial],
      [[{ jid: lid, type: 'in' }], alternate],
      [[{ jid: otherPn, type: 'in' }], alternate],
      [
        [
          { jid: pn, type: 'in' },
          { jid: pn, type: 'out' },
        ],
        partial,
      ],
      // An error inside the answer is not a "no".
      [[{ jid: pn, type: 'out', error: '429' }], 'sdk-query-failed'],
      // WhatsApp's own "no", which is still no proof here: see the guide of `resolve`.
      [[{ jid: pn, type: 'out' }], 'whatsapp-answered-out'],
      [[{ jid: otherPn, type: 'out' }], partial],
      [
        [
          { jid: pn, type: 'in' },
          { jid: otherPn, type: 'in' },
        ],
        partial,
      ],
    ];
    for (const [response, reason] of cases) {
      f.response([{ jid: pn, type: 'in' }]);
      await f.runtime.execute({ command: 'resolve', phone });
      f.response(response);
      const result = (await f.runtime.execute({
        command: 'resolve',
        phone,
      })) as { jid: string | null; status: string; reason: string };
      assert.equal(result.jid, null);
      assert.equal(result.status, 'unknown');
      assert.equal(result.reason, reason);
      await assert.rejects(
        f.runtime.execute({
          command: 'send',
          jid: pn,
          key: 'first-send',
          text: 'Example',
        }),
        /verification/,
      );
    }
    f.failLookup();
    assert.doesNotMatch(
      JSON.stringify(await f.runtime.execute({ command: 'resolve', phone })),
      /SDK_PRIVATE_SECRET/,
    );
    assert.equal(f.counts().sends, 0);
  } finally {
    await f.runtime.close();
  }
});

test('fresh inconclusive resolution invalidates old verification and conflicts block first contact', async () => {
  const f = fixture();
  try {
    await f.runtime.execute({ command: 'resolve', phone });
    f.response(undefined);
    await f.runtime.execute({ command: 'resolve', phone });
    await assert.rejects(
      f.runtime.execute({
        command: 'send',
        jid: pn,
        key: 'first-send',
        text: 'Example',
      }),
      refusedWith({
        reason: 'recipient-not-observed',
        next: 'resolve --phone +12025550101',
      }),
    );
    f.response([{ jid: pn, type: 'in' }]);
    f.emit('lid-mapping.update', { pn, lid });
    f.emit('lid-mapping.update', { pn: otherPn, lid });
    const result = (await f.runtime.execute({ command: 'resolve', phone })) as {
      jid: string | null;
      status: string;
    };
    assert.equal(result.status, 'unknown');
    assert.equal(result.jid, null);
    await assert.rejects(
      f.runtime.execute({
        command: 'send',
        jid: pn,
        key: 'first-send',
        text: 'Example',
      }),
      refusedWith({ reason: 'mapping-conflict', next: `contact --jid ${pn}` }),
    );
  } finally {
    await f.runtime.close();
  }
});

test('a refused send to an unobserved LID names no phone to verify', async () => {
  const f = fixture();
  try {
    await assert.rejects(
      f.runtime.execute({
        command: 'send',
        jid: lid,
        key: 'lid-send',
        text: 'Example',
      }),
      refusedWith({ reason: 'recipient-not-observed' }),
    );
  } finally {
    await f.runtime.close();
  }
});

test('verification survives restart; local queries work offline, network operations fail explicitly', async () => {
  const f = fixture();
  await f.runtime.execute({ command: 'resolve', phone });
  await f.runtime.close();
  const offline = createRuntime({ dataDir: f.directory, connect: false });
  try {
    const result = (await offline.execute({ command: 'contact', jid: pn })) as {
      source: string;
      historical: boolean;
      verification: { status: string };
    };
    assert.equal(result.verification.status, 'confirmed');
    assert.equal(result.source, 'local');
    assert.equal(result.historical, true);
    await assert.rejects(
      offline.execute({ command: 'resolve', phone }),
      /not open/,
    );
    await assert.rejects(
      offline.execute({
        command: 'send',
        jid: pn,
        key: 'first-send',
        text: 'Example',
      }),
      refusedWith({
        reason: 'connection-not-open',
        connection: 'offline',
        recovery: 'offline',
        next: 'status',
      }),
    );
  } finally {
    await offline.close();
  }
  const restored = fixture(f.directory);
  try {
    await restored.runtime.execute({
      command: 'send',
      jid: pn,
      key: 'first-send',
      text: 'Example',
    });
    assert.deepEqual(restored.counts(), { lookups: 0, sends: 1, patches: 0 });
  } finally {
    await restored.runtime.close();
  }
});

test('allowed recipient remains exact even when an alias is known and the PN is verified', async () => {
  const f = fixture(temporary(), lid);
  try {
    f.emit('lid-mapping.update', { pn, lid });
    await f.runtime.execute({ command: 'resolve', phone });
    await assert.rejects(
      f.runtime.execute({
        command: 'send',
        jid: pn,
        key: 'first-send',
        text: 'Example',
      }),
      /allowed recipient/,
    );
    assert.equal(f.counts().sends, 0);
  } finally {
    await f.runtime.close();
  }
});

test('repeated uncertain keys bypass resolution and validation without merging identities or receipts', async () => {
  const f = fixture();
  await f.runtime.execute({ command: 'resolve', phone });
  f.failSend();
  const send = {
    command: 'send' as const,
    jid: pn,
    key: 'first-send',
    text: 'Example',
  };
  const original = await f.runtime.execute(send);
  f.emit('lid-mapping.update', { pn, lid });
  f.emit('messages.update', [
    {
      key: {
        remoteJid: lid,
        fromMe: true,
        id: (original as { messageId: string }).messageId,
      },
      update: { status: proto.WebMessageInfo.Status.READ },
    },
  ]);
  f.response(undefined);
  await f.runtime.execute({ command: 'resolve', phone });
  assert.deepEqual(await f.runtime.execute(send), original);
  await assert.rejects(
    f.runtime.execute({ ...send, jid: lid }),
    /different arguments/,
  );
  await assert.rejects(
    f.runtime.execute({ ...send, text: 'Changed' }),
    /different arguments/,
  );
  assert.deepEqual(f.counts(), { lookups: 2, sends: 1, patches: 0 });
  await f.runtime.close();
  const offline = createRuntime({
    dataDir: f.directory,
    connect: false,
    allowedJid: otherPn,
  });
  try {
    assert.deepEqual(await offline.execute(send), original);
  } finally {
    await offline.close();
  }
});

test('file first contact also requires exact persisted verification and repeated keys ignore file changes', async () => {
  const f = fixture();
  const path = join(f.directory, 'fictional.txt');
  writeFileSync(path, 'Fictional attachment');
  const send = {
    command: 'send-file' as const,
    jid: pn,
    key: 'first-send',
    path,
    mime: 'text/plain',
    caption: '',
  };
  try {
    await assert.rejects(f.runtime.execute(send), /verification/);
    await f.runtime.execute({ command: 'resolve', phone });
    const original = await f.runtime.execute(send);
    writeFileSync(path, 'Changed');
    assert.deepEqual(await f.runtime.execute(send), original);
    assert.equal(await f.runtime.execute({ command: 'chat', jid: pn }), null);
    await assert.rejects(
      f.runtime.execute({ ...send, jid: lid }),
      /different arguments/,
    );
    assert.deepEqual(f.counts(), { lookups: 1, sends: 1, patches: 0 });
  } finally {
    await f.runtime.close();
  }
});

test('an SDK send return using another identity stays uncertain and creates no history under that alias', async () => {
  const f = fixture();
  try {
    await f.runtime.execute({ command: 'resolve', phone });
    f.returnJid(lid);
    const result = (await f.runtime.execute({
      command: 'send',
      jid: pn,
      key: 'first-send',
      text: 'Example',
    })) as { attempt: string };
    assert.equal(result.attempt, 'uncertain');
    assert.equal(await f.runtime.execute({ command: 'chat', jid: lid }), null);
    assert.deepEqual(
      await f.runtime.execute({
        command: 'messages',
        jid: lid,
        limit: 20,
        offset: 0,
      }),
      [],
    );
  } finally {
    await f.runtime.close();
  }
});

test('a Brazilian mobile resolves to the ninth-digit spelling WhatsApp returns for that exact query', async () => {
  const withNine = '+5561980000101';
  const withNineJid = '5561980000101@s.whatsapp.net';
  const legacyJid = '556180000101@s.whatsapp.net';
  const cases = [
    { phone: withNine, returned: legacyJid },
    { phone: '+556190000101', returned: '5561990000101@s.whatsapp.net' },
  ];
  for (const { phone: query, returned } of cases) {
    const events = new EventEmitter();
    const queried = `${query.slice(1)}@s.whatsapp.net`;
    // An earlier exact confirmation of the queried spelling goes stale below.
    let response: Said[] = [{ jid: queried, type: 'in' }];
    const sent: string[] = [];
    const fake = {
      ev: events,
      ws: { isClosed: true },
      end: async () => {
        events.emit('connection.update', { connection: 'close' });
      },
      executeUSyncQuery: async (asked: USyncQuery) => {
        if (asked.protocols[0]?.name === 'lid') return undefined;
        assert.equal(askedPhone(asked), query);
        return phoneAnswer(asked, response);
      },
      sendMessage: async (
        jid: string,
        _content: unknown,
        options: { messageId: string },
      ) => {
        sent.push(jid);
        return {
          key: { remoteJid: jid, fromMe: true, id: options.messageId },
          messageTimestamp: 10,
          message: { conversation: 'Fictional first contact' },
        };
      },
    };
    const runtime = createRuntime(
      { dataDir: temporary(), connect: true },
      () => fake as unknown as WASocket,
    );
    runtime.start();
    events.emit('connection.update', { connection: 'open' });
    try {
      await runtime.execute({ command: 'resolve', phone: query });
      response = [{ jid: returned, type: 'in' }];
      const result = (await runtime.execute({
        command: 'resolve',
        phone: query,
      })) as { jid: string | null; status: string; reason: string };
      assert.equal(result.status, 'confirmed');
      assert.equal(result.reason, 'whatsapp-confirmed-brazil-ninth-digit');
      assert.equal(result.jid, returned);
      // The queried spelling is revoked; only WhatsApp's JID authorizes.
      await assert.rejects(
        runtime.execute({
          command: 'send',
          jid: queried,
          key: 'queried-spelling',
          text: 'Example',
        }),
        /verification/,
      );
      await runtime.execute({
        command: 'send',
        jid: returned,
        key: 'first-send',
        text: 'Example',
      });
      assert.deepEqual(sent, [returned]);
      // The spelling that is no account can come beside the one that is, in any order.
      const spellings: Said[] = [
        { jid: queried, type: 'out' },
        { jid: returned, type: 'in' },
      ];
      for (const both of [spellings, spellings.toReversed()]) {
        response = both;
        const { status, jid } = (await runtime.execute({
          command: 'resolve',
          phone: query,
        })) as { jid: string | null; status: string };
        assert.deepEqual([status, jid], ['confirmed', returned]);
      }
      // A later lookup without an affirmative match revokes it under either spelling.
      const cases: [Said[], string][] = [
        [[], 'missing-or-partial-response'],
        [[{ jid: returned, type: 'out' }], 'whatsapp-answered-out'],
        [
          [
            { jid: queried, type: 'out' },
            { jid: returned, type: 'out' },
          ],
          'whatsapp-answered-out',
        ],
      ];
      for (const [inconclusive, reason] of cases) {
        response = [{ jid: returned, type: 'in' }];
        await runtime.execute({ command: 'resolve', phone: query });
        response = inconclusive;
        const revoked = (await runtime.execute({
          command: 'resolve',
          phone: query,
        })) as { jid: string | null; status: string; reason: string };
        assert.equal(revoked.jid, null);
        assert.equal(revoked.status, 'unknown');
        assert.equal(revoked.reason, reason);
        await assert.rejects(
          runtime.execute({
            command: 'send',
            jid: returned,
            key: 'after-revoke',
            text: 'Example',
          }),
          /observed conversation|verification/,
        );
      }
    } finally {
      await runtime.close();
    }
  }
  assert.equal(sameBrazilMobile(withNine, legacyJid), true);
  assert.equal(sameBrazilMobile(withNine, withNineJid), true);
  // Landlines, other DDDs, other digits and non-Brazilian numbers never match.
  assert.equal(
    sameBrazilMobile('+556130000101', '5561930000101@s.whatsapp.net'),
    false,
  );
  assert.equal(
    sameBrazilMobile(withNine, '556280000101@s.whatsapp.net'),
    false,
  );
  assert.equal(
    sameBrazilMobile(withNine, '556180000102@s.whatsapp.net'),
    false,
  );
  assert.equal(sameBrazilMobile(withNine, '556180000101@lid'), false);
  assert.equal(
    sameBrazilMobile('+12025550101', '1202555010@s.whatsapp.net'),
    false,
  );
});
