/**
 * Writes the shape (field names and types, no values) of the CLI's responses, which the
 * fictional server must match. Run it when the CLI changes them:
 *
 *   node scripts/cli-shapes.mjs [checkout]   # this repository, after `pnpm build` in apps/tui
 *
 * It only imports the terminal interface's demo and the CLI's response fixtures: no runtime, socket or database.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cli = resolve(
  process.argv[2] ?? fileURLToPath(new URL('../../..', import.meta.url)),
);
const load = (path) =>
  import(pathToFileURL(`${cli}/apps/tui/dist/${path}.js`).href);
const { demoCall, marina, group, helenaLid } = await load(
  'apps/tui/test/fixtures/tui-demo',
);
const { responseFixtures } = await load('test/fixtures/responses');

/** Merges examples: every type seen, and each field as required only if always there. */
function shape(values) {
  const objects = values.filter(
    (value) => value && typeof value === 'object' && !Array.isArray(value),
  );
  const lists = values.filter(Array.isArray);
  const types = values.map((value) =>
    value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value,
  );
  const result = { types: [...new Set(types)].sort() };
  if (objects.length) {
    result.fields = {};
    for (const name of [...new Set(objects.flatMap(Object.keys))].sort()) {
      const having = objects.filter((value) => value[name] !== undefined);
      result.fields[name] = {
        ...(having.length === objects.length ? {} : { optional: true }),
        ...shape(having.map((value) => value[name])),
      };
    }
  }
  if (lists.some((list) => list.length)) result.items = shape(lists.flat());
  return result;
}

const chats = {
  command: 'chats',
  limit: 100,
  offset: 0,
  include: ['contact', 'last-message'],
};
/** A chat of the demo with nothing but a system notice. */
const noticeOnly = '987650000@lid';
const samples = [
  ['chats', await demoCall(chats)],
  ['chat', await demoCall({ command: 'chat', jid: marina })],
  ['chat', await demoCall({ command: 'chat', jid: '120255501999@lid' })],
  ['contact', await demoCall({ command: 'contact', jid: helenaLid })],
  ['request', await demoCall({ command: 'request', key: 'agent-read-1' })],
  ['events', await demoCall({ command: 'events', after: 0, tail: 1 })],
  [
    'events',
    await demoCall({ command: 'events', after: 0, kind: 'operation-attempt' }),
  ],
  ...responseFixtures.map(({ action, response }) => [action, response]),
];
// `chat` answers with the same row as `chats` (src/store-chats.ts: chatView).
for (const { action, response } of responseFixtures)
  if (action === 'chats')
    for (const data of response.data)
      samples.push(['chat', { ...response, data }]);
for (const jid of [marina, group, helenaLid, noticeOnly]) {
  const query = { command: 'messages', jid, limit: 100, offset: 0 };
  // `search` answers with the same rows (src/runtime.ts).
  samples.push(['messages', await demoCall(query)]);
  samples.push(['search', await demoCall(query)]);
}

/** What the runtime also sends and those fixtures leave out, from its source. */
const source = {
  // src/store-history.ts: lastMessage; src/store-contacts.ts: contactSummary.
  chats: [
    {
      joined: { jid: '', jids: [''] },
      // src/store-unread.ts: `atLeast` only when it is not exact.
      unreadMessages: { count: 0, atLeast: undefined },
      lastMessage: { id: '', fromMe: true, timestamp: 0, contentType: '' },
      contact: {
        phone: '',
        mapping: '',
        labels: [{ field: '', value: '', jid: '', source: '', observedAt: 0 }],
      },
    },
  ],
  // src/store-contacts.ts: resolveMapping and contactView; either side can be the unknown one.
  contact: {
    phone: '',
    mapping: { status: '', pn: '', lid: null, evidence: [] },
  },
  // src/store-contacts.ts: joined, of a proven person's two chats.
  chat: {
    joined: { jid: '', jids: [''] },
    unreadMessages: { count: 0, atLeast: undefined },
  },
  // src/output.ts: messageOutput. An edit without its original, a file of unknown size, and
  // a quote of something deleted or not embedded.
  messages: [
    {
      editOf: { jid: '', id: '', participant: null },
      media: { mimetype: null, fileName: null, bytes: null },
      quote: {
        reference: { jid: null, id: null, participant: null },
        source: null,
        state: '',
        text: null,
        contentType: null,
      },
    },
    { editOf: { jid: null, id: null, participant: '' } },
    // Whom the message and the one it quotes mention, only when they do.
    {
      mentions: [''],
      quote: {
        reference: { jid: '', id: '', participant: '' },
        source: '',
        state: '',
        text: '',
        mentions: [''],
        contentType: '',
      },
    },
    // Of a shared contact, only for a number that the card completes.
    {
      contacts: {
        source: '',
        cards: [
          {
            displayName: null,
            name: null,
            phones: [''],
            wholePhones: {},
            state: '',
          },
        ],
        state: '',
      },
    },
    // Of an own message in a group, the people only with `include`.
    { receipts: { delivered: 0, read: 0, people: [{ jid: '', read: true }] } },
    // Of an own message in a direct chat, each only when it was seen.
    { receipts: { deliveredAt: 0 } },
    { receipts: { readAt: 0, playedAt: 0 } },
    // src/voice-plays.ts: of a received voice message, only when it is known.
    { heard: true },
    // Only what the sender declared; thumbnail and waveform only with `include`.
    {
      media: {
        width: 0,
        height: 0,
        seconds: 0,
        pages: 0,
        voice: true,
        animated: true,
        viewOnce: true,
        thumbnail: '',
        waveform: '',
      },
    },
    // To be seen once, and its content did not come.
    { viewOnce: true },
    // Only of one that WhatsApp takes away after some time.
    { disappearing: { seconds: 0 } },
    { disappearing: { seconds: null } },
    // src/sticker-favorite.ts: only with `include`, of a sticker that can be a favorite.
    { media: { sticker: { sha256: '', favorite: true } } },
    { media: { sticker: { sha256: '', favorite: null } } },
    // src/sticker-sound.ts: only of a sticker that came with a sound.
    { media: { sound: { kept: true, seconds: 0 } } },
    { media: { sound: { kept: true, seconds: null } } },
    // src/message-cards.ts, also only with `include`.
    {
      linkPreview: { url: '', title: '', description: '', thumbnail: '' },
      location: {
        latitude: 0,
        longitude: 0,
        name: '',
        address: '',
        caption: '',
        live: true,
        thumbnail: '',
      },
      poll: { question: '', options: [''], multiple: true, truncated: true },
    },
    {
      linkPreview: { url: '' },
      location: { latitude: 0, longitude: 0 },
      poll: { question: '', options: [''] },
    },
  ],
  // src/runtime.ts: status.
  status: {
    protocol: {
      unhandledStanzas: {},
      demandedAcks: {},
      offlinePending: null,
      offlineSyncStalled: false,
    },
    waVersion: null,
    readReceipts: true,
  },
};
/** The demo keeps a whole message there; the runtime sends these (src/store-types.ts). */
for (const [action, { data }] of samples)
  if (action === 'chat' || action === 'chats')
    for (const row of [data].flat())
      if (row?.latestIncoming)
        row.latestIncoming = {
          id: row.latestIncoming.id,
          timestamp: row.latestIncoming.timestamp,
          available: true,
        };
// src/runtime.ts: linkPeer, beside the data of `chat` and `messages` of a person.
const linkedPeers = [
  { mapping: '', jid: null },
  {
    mapping: '',
    jid: '',
    observedChat: true,
    hasMessages: true,
    activity: { timestamp: 0, source: '' },
    unread: true,
    archived: true,
    latestIncoming: { id: '', timestamp: 0, available: true },
  },
  { mapping: '', jid: '', unread: null, archived: null, latestIncoming: null },
];

/** Puts those fields over a whole example, so the others stay required. */
function over(example, extra) {
  if (Array.isArray(extra))
    return extra.map((item) => over(example?.[0], item));
  if (!extra || typeof extra !== 'object' || !example) return extra;
  const fields = Object.entries(extra);
  return {
    ...example,
    ...Object.fromEntries(
      fields.map(([name, value]) => [name, over(example[name], value)]),
    ),
  };
}

source.search = source.messages;
// src/group-view.ts: the members only when asked for, and each field only when it is so.
const contact = source.chats[0].contact;
const groups = [
  { onlyThisAccount: true, communityAnnouncements: true, description: '' },
  {
    onlyThisAccount: null,
    communityAnnouncements: null,
    description: null,
    members: [
      { jid: '', pn: '', admin: '', self: true, contact },
      { jid: '', contact: { ...contact, phone: null } },
      { jid: '', contact: null },
    ],
  },
];
for (const group of groups)
  samples.push([
    'group',
    {
      ...samples.find(([action]) => action === 'contact')[1],
      data: { jid: '', subject: '', participantCount: 0, ...group },
    },
  ]);

const commands = {};
for (const name of [...new Set(samples.map(([action]) => action))].sort()) {
  const responses = samples
    .filter(([action]) => action === name)
    .map(([, response]) => response);
  // The demo's `data` of an event depends on its kind; only the row is fixed.
  if (name === 'events')
    for (const { data } of responses) for (const row of data) row.data = {};
  if (source[name] !== undefined)
    responses.push(over(responses.at(-1), { data: source[name] }));
  if (name === 'contact') {
    // Every label is optional (src/store-types.ts: ContactMetadata).
    const { data, ...rest } = responses.at(-1);
    responses.push({
      ...rest,
      data: { ...data, contacts: [{ ...data.contacts[0], metadata: {} }] },
    });
  }
  if (name === 'chat' || name === 'messages')
    for (const linkedPeer of linkedPeers)
      responses.push({ ...responses[0], linkedPeer });
  commands[name] = shape(responses);
}
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: cli })
  .toString()
  .trim();
const target = new URL(
  '../crates/fictional-server/tests/cli-shapes.json',
  import.meta.url,
);
writeFileSync(target, `${JSON.stringify({ commit, commands })}\n`);
