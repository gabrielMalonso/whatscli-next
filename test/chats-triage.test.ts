import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { chatKind, isLid, isPn } from '../src/identity.js';
import { parseCommand } from '../src/protocol.js';
import type { ChatFilters } from '../src/protocol.js';
import { formatResponse } from '../src/response.js';
import { isLastMessage } from '../src/store-classify.js';
import { decodeMessage } from '../src/store-codec.js';
import { Store } from '../src/store.js';
import { publicResponse } from './fixtures/responses.js';
import { runCli } from './helpers.js';

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'chats-triage-'));

// Fictional identities only.
const pnJoao = '12025550101@s.whatsapp.net';
const lidJoao = '123450001@lid';
const lidConflict = '123450002@lid';
const pnBea = '12025550102@s.whatsapp.net';
const pnOther = '12025550103@s.whatsapp.net';
const lidNoName = '123450003@lid';
const group = '120363000000000001@g.us';
const status = 'status@broadcast';
const newsletter = '120363000000000002@newsletter';

const incoming = (
  jid: string,
  id: string,
  timestamp: number,
  fromMe = false,
): WAMessage => ({
  key: { remoteJid: jid, id, fromMe },
  messageTimestamp: timestamp,
  message: { conversation: `FICTIONAL_BODY_${id}` },
});

function seed(store: Store): void {
  const chats: [string, number, string?][] = [
    [status, 600],
    [lidNoName, 500],
    [group, 450, 'Fictional group'],
    [lidJoao, 400],
    [lidConflict, 350],
    [pnJoao, 300],
    [newsletter, 100],
  ];
  for (const [id, conversationTimestamp, name] of chats)
    store.observeChat({
      id,
      unreadCount: 1,
      conversationTimestamp,
      ...(name ? { name } : {}),
    });
  // João: the account's own name on the PN record, a push name on the LID record, known mapping.
  store.observeContact({ id: pnJoao, name: 'João Example' }, 'contacts.upsert');
  store.observeContact({ id: lidJoao, notify: 'Joãozinho' }, 'contacts.update');
  store.observeMapping(pnJoao, lidJoao, 'lid-mapping.update', 100);
  // Contradictory evidence: this LID has two PNs, so neither name nor phone transfers.
  store.observeContact(
    { id: lidConflict, notify: 'Bea Example' },
    'contacts.update',
  );
  store.observeContact({ id: pnBea, name: 'Beatriz Other' }, 'contacts.upsert');
  store.observeMapping(pnBea, lidConflict, 'lid-mapping.update', 100);
  store.observeMapping(pnOther, lidConflict, 'message-key', 200);
  store.observeMessage(incoming(lidJoao, 'in-1', 390));
  store.observeMessage(incoming(lidJoao, 'out-1', 400, true));
  const deleted = incoming(pnJoao, 'del-1', 300);
  store.observeMessage(deleted);
  store.deleteMessages({ keys: [deleted.key] });
}

type Row = Record<string, unknown> & { jid: string };

test('chats --kind filters by exact JID server before paging; the default still lists every kind', () => {
  const store = new Store(temporary());
  try {
    seed(store);
    const jids = (rows: unknown[]) => rows.map((row) => (row as Row).jid);
    assert.deepEqual(jids(store.chats()), [
      status,
      lidNoName,
      group,
      // João's PN chat is the same person: one row, named by the LID.
      lidJoao,
      lidConflict,
      newsletter,
    ]);
    // Without --include, rows are unchanged.
    for (const row of store.chats() as Row[]) {
      assert.equal('contact' in row, false);
      assert.equal('lastMessage' in row, false);
    }
    assert.deepEqual(jids(store.chats(100, 0, { kinds: ['direct'] })), [
      lidNoName,
      lidJoao,
      lidConflict,
    ]);
    // Pagination counts only matching rows: status and the group no longer occupy page slots.
    assert.deepEqual(jids(store.chats(2, 1, { kinds: ['direct'] })), [
      lidJoao,
      lidConflict,
    ]);
    assert.deepEqual(
      jids(store.chats(100, 0, { kinds: ['group', 'broadcast'] })),
      [status, group],
    );
    assert.deepEqual(jids(store.chats(100, 0, { kinds: ['other'] })), [
      newsletter,
    ]);
    // Kind combines with state filters.
    assert.deepEqual(
      jids(store.chats(100, 0, { unread: true, kinds: ['direct'] })),
      [lidNoName, lidJoao, lidConflict],
    );
  } finally {
    store.close();
  }
});

test('chats --include contact gives observed labels with provenance; phone never comes from LID digits', () => {
  const store = new Store(temporary());
  try {
    seed(store);
    const rows = new Map(
      (store.chats(100, 0, {}, ['contact']) as Row[]).map((row) => [
        row.jid,
        row.contact,
      ]),
    );
    assert.deepEqual(rows.get(lidNoName), {
      phone: null,
      mapping: 'unknown',
      labels: [],
    });
    const joao = rows.get(lidJoao) as {
      phone: string;
      mapping: string;
      labels: Record<string, unknown>[];
    };
    assert.equal(joao.phone, '+12025550101');
    assert.equal(joao.mapping, 'known');
    assert.deepEqual(
      joao.labels.map(({ field, value, jid, source }) => ({
        field,
        value,
        jid,
        source,
      })),
      [
        {
          field: 'name',
          value: 'João Example',
          jid: pnJoao,
          source: 'contacts.upsert',
        },
        {
          field: 'notify',
          value: 'Joãozinho',
          jid: lidJoao,
          source: 'contacts.update',
        },
      ],
    );
    assert.ok(
      joao.labels.every((label) => typeof label.observedAt === 'number'),
    );
    // The PN gets the same labels, but the person has one row.
    assert.equal(rows.has(pnJoao), false);
    assert.deepEqual(
      store.contactSummary(pnJoao)?.labels.map((label) => label.jid),
      [pnJoao, lidJoao],
    );
    // Conflict: only the exact LID's own label, and no phone.
    assert.deepEqual(
      {
        ...(rows.get(lidConflict) as Record<string, unknown>),
        labels: (
          rows.get(lidConflict) as { labels: { value: string }[] }
        ).labels.map((label) => label.value),
      },
      { phone: null, mapping: 'conflict', labels: ['Bea Example'] },
    );
    for (const jid of [group, status, newsletter])
      assert.equal(rows.get(jid), null);
    assert.doesNotMatch(
      JSON.stringify(
        [...rows.values()].map(
          (row) => (row as { phone?: unknown } | null)?.phone,
        ),
      ),
      /12345000/,
    );
  } finally {
    store.close();
  }
});

test('chats --include last-message is the first messages row without text, including own and deleted rows', () => {
  const store = new Store(temporary());
  try {
    seed(store);
    const deleted = incoming(pnOther, 'del-2', 200);
    store.observeMessage(deleted);
    store.deleteMessages({ keys: [deleted.key] });
    const rows = store.chats(100, 0, { kinds: ['direct'] }, [
      'last-message',
    ]) as Row[];
    const last = new Map(rows.map((row) => [row.jid, row.lastMessage]));
    assert.deepEqual(last.get(lidJoao), {
      id: 'out-1',
      fromMe: true,
      timestamp: 400,
      contentType: 'conversation',
    });
    assert.equal(
      (last.get(lidJoao) as { id: string }).id,
      store.messageView(store.messages(lidJoao, 1)[0]!).id,
    );
    // A deleted row has no readable content type.
    assert.deepEqual(last.get(pnOther), {
      id: 'del-2',
      fromMe: false,
      timestamp: 200,
      contentType: null,
    });
    // Either JID of a proven person answers with the conversation's last message.
    assert.equal(last.has(pnJoao), false);
    assert.deepEqual(store.lastMessage(pnJoao), last.get(lidJoao));
    assert.equal(last.get(lidNoName), null);
    assert.doesNotMatch(JSON.stringify(rows), /FICTIONAL_BODY/);
  } finally {
    store.close();
  }
});

test('contacts lookup matches observed labels and known phone digits only, with explicit provenance', () => {
  const store = new Store(temporary());
  try {
    seed(store);
    const search = (query: string, limit?: number, offset?: number) =>
      store.contactSearch(query, limit, offset);
    // Accent- and case-insensitive; the known LID alias inherits the PN label.
    const joao = search('JOAO');
    assert.deepEqual(
      joao.map(({ jid, observedChat, matchedFields }) => ({
        jid,
        observedChat,
        matchedFields,
      })),
      [{ jid: lidJoao, observedChat: true, matchedFields: ['name', 'notify'] }],
    );
    assert.deepEqual(joao[0]?.joined, {
      jid: lidJoao,
      jids: [lidJoao, pnJoao],
    });
    assert.deepEqual(joao[0]?.contact, store.contactSummary(lidJoao));
    assert.deepEqual(
      search('joao', 1, 1).map((row) => row.jid),
      [],
    );
    // The conflicting LID does not inherit "Beatriz Other"; the PN without a chat sorts last.
    assert.deepEqual(
      search('bea').map(({ jid, observedChat, matchedFields }) => ({
        jid,
        observedChat,
        matchedFields,
      })),
      [
        { jid: lidConflict, observedChat: true, matchedFields: ['notify'] },
        { jid: pnBea, observedChat: false, matchedFields: ['name'] },
      ],
    );
    assert.deepEqual(
      search('Beatriz').map((row) => row.jid),
      [pnBea],
    );
    // Phone digits reach a LID only through a known mapping.
    assert.deepEqual(
      search('+1 202 555-0101').map(({ jid, matchedFields }) => [
        jid,
        matchedFields,
      ]),
      [[lidJoao, ['phone']]],
    );
    assert.deepEqual(
      search('5550102').map((row) => row.jid),
      [pnBea],
    );
    assert.deepEqual(
      search('5550103').map((row) => row.jid),
      [pnOther],
    );
    // LID digits are never a phone number, and LIDs without labels never match.
    assert.deepEqual(search('123450003'), []);
    assert.deepEqual(search('12345'), []);
    // Group subjects are chat names, not contact labels.
    assert.deepEqual(search('Fictional group'), []);
  } finally {
    store.close();
  }
});

test('socket validation of kinds, include and contacts queries', () => {
  assert.deepEqual(
    parseCommand({
      command: 'chats',
      kinds: ['group', 'direct'],
      include: ['last-message', 'contact'],
    }),
    {
      command: 'chats',
      limit: 100,
      offset: 0,
      kinds: ['direct', 'group'],
      include: ['contact', 'last-message'],
    },
  );
  for (const value of [
    { kinds: [] },
    { kinds: ['direct', 'direct'] },
    { kinds: ['person'] },
    { kinds: 'direct' },
    { include: ['text'] },
  ])
    assert.throws(() => parseCommand({ command: 'chats', ...value }), {
      code: 'INVALID_ARGUMENT',
    });
  assert.deepEqual(parseCommand({ command: 'contacts', query: ' Ana ' }), {
    command: 'contacts',
    query: 'Ana',
    limit: 20,
    offset: 0,
  });
  for (const query of [undefined, '', ' a ', 7])
    assert.throws(() => parseCommand({ command: 'contacts', query }), {
      code: 'INVALID_ARGUMENT',
    });
  assert.throws(
    () => parseCommand({ command: 'contacts', query: 'Ana', limit: 101 }),
    { code: 'INVALID_ARGUMENT' },
  );
});

test('compact enrichment drops label times and own-JID label jids, never provenance or null meanings', () => {
  const store = new Store(temporary());
  try {
    seed(store);
    const rows = store.chats(100, 0, {}, ['contact', 'last-message']);
    const full = publicResponse(rows);
    const compact = formatResponse('chats', full).data as Row[];
    const byJid = new Map(compact.map((row) => [row.jid, row]));
    assert.deepEqual(
      (byJid.get(lidJoao)?.contact as Record<string, unknown>).labels,
      [
        {
          field: 'name',
          value: 'João Example',
          jid: pnJoao,
        },
        { field: 'notify', value: 'Joãozinho' },
      ],
    );
    assert.equal(byJid.get(group)?.contact, null);
    assert.equal(byJid.get(lidNoName)?.lastMessage, null);
    assert.deepEqual(byJid.get(lidNoName)?.contact, {
      phone: null,
      mapping: 'unknown',
      labels: [],
    });
    const results = store.contactSearch('joao');
    const contacts = formatResponse('contacts', publicResponse(results))
      .data as {
      jid: string;
      contact: { labels: Record<string, unknown>[] };
    }[];
    assert.deepEqual(
      contacts.map((row) =>
        row.contact.labels.map((label) => label.jid ?? row.jid),
      ),
      results.map((row) => row.contact!.labels.map((label) => label.jid)),
    );
    assert.ok(
      contacts.every((row) =>
        row.contact.labels.every((label) => !('observedAt' in label)),
      ),
    );
  } finally {
    store.close();
  }
});

const cli = async (directory: string, ...args: string[]) =>
  (await runCli(directory, args)).result;

test('offline CLI triage: kind, include and contacts lookup through the daemon', async (t) => {
  const directory = temporary();
  const store = new Store(directory);
  seed(store);
  store.close();
  t.after(async () => {
    await cli(directory, 'stop');
  });
  assert.equal((await cli(directory, 'start', '--offline')).ok, true);
  const page = await cli(
    directory,
    'chats',
    '--unread',
    'true',
    '--kind',
    'direct',
    '--include',
    'contact,last-message',
    '--limit',
    '2',
  );
  assert.equal(page.ok, true);
  assert.equal('source' in page, false);
  const rows = page.data as Row[];
  assert.deepEqual(
    rows.map((row) => row.jid),
    [lidNoName, lidJoao],
  );
  assert.deepEqual(rows[1]?.lastMessage, {
    id: 'out-1',
    fromMe: true,
    timestamp: 400,
  });
  assert.equal((rows[1]?.contact as { phone: string }).phone, '+12025550101');
  assert.deepEqual(
    ((await cli(directory, 'chats', '--kind', 'all')).data as Row[]).length,
    6,
  );
  const lookup = await cli(directory, 'contacts', '--query', 'joão');
  assert.equal(lookup.ok, true);
  assert.deepEqual(
    (lookup.data as Row[]).map((row) => row.jid),
    [lidJoao],
  );
  for (const args of [
    ['chats', '--kind', 'direct,person'],
    ['chats', '--kind', 'direct,direct'],
    ['chats', '--include', 'text'],
    ['contacts'],
    ['contacts', '--query', 'x'],
    ['contacts', '--query', 'joao', '--jid', pnJoao],
  ]) {
    const result = await cli(directory, ...args);
    assert.equal(result.ok, false, args.join(' '));
    assert.equal(result.code, 'INVALID_ARGUMENT', args.join(' '));
  }
  const help = (await cli(directory, 'help')).data as {
    commands: Record<string, string>;
  };
  assert.match(help.commands.contacts!, /never addressing or authorization/);
  assert.match(help.commands.chats!, /--kind/);
});

test('lastMessage skips own reactions, protocol rows and stubs; own deletions keep their author', () => {
  const store = new Store(temporary());
  try {
    seed(store);
    store.observeMessage(incoming(lidJoao, 'in-2', 500));
    // The account reacts and changes disappearing messages: neither answers.
    store.observeMessage({
      key: { remoteJid: lidJoao, id: 'react-1', fromMe: true },
      messageTimestamp: 510,
      message: {
        reactionMessage: {
          key: { remoteJid: lidJoao, id: 'in-2', fromMe: false },
          text: '👍',
        },
      },
    });
    store.observeMessage({
      key: { remoteJid: lidJoao, id: 'proto-1', fromMe: true },
      messageTimestamp: 520,
      message: {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.EPHEMERAL_SETTING,
          ephemeralExpiration: 86400,
        },
      },
    });
    store.observeMessage({
      key: { remoteJid: lidJoao, id: 'stub-1', fromMe: true },
      messageTimestamp: 530,
      messageStubType: proto.WebMessageInfo.StubType.E2E_ENCRYPTED,
    });
    const last = () =>
      new Map(
        (
          store.chats(100, 0, { kinds: ['direct'] }, ['last-message']) as Row[]
        ).map((row) => [row.jid, row.lastMessage]),
      ).get(lidJoao);
    assert.deepEqual(last(), {
      id: 'in-2',
      fromMe: false,
      timestamp: 500,
      contentType: 'conversation',
    });
    assert.deepEqual(store.lastMessage(lidJoao), last());
    // An own reply that is later deleted is still the account's message.
    const reply = incoming(lidJoao, 'out-2', 540, true);
    store.observeMessage(reply);
    store.deleteMessages({ keys: [reply.key] });
    assert.deepEqual(store.lastMessage(lidJoao), {
      id: 'out-2',
      fromMe: true,
      timestamp: 540,
      contentType: null,
    });
  } finally {
    store.close();
  }
});

test('chats --include last-message-text adds how the text begins, or why there is none', () => {
  const store = new Store(temporary());
  try {
    seed(store);
    let at = 1000;
    /** The row's last message once this content arrives in the group. */
    const last = (content: proto.IMessage, id = `text-${at}`) => {
      store.observeMessage({
        key: {
          remoteJid: group,
          id,
          fromMe: false,
          participant: pnOther,
        },
        messageTimestamp: at++,
        message: content,
      });
      const [row] = store.chats(1, 0, { kinds: ['group'] }, [
        'last-message-text',
      ]) as Row[];
      const full = row!.lastMessage as Record<string, unknown>;
      const [stored] = store.messageViews(store.messages(group, 1));
      // The same fields as the row of `messages`.
      assert.deepEqual(
        [full.id, full.contentType, full.deletion, full.media],
        [stored!.id, stored!.contentType, stored!.deletion, stored!.media],
      );
      return full;
    };
    const compact = (maxText?: number) =>
      (
        formatResponse(
          'chats',
          publicResponse(
            store.chats(1, 0, { kinds: ['group'] }, ['last-message-text']),
          ),
          { maxText },
        ).data as Row[]
      )[0]!.lastMessage;

    const whole = last({ conversation: 'a'.repeat(160) });
    assert.equal(whole.text, 'a'.repeat(160));
    assert.equal('textTruncated' in whole, false);
    // The family is seven code points: all of it, or none of it.
    const family = '👨‍👩‍👧‍👦';
    const cut = last({ conversation: 'a'.repeat(155) + family + ' end' });
    assert.equal(cut.text, 'a'.repeat(155));
    assert.equal(cut.textTruncated, true);
    assert.equal(
      last({ conversation: 'a'.repeat(153) + family + ' end' }).text,
      'a'.repeat(153) + family,
    );
    // One character without an end does not leave the text empty, nor whole.
    assert.equal(
      [...String(last({ conversation: 'e' + '\u0301'.repeat(400) }).text)]
        .length,
      160,
    );

    const mention = last(
      {
        extendedTextMessage: {
          text: '@12025550101 hello',
          contextInfo: { mentionedJid: [pnJoao] },
        },
      },
      'mention',
    );
    assert.deepEqual(mention.mentions, [pnJoao]);
    assert.deepEqual(compact(5), {
      id: 'mention',
      fromMe: false,
      timestamp: at - 1,
      text: '@1202',
      textTruncated: true,
      mentions: [pnJoao],
    });

    const image = { mimetype: 'image/jpeg', caption: 'A caption' };
    assert.equal(last({ imageMessage: image }).text, 'A caption');
    const bare = last({ imageMessage: { mimetype: 'image/jpeg' } });
    assert.deepEqual([bare.text, bare.contentType], [null, 'imageMessage']);
    // Some senders write an empty caption: there is no text to show.
    const blank = { mimetype: 'image/jpeg', caption: '' };
    assert.equal(last({ imageMessage: blank }).text, null);
    const once = last({
      viewOnceMessageV2: { message: { imageMessage: image } },
    });
    assert.equal(once.text, null);
    assert.equal((once.media as Row).viewOnce, true);
    assert.doesNotMatch(JSON.stringify(once), /caption/);
    const other = last({ locationMessage: { degreesLatitude: 1 } });
    assert.deepEqual(
      [other.text, other.contentType],
      [null, 'locationMessage'],
    );

    last({ conversation: 'before' }, 'edited');
    const edited = last(
      {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
          key: {
            remoteJid: group,
            id: 'edited',
            fromMe: false,
            participant: pnOther,
          },
          editedMessage: { conversation: 'after' },
          timestampMs: at * 1000,
        },
      },
      'edit-envelope',
    );
    assert.equal(edited.text, 'after');

    last({ conversation: 'PRIVATE_DELETED' }, 'gone');
    store.deleteMessages({
      keys: [
        {
          remoteJid: group,
          id: 'gone',
          fromMe: false,
          participant: pnOther,
        },
      ],
    });
    const [row] = store.chats(1, 0, { kinds: ['group'] }, [
      'last-message',
      'last-message-text',
    ]) as Row[];
    const gone = row!.lastMessage as Record<string, unknown>;
    assert.deepEqual(
      [gone.id, gone.text, gone.contentType],
      ['gone', null, null],
    );
    assert.ok((gone.deletion as Row).source);
    assert.doesNotMatch(JSON.stringify(row), /PRIVATE_DELETED/);
    // Asking for the text changes no state.
    assert.equal(row!.unread, true);
  } finally {
    store.close();
  }
});

test('direct kind is only an exact PN or LID; device-suffixed and malformed ids are other', () => {
  assert.equal(chatKind(pnJoao), 'direct');
  assert.equal(chatKind(lidJoao), 'direct');
  for (const jid of [
    '12025550101:3@s.whatsapp.net',
    '0@s.whatsapp.net',
    '0123@lid',
    newsletter,
  ])
    assert.equal(chatKind(jid), 'other', jid);
  assert.equal(chatKind(status), 'broadcast');
  const store = new Store(temporary());
  try {
    store.observeChat({ id: '12025550101:3@s.whatsapp.net', unreadCount: 1 });
    store.observeChat({ id: pnJoao, unreadCount: 1 });
    assert.deepEqual(
      (store.chats(100, 0, { kinds: ['direct'] }, ['contact']) as Row[]).map(
        (row) => row.jid,
      ),
      [pnJoao],
    );
    assert.deepEqual(
      (store.chats(100, 0, { kinds: ['other'] }, ['contact']) as Row[]).map(
        (row) => [row.jid, row.contact],
      ),
      [['12025550101:3@s.whatsapp.net', null]],
    );
  } finally {
    store.close();
  }
});

test('SQL contact lookup equals a brute-force oracle over summaries, including conflicts and paging', () => {
  const store = new Store(temporary());
  const names = ['Ana Exâmple', 'ANDRÉ Sample', 'Bea', 'Joana', 'Zé'];
  try {
    store.transaction(() => {
      for (let i = 0; i < 120; i++) {
        const pn = `120255${String(10000 + i)}@s.whatsapp.net`;
        const lid = `${700000 + i}@lid`;
        // Known pairs, unknown endpoints, and conflicts in both directions.
        if (i % 5 !== 4) store.observeMapping(pn, lid, 'lid-mapping.update', i);
        if (i % 7 === 0)
          store.observeMapping(pn, `${800000 + i}@lid`, 'message-key', i);
        if (i % 11 === 0)
          store.observeMapping(
            `120255${String(20000 + i)}@s.whatsapp.net`,
            lid,
            'contacts.update',
            i,
          );
        if (i % 2 === 0)
          store.observeContact(
            { id: pn, name: `${names[i % names.length]} ${i}` },
            'contacts.upsert',
          );
        if (i % 3 === 0)
          store.observeContact(
            { id: lid, notify: names[(i + 2) % names.length]! },
            'contacts.update',
          );
        if (i % 4 === 0)
          store.observeChat({
            id: i % 8 ? lid : pn,
            ...(i % 12 ? { conversationTimestamp: 1000 + (i % 9) } : {}),
          });
      }
      // Stored ids that are not exact PNs (too short, device-suffixed) share
      // the digits of canonical PNs but are never results; pages stay full.
      for (const id of [
        '1202551@s.whatsapp.net',
        '12025510001:2@s.whatsapp.net',
      ])
        store.observeChat({ id, conversationTimestamp: 2000 });
    });
    const fold = (value: string) =>
      value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
    const jids = new Set<string>();
    for (const sql of [
      "SELECT id AS jid FROM values_store WHERE category='contact'",
      'SELECT pn AS jid FROM identity_mappings',
      'SELECT lid AS jid FROM identity_mappings',
      'SELECT jid FROM chats',
    ])
      for (const row of store.db.prepare(sql).all()) jids.add(String(row.jid));
    const activity = new Map(
      store.db
        .prepare('SELECT jid,activity_timestamp FROM chats')
        .all()
        .map((row) => [String(row.jid), Number(row.activity_timestamp) || 0]),
    );
    // A proven pair is one candidate. No message is stored here, so the LID
    // names it only when just that half has a chat.
    const pairOf = (jid: string) => {
      const { status, pn, lid } = store.contactView(jid).mapping;
      return status === 'known' ? { pn: pn!, lid: lid! } : null;
    };
    const candidates = new Map<string, { observed: boolean; at: number }>();
    for (const jid of jids) {
      const pair = isPn(jid) || isLid(jid) ? pairOf(jid) : null;
      const halves = pair ? [pair.pn, pair.lid] : [jid];
      const name =
        pair && activity.has(pair.lid) && !activity.has(pair.pn)
          ? pair.lid
          : halves[0]!;
      candidates.set(name, {
        observed: halves.some((half) => activity.has(half)),
        at: Math.max(...halves.map((half) => activity.get(half) ?? 0)),
      });
    }
    assert.ok(candidates.size < jids.size);
    const oracle = (query: string) => {
      const text = fold(query.trim());
      const digits = /^\+?[\d\s().-]+$/.test(query.trim())
        ? query.replace(/\D/g, '')
        : '';
      return [...candidates.keys()]
        .flatMap((jid) => {
          const contact = store.contactSummary(jid);
          if (!contact) return [];
          const matched =
            contact.labels.some((label) => fold(label.value).includes(text)) ||
            (digits.length >= 3 && !!contact.phone?.slice(1).includes(digits));
          return matched ? [jid] : [];
        })
        .sort((a, b) => {
          const x = candidates.get(a)!;
          const y = candidates.get(b)!;
          return (
            Number(y.observed) - Number(x.observed) ||
            y.at - x.at ||
            (a < b ? -1 : a > b ? 1 : 0)
          );
        });
    };
    for (const query of [
      'an',
      'andre',
      'exa',
      'Zé',
      'bea 1',
      '2025510',
      '1202551',
      '+1 202 551 0003',
      // LID digits alone never match, even though 700001@lid exists.
      '700001',
      '20020',
      'no match here',
    ]) {
      const expected = oracle(query);
      const actual = store.contactSearch(query, 100).map((row) => row.jid);
      assert.deepEqual(actual, expected.slice(0, 100), query);
      assert.deepEqual(
        store.contactSearch(query, 7, 5).map((row) => row.jid),
        expected.slice(5, 12),
        query,
      );
      for (const row of store.contactSearch(query, 100))
        assert.ok(row.matchedFields.length > 0, `${query} ${row.jid}`);
    }
  } finally {
    store.close();
  }
});

test('--with-messages lists what lastMessage names, in full pages, and changes nothing else', () => {
  const store = new Store(temporary());
  const text = (jid: string, id: string, at: number, fromMe = false) =>
    store.observeMessage(incoming(jid, id, at, fromMe));
  try {
    seed(store);
    const talked = (limit = 100, offset = 0) =>
      store
        .chats(limit, offset, { withMessages: true })
        .map((chat) => chat.jid);
    store.db.exec(
      'DELETE FROM messages; DELETE FROM message_text; DELETE FROM message_deletions; DELETE FROM message_arrivals',
    );
    assert.deepEqual(talked(), []);
    // Only a reaction, a system notice or a status post: not listed.
    store.observeMessage({
      key: { remoteJid: lidNoName, id: 'reaction', fromMe: true },
      messageTimestamp: 10,
      message: {
        reactionMessage: { key: { remoteJid: lidNoName, id: 'x' }, text: '👍' },
      },
    });
    store.observeMessage({
      key: { remoteJid: newsletter, id: 'stub', fromMe: false },
      messageTimestamp: 10,
      messageStubType: proto.WebMessageInfo.StubType.GROUP_CREATE,
    });
    text(status, 'post', 10);
    assert.deepEqual(talked(), []);
    text(group, 'theirs', 10);
    text(lidConflict, 'mine', 10, true);
    // Under the PN of a person the LID half may name.
    text(pnJoao, 'moved', 10);
    const all = store.chats(100, 0, {}, ['last-message']);
    const expected = all
      .filter((chat) => chat.lastMessage && chat.jid !== status)
      .map((chat) => chat.jid);
    assert.equal(expected.length, 3);
    assert.deepEqual(talked(), expected);
    assert.deepEqual([...talked(2), ...talked(2, 2)], expected);
    // A cleared chat keeps its deleted messages here, and so stays listed.
    store.deleteMessages({ jid: group, all: true });
    assert.ok(store.lastMessage(group));
    assert.ok(talked().includes(group));
  } finally {
    store.close();
  }
  assert.throws(
    () => parseCommand({ command: 'chats', withMessages: 'true' }),
    /withMessages must be boolean/,
  );
});

test('--with-messages reads the messages of the chats up to its page, and no more', () => {
  const store = new Store(temporary());
  let read = 0;
  store.db.function('last_message', { deterministic: true }, (value) => {
    read++;
    return Number(isLastMessage(decodeMessage(String(value))));
  });
  const jids = Array.from({ length: 40 }, (_, i) => `${800000 + i}@lid`);
  const number = '12025550140@s.whatsapp.net';
  const list = (limit: number, offset = 0, filters: ChatFilters = {}) => {
    read = 0;
    return store
      .chats(limit, offset, { ...filters, withMessages: true })
      .map((chat) => chat.jid);
  };
  const stub = (jid: string) =>
    store.observeMessage({
      key: { remoteJid: jid, id: 'stub', fromMe: false },
      messageTimestamp: 10,
      messageStubType: proto.WebMessageInfo.StubType.GROUP_CREATE,
    });
  try {
    // Every chat has the same time, so only the JID orders them.
    for (const [i, id] of jids.entries()) {
      store.observeChat({
        id,
        conversationTimestamp: 100,
        archived: i % 2 === 0,
        unreadCount: i % 3,
      });
      if (i < 30) store.observeMessage(incoming(id, 'text', 10));
      else stub(id);
    }
    // The last person wrote only under the number, which has no chat here.
    store.observeMapping(number, jids[39]!, 'lid-mapping.update');
    store.observeMessage(incoming(number, 'moved', 10));
    store.db.prepare('DELETE FROM chats WHERE jid=?').run(number);
    const expected = [...jids.slice(0, 30), jids[39]!];

    assert.deepEqual(list(5), expected.slice(0, 5));
    assert.equal(read, 5);
    // With nothing written since, a page goes on from where the last one ended.
    assert.deepEqual(list(5, 10), expected.slice(10, 15));
    assert.equal(read, 10);
    assert.deepEqual(list(5, 28), expected.slice(28));
    assert.equal(read, 26);
    assert.deepEqual(list(5, 31), []);
    assert.deepEqual(
      list(100, 0, { archived: true, unread: false }),
      expected.filter((_, i) => i < 30 && i % 6 === 0),
    );
    assert.equal(read, 7);
    assert.deepEqual(list(100, 0, { kinds: ['group'] }), []);
    assert.equal(read, 0);

    // The pins are few: only their messages are read, and their order is theirs.
    assert.deepEqual(list(100, 0, { pinned: true }), []);
    for (const [at, i] of [35, 1, 3, 39].entries())
      store.chatPins.changed(jids[i]!, true, at + 1, at + 1);
    assert.deepEqual(
      list(2, 0, { pinned: true }),
      [39, 3].map((i) => jids[i]),
    );
    assert.equal(read, 5);
    assert.deepEqual(list(2, 2, { pinned: true }), [jids[1]]);
  } finally {
    store.close();
  }
});
