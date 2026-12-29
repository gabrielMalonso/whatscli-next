import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { CommandError } from '../src/errors.js';
import { object, parseCommand } from '../src/protocol.js';
import type { MessageHas } from '../src/protocol.js';
import { HAS_FILE, HAS_LINK } from '../src/message-has.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { fakeDaemon, revocation, runCli, tempDir } from './helpers.js';

process.umask(0o077);
// Fictional identities only.
const pn = '12025550101@s.whatsapp.net';
const lid = '123450001@lid';
const base = 1700000000;
const mediaKey = Buffer.alloc(32, 7);

const say = (
  id: string,
  timestamp: number,
  content: proto.IMessage | string = `Fictional ${id}`,
  jid = pn,
): WAMessage => ({
  key: { remoteJid: jid, id, fromMe: false },
  messageTimestamp: timestamp,
  message: typeof content === 'string' ? { conversation: content } : content,
});

function open(t: TestContext): Store {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  return store;
}

const idsOf = (messages: WAMessage[]) => messages.map(({ key }) => key.id!);

/** Every page, following `next`. */
function pages(store: Store, limit: number, has?: MessageHas, jid = pn) {
  const found: string[][] = [];
  let before: string | null = null;
  do {
    const page = store.messagesBefore(jid, before, limit, has);
    found.push(idsOf(page.messages));
    before = page.next;
    assert.ok(found.length < 100, 'the pages never end');
  } while (before !== null);
  return found;
}

test('pages before a message have the order of the plain listing, also inside one second and over both halves of a person', (t) => {
  const store = open(t);
  // Four in one second, of both halves, neither stored nor named in order.
  for (const [id, at, jid] of [
    ['d', 1, pn],
    ['b', 2, lid],
    ['z', 2, pn],
    ['a', 2, lid],
    ['c', 2, pn],
    ['e', 3, lid],
  ] as const)
    store.observeMessage(say(id, base + at, undefined, jid));
  store.observeMapping(pn, lid, 'lid-mapping.update', 1);
  const all = idsOf(store.messages(pn, 100));
  assert.equal(all.length, 6);
  for (const limit of [1, 2, 3, 4, 6, 100])
    for (const jid of [pn, lid])
      assert.deepEqual(pages(store, limit, undefined, jid).flat(), all);
  // Exactly full is not the same as more to come.
  assert.equal(pages(store, 6).length, 1);
});

test('an ID of several messages neither ends the pages early nor repeats them', (t) => {
  const store = open(t);
  store.observeMessage(say('old', base));
  store.observeMessage(say('twice', base + 1, undefined, pn));
  store.observeMessage(say('between', base + 2));
  store.observeMessage(say('twice', base + 3, undefined, lid));
  store.observeMessage(say('new', base + 4));
  store.observeMapping(pn, lid, 'lid-mapping.update', 1);
  for (const limit of [1, 2, 3])
    assert.deepEqual(pages(store, limit).flat(), [
      'new',
      'twice',
      'between',
      'twice',
      'old',
    ]);
  // By the ID alone, from the newest of the two: nothing is skipped.
  assert.deepEqual(idsOf(store.messagesBefore(pn, 'twice', 9).messages), [
    'between',
    'twice',
    'old',
  ]);
});

test('members who reuse the IDs of others do not make a page longer', (t) => {
  const store = open(t);
  const group = '120363000000000077@g.us';
  const by = (participant: string, id: string, timestamp: number) => {
    const message = say(id, timestamp, undefined, group);
    message.key.participant = participant;
    store.observeMessage(message);
  };
  for (const [turn, member] of [
    '900000000000201@lid',
    '900000000000202@lid',
  ].entries())
    for (let index = 0; index < 30; index++)
      by(member, `X${index}`, base + turn * 100 + index);
  const found = pages(store, 7, undefined, group);
  assert.deepEqual(
    found.map(({ length }) => length),
    [7, 7, 7, 7, 7, 7, 7, 7, 4],
  );
});

test('a message that gets another time between two pages takes no other with it', (t) => {
  const store = open(t);
  const own = (at: number): WAMessage => ({
    ...say('m-3', at),
    key: { remoteJid: pn, id: 'm-3', fromMe: true },
  });
  for (const index of [0, 1, 2, 4, 5])
    store.observeMessage(say(`m-${index}`, base + index));
  store.observeMessage(own(base + 3));
  const first = store.messagesBefore(pn, null, 3);
  assert.deepEqual(idsOf(first.messages), ['m-5', 'm-4', 'm-3']);
  store.observeMessage(own(base + 1));
  const second = store.messagesBefore(pn, first.next, 9);
  assert.ok(idsOf(second.messages).includes('m-2'));
});

test('an edit counts by what it carries only while its original is neither stored nor deleted', (t) => {
  const edit = (id: string): WAMessage => ({
    ...say(`edit-of-${id}`, base + 1),
    message: {
      protocolMessage: {
        type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
        key: { remoteJid: pn, id, fromMe: false },
        editedMessage: { imageMessage: { mediaKey, caption: 'https://a.b' } },
        timestampMs: (base + 1) * 1000,
      },
    },
  });
  const target = (id: string) => ({ remoteJid: pn, id, fromMe: false });
  const remove = (store: Store, id: string) => {
    store.observeMessage(revocation(target(id)).notification);
    store.updateMessage(revocation(target(id)).update);
  };
  for (const has of ['media', 'links'] as const) {
    const store = open(t);
    store.observeMessage(edit('unseen'));
    assert.deepEqual(pages(store, 5, has).flat(), ['edit-of-unseen']);
    remove(store, 'unseen');
    remove(store, 'deleted-first');
    store.observeMessage(edit('deleted-first'));
    assert.deepEqual(pages(store, 5, has).flat(), []);
    // Applied to its original, it is no row of its own.
    store.observeMessage(
      say('seen', base, { imageMessage: { mediaKey, caption: 'Antes' } }),
    );
    store.observeMessage(edit('seen'));
    assert.deepEqual(pages(store, 5, has).flat(), ['seen']);
    assert.ok(!pages(store, 5).flat().includes('edit-of-seen'));
  }
});

test('--has reads only the rows of its index', (t) => {
  const store = open(t);
  const prepare = store.db.prepare.bind(store.db);
  for (const [has, filter, index] of [
    ['documents', HAS_FILE('m.json'), 'message_with_file'],
    ['links', HAS_LINK('t.text'), 'message_with_link'],
  ] as const) {
    const asked: string[] = [];
    store.db.prepare = (sql) => {
      if (sql.includes(filter)) asked.push(sql);
      return prepare(sql);
    };
    store.messagesBefore(pn, null, 5, has);
    assert.equal(asked.length, 1);
    const plan = prepare(`EXPLAIN QUERY PLAN ${asked[0]}`)
      .all()
      .map(({ detail }) => String(detail))
      .join('\n');
    // Once for each half of a person, and with nothing to sort.
    assert.equal(plan.split(`INDEX ${index} `).length, 3, plan);
    assert.doesNotMatch(plan, /TEMP B-TREE/);
  }
});

test('--has lists only what it names, and nothing deleted or to be seen once', (t) => {
  const store = open(t);
  const file = { mediaKey, url: 'https://example.invalid/file' };
  const link = (text: string) => ({ extendedTextMessage: { text } });
  const rows: [string, proto.IMessage | string][] = [
    ['photo', { imageMessage: file }],
    ['video', { videoMessage: file }],
    ['gif', { videoMessage: { ...file, gifPlayback: true } }],
    ['note', { ptvMessage: file }],
    ['audio', { audioMessage: file }],
    ['sticker', { stickerMessage: file }],
    ['once', { viewOnceMessageV2: { message: { imageMessage: file } } }],
    ['once-inside', { imageMessage: { ...file, viewOnce: true } }],
    ['pdf', { documentMessage: { ...file, fileName: 'mapa.pdf' } }],
    [
      'pdf-caption',
      {
        documentWithCaptionMessage: {
          message: {
            documentMessage: { ...file, caption: 'Veja HTTPS://exemplo.com' },
          },
        },
      },
    ],
    ['link', link('Veja http://exemplo.com.')],
    ['link-caption', { imageMessage: { ...file, caption: 'https://a.b' } }],
    ['no-address', link('https:// e http://...')],
    ['inside-word', link('xhttps://exemplo.com')],
    ['no-scheme', link('exemplo.com e www.exemplo.com')],
    ['says-key', 'the word "mediaKey" is only text'],
    ['gone', { imageMessage: { ...file, caption: 'https://gone.invalid' } }],
  ];
  for (const [index, [id, content]] of rows.entries())
    store.observeMessage(say(id, base + index, content));
  const gone = { remoteJid: pn, id: 'gone', fromMe: false };
  store.observeMessage(revocation(gone).notification);
  store.updateMessage(revocation(gone).update);
  const has = (kind: MessageHas) => pages(store, 2, kind).flat();
  assert.deepEqual(has('media'), [
    'link-caption',
    'note',
    'gif',
    'video',
    'photo',
  ]);
  assert.deepEqual(has('documents'), ['pdf-caption', 'pdf']);
  assert.deepEqual(has('links'), ['link-caption', 'link', 'pdf-caption']);
});

test('a page that reads much and lists little stops, and goes on from what it read', (t) => {
  const store = open(t);
  store.transaction(() => {
    store.observeMessage(say('photo', base, { imageMessage: { mediaKey } }));
    for (let index = 1; index <= 2500; index++)
      store.observeMessage(
        say(`audio-${index}`, base + index, { audioMessage: { mediaKey } }),
      );
  });
  assert.deepEqual(pages(store, 20, 'media'), [[], [], ['photo']]);
});

test('the listing of --has and --before says where to go on', async (t) => {
  const directory = tempDir(t);
  const seed = new Store(directory);
  for (let index = 0; index < 3; index++)
    seed.observeMessage(
      say(`m-${index}`, base + index, `https://exemplo.com/${index}`),
    );
  seed.close();
  const runtime = createRuntime({ dataDir: directory, connect: false });
  t.after(() => runtime.close());
  const ask = async (command: Record<string, unknown>) =>
    object(
      await runtime.execute(
        parseCommand({ command: 'messages', jid: pn, ...command }),
      ),
    );
  const first = await ask({ has: 'links', limit: 2 });
  const ids = (page: Record<string, unknown>) =>
    (page.messages as { id: string }[]).map(({ id }) => id);
  assert.deepEqual(ids(first), ['m-2', 'm-1']);
  assert.deepEqual(
    [first.jid, first.truncated, first.coverage],
    [pn, true, 'local'],
  );
  for (const beforeId of ['m-1', first.next]) {
    const last = await ask({ beforeId });
    assert.deepEqual(ids(last), ['m-0']);
    assert.deepEqual([last.truncated, last.next], [false, null]);
  }
  await assert.rejects(
    ask({ beforeId: 'not-stored' }),
    (error) =>
      error instanceof CommandError && error.code === 'PRECONDITION_FAILED',
  );
});

test('--has and --before page by ID only, and are refused before anything is asked', async (t) => {
  for (const wrong of [
    { has: 'photos' },
    { has: ['media'] },
    { has: 'media', offset: 1 },
    { has: 'media', afterId: null },
    { beforeId: 'm-1', offset: 1 },
    { beforeId: 'm-1', afterId: 'm-0' },
    { beforeId: '' },
    { beforeId: null },
  ])
    assert.throws(
      () => parseCommand({ command: 'messages', jid: pn, ...wrong }),
      (error) =>
        error instanceof CommandError && error.code === 'INVALID_ARGUMENT',
      JSON.stringify(wrong),
    );
  const directory = tempDir(t);
  const { requests } = await fakeDaemon(t, directory, () => ({
    ok: true,
    data: { jid: pn, messages: [], truncated: false, next: null },
  }));
  const cli = (...args: string[]) =>
    runCli(directory, ['messages', '--jid', pn, ...args]);
  const listed = await cli('--has', 'media', '--before', 'm-1', '--limit', '7');
  assert.equal(listed.code, 0, JSON.stringify(listed.result));
  const { id: _id, ...sent } = requests[0]!;
  assert.deepEqual(sent, {
    command: 'messages',
    jid: pn,
    limit: 7,
    offset: 0,
    has: 'media',
    beforeId: 'm-1',
  });
  for (const args of [
    ['--has', 'media', '--after', 'none'],
    ['--before', 'm-1', '--offset', '2'],
    ['--has', 'photos'],
  ])
    assert.equal((await cli(...args)).result.code, 'INVALID_ARGUMENT');
  assert.equal(requests.length, 1);
});

test('an older runtime that ignores --has is not taken for an answer to it', async (t) => {
  const directory = tempDir(t);
  await fakeDaemon(t, directory, () => ({ ok: true, data: [] }));
  const old = (...args: string[]) =>
    runCli(directory, ['messages', '--jid', pn, ...args]);
  for (const args of [
    ['--has', 'links'],
    ['--before', 'm-1'],
  ]) {
    const { result } = await old(...args);
    assert.equal(result.code, 'PRECONDITION_FAILED');
    assert.match(String(result.error), /older than this CLI/);
  }
  assert.equal((await old()).code, 0);
});
