import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { initAuthCreds, makeEventBuffer } from 'baileys';
import type { USyncQuery, WASocket } from 'baileys';
import { pino } from 'pino';
import { configureObservability } from '../src/observability.js';
import { parseCommand } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { phoneAnswer } from './fixtures/phone-answer.js';
import type { Said } from './fixtures/phone-answer.js';
import { temporary } from './helpers.js';

// Fictional identities only.
const me = '12025550199@s.whatsapp.net';
const myLid = '900000000000299@lid';
const pn = '12025550101@s.whatsapp.net';
const lid = '900000000000201@lid';
const other = '12025550102@s.whatsapp.net';
const group = '120363000000000077@g.us';
const silent = '900000000000205@lid';
const stranger = '12025550188@s.whatsapp.net';
const person = (n: number) => `1202555${2000 + n}@s.whatsapp.net`;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const GIB = 1024 ** 3;

/** What only has to begin as a JPEG does. */
const jpeg = (name: string) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff]),
    Buffer.from(`Fictional picture ${name}`),
  ]);
/** As the SDK throws WhatsApp's refusal of a query. */
const refused = (code: number) =>
  Object.assign(new Error('Fictional refusal'), { data: code });
const timedOut = () =>
  Object.assign(new Error('Timed out'), { output: { statusCode: 408 } });

type Row = {
  jid: string;
  state: string;
  at?: number;
  data?: string;
  outdated?: true;
  pending?: true;
  reason?: string;
};
type Answer = { pictures: Row[]; paused: string | null; retryAt?: number };
type Reply = string | undefined | Promise<string | undefined>;

const cleanups: (() => Promise<unknown>)[] = [];
const realFetch = globalThis.fetch;
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  globalThis.fetch = realFetch;
});

/** A runtime with a fictional socket, server, clock and disk. */
function runtime(
  options: {
    directory?: string;
    connect?: boolean;
    /** Of the account, as its credentials have it. */
    lid?: string;
    seed?: (store: Store) => void;
    /** What WhatsApp says of a number. */
    phones?: readonly Said[];
  } = {},
) {
  const directory = options.directory ?? temporary();
  if (!options.directory) {
    const seed = new Store(directory);
    const creds = initAuthCreds();
    creds.me = {
      id: '12025550199:7@s.whatsapp.net',
      ...(options.lid ? { lid: options.lid } : {}),
    };
    seed.set('auth', 'creds', creds);
    for (const id of [
      pn,
      other,
      group,
      ...Array.from({ length: 30 }, (_, n) => person(n)),
    ])
      seed.observeChat({ id });
    options.seed?.(seed);
    seed.close();
  }
  const asked: string[] = [];
  const downloads: string[] = [];
  const state = {
    now: 1_700_000_000_000,
    free: 100 * GIB,
    /** The address of the picture of a JID. */
    reply: (jid: string): Reply => `https://pps.whatsapp.net/${jid}`,
    file: (jid: string): Response => new Response(new Uint8Array(jpeg(jid))),
  };
  globalThis.fetch = async (input) => {
    const path = new URL(
      input instanceof Request ? input.url : input,
    ).pathname.slice(1);
    downloads.push(path);
    return state.file(path);
  };
  const later = new Set<{ at: number; callback: () => void }>();
  // The SDK's own buffer, so that a buffered notice is a real one.
  const ev = makeEventBuffer(pino({ level: 'silent' }));
  const ws = Object.assign(new EventEmitter(), { isClosed: true });
  const live = createRuntime(
    {
      dataDir: directory,
      connect: options.connect ?? true,
      keepMedia: {
        now: () => state.now,
        freeBytes: () => state.free,
        schedule(callback, wait) {
          const entry = { at: state.now + wait, callback };
          later.add(entry);
          return () => later.delete(entry);
        },
      },
    },
    () =>
      ({
        ev,
        ws,
        end: async () => {
          ev.emit('connection.update', { connection: 'close' } as never);
        },
        profilePictureUrl: async (jid: string, type: string) => {
          assert.equal(type, 'preview');
          asked.push(jid);
          return state.reply(jid);
        },
        executeUSyncQuery: async (query: USyncQuery) =>
          phoneAnswer(query, options.phones),
        groupMetadata: async () => ({
          id: group,
          subject: 'Fictional group',
          participants: [{ id: silent, admin: null }],
        }),
      }) as unknown as WASocket, // Deliberately partial SDK boundary.
  );
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= live.close());
  cleanups.push(close);
  live.start();
  if (options.connect !== false) {
    ev.emit('connection.update', { connection: 'open' });
    ev.emit('connection.update', { receivedPendingNotifications: true });
  }
  const ask = async (...jids: string[]) =>
    (await live.execute({ command: 'profile-pictures', jids })) as Answer;
  return {
    directory,
    asked,
    downloads,
    state,
    ev,
    ws,
    live,
    close,
    ask,
    one: async (jid: string) => (await ask(jid)).pictures[0]!,
    advance(ms: number) {
      state.now += ms;
      for (const entry of [...later])
        if (entry.at <= state.now) {
          later.delete(entry);
          entry.callback();
        }
    },
    /** Asks for one that WhatsApp may be asked for now, and waits for its end. */
    async bring(jid: string) {
      this.advance(MINUTE);
      await ask(jid);
      await quiet();
      return (await ask(jid)).pictures[0]!;
    },
    notice: (id: string, imgUrl: string) =>
      ev.emit('contacts.update', [{ id, imgUrl }]),
    files: () => {
      try {
        return readdirSync(join(directory, 'profile-pictures'));
      } catch {
        return [];
      }
    },
  };
}
/** Everything here answers at once: turns of the event loop are enough, however slow the machine. */
const quiet = async (turns = 60) => {
  while (turns--) await setImmediate();
};
const content = (row: Row) => Buffer.from(row.data ?? '', 'base64');
const digest = (data: Buffer) =>
  createHash('sha256').update(data).digest('hex');

test('a picture comes only when asked for, and its private copy answers from then on', async () => {
  const f = runtime();
  await quiet();
  assert.deepEqual(f.asked, []);
  assert.deepEqual(await f.ask(pn), {
    pictures: [{ jid: pn, state: 'unknown', pending: true }],
    paused: null,
  });
  await quiet();
  const row = await f.one(pn);
  assert.deepEqual(row, {
    jid: pn,
    state: 'kept',
    at: f.state.now,
    mimetype: 'image/jpeg',
    data: jpeg(pn).toString('base64'),
  });
  assert.deepEqual(f.asked, [pn]);
  assert.deepEqual(f.files(), [digest(jpeg(pn))]);
  const root = join(f.directory, 'profile-pictures');
  assert.equal(statSync(root).mode & 0o777, 0o700);
  assert.equal(statSync(join(root, f.files()[0]!)).mode & 0o777, 0o600);
  await f.close();

  const offline = runtime({ directory: f.directory, connect: false });
  assert.deepEqual(await offline.ask(pn, other), {
    pictures: [row, { jid: other, state: 'unknown' }],
    paused: 'offline',
  });
  assert.deepEqual(offline.asked, []);
});

test('WhatsApp is asked one at a time, 20 times a minute at most, the last asked for first', async () => {
  const f = runtime();
  const people = Array.from({ length: 30 }, (_, n) => person(n));
  let open = 0;
  f.state.reply = async (jid) => {
    assert.equal(++open, 1);
    await setImmediate();
    open--;
    return `https://pps.whatsapp.net/${jid}`;
  };
  await f.ask(...people);
  // Asking again makes nothing go twice.
  await f.ask(...people);
  await quiet();
  assert.deepEqual(f.asked, [person(0)]);
  // The list scrolled: what shows now goes before the rest.
  await f.ask(person(29));
  f.advance(SECOND);
  await quiet();
  assert.deepEqual(f.asked, [person(0), person(29)]);
  for (let second = 2; second < 60; second++) {
    f.advance(SECOND);
    await quiet();
  }
  assert.equal(f.asked.length, 20);
  f.advance(SECOND);
  await quiet();
  assert.equal(f.asked.length, 21);
  assert.equal(new Set(f.asked).size, 21);
});

test('who has no picture, or does not show it, is not asked for again for 3 days', async () => {
  const f = runtime();
  for (const [jid, reply] of [
    [pn, () => Promise.reject(refused(404))],
    [other, () => Promise.reject(refused(401))],
    [group, () => undefined],
  ] as const) {
    f.state.reply = reply;
    assert.deepEqual(await f.bring(jid), {
      jid,
      state: 'none',
      at: f.state.now,
    });
  }
  f.advance(2 * DAY);
  await f.ask(pn, other, group);
  await quiet();
  assert.equal(f.asked.length, 3);
  f.advance(DAY);
  assert.equal((await f.one(pn)).pending, true);
});

test('a notice replaces the picture when it is asked for, and a removed one is erased at once', async () => {
  const f = runtime();
  await f.bring(pn);
  f.state.file = () => new Response(new Uint8Array(jpeg('new')));
  f.notice(pn, 'changed');
  await quiet();
  assert.deepEqual(f.asked, [pn]);
  f.advance(SECOND);
  const old = await f.one(pn);
  assert.equal(old.outdated, true);
  assert.deepEqual(content(old), jpeg(pn));
  await quiet();
  const now = await f.one(pn);
  assert.deepEqual(content(now), jpeg('new'));
  assert.equal(now.outdated, undefined);
  assert.deepEqual(f.files(), [digest(jpeg('new'))]);

  f.notice(pn, 'removed');
  assert.deepEqual(f.files(), []);
  assert.equal((await f.one(pn)).state, 'none');
  // Someone without a picture chose one.
  f.notice(pn, 'changed');
  assert.deepEqual(await f.one(pn), {
    jid: pn,
    state: 'unknown',
    pending: true,
  });
});

test('a notice that the SDK buffers is seen, and one during a request drops its answer', async () => {
  const f = runtime();
  await f.bring(pn);
  f.ev.buffer();
  f.ev.emit('contacts.upsert', [{ id: pn, name: 'Fictional' }]);
  f.notice(pn, 'removed');
  f.ev.flush();
  assert.equal((await f.one(pn)).state, 'none');

  let answer!: (url: string) => void;
  f.state.reply = () => new Promise((resolve) => (answer = resolve));
  f.advance(MINUTE);
  await f.ask(other);
  await quiet();
  f.notice(other, 'removed');
  answer(`https://pps.whatsapp.net/${other}`);
  await quiet();
  assert.equal((await f.one(other)).state, 'none');
  assert.deepEqual(f.files(), []);
});

test('without a notice a picture is good for 7 days, and the old one shows meanwhile', async () => {
  const f = runtime();
  await f.bring(pn);
  f.advance(7 * DAY - MINUTE);
  assert.equal((await f.one(pn)).pending, undefined);
  f.advance(MINUTE);
  const row = await f.one(pn);
  assert.equal(row.pending, true);
  assert.deepEqual(content(row), jpeg(pn));
  // The person hides it now: the copy goes.
  await quiet();
  f.state.reply = () => Promise.reject(refused(401));
  f.advance(7 * DAY);
  await f.bring(pn);
  assert.deepEqual(f.files(), []);
});

test('no answer is not "no picture": the copy stays, and the person waits 10 minutes', async () => {
  const f = runtime();
  await f.bring(pn);
  f.notice(pn, 'changed');
  f.state.reply = () => Promise.reject(timedOut());
  const row = await f.bring(pn);
  assert.equal(row.state, 'kept');
  assert.equal(row.pending, undefined);
  f.advance(9 * MINUTE);
  await f.ask(pn);
  await quiet();
  assert.equal(f.asked.length, 2);
  f.advance(MINUTE);
  await f.ask(pn);
  await quiet();
  assert.equal(f.asked.length, 3);
});

test('when WhatsApp says it is too much, or three fail in a row, nothing more is asked for a while', async () => {
  const f = runtime();
  f.state.reply = () => Promise.reject(refused(429));
  await f.ask(person(0), person(1));
  await quiet();
  const rest = await f.ask(person(1));
  assert.deepEqual(rest, {
    pictures: [{ jid: person(1), state: 'unknown' }],
    paused: 'resting',
    retryAt: f.state.now + 10 * MINUTE,
  });
  f.advance(10 * MINUTE);
  await f.ask(person(1));
  await quiet();
  // The second time it is longer.
  assert.equal((await f.ask(pn)).retryAt, f.state.now + 60 * MINUTE);
  f.advance(60 * MINUTE);

  f.state.reply = (jid) => `https://pps.whatsapp.net/${jid}`;
  assert.equal((await f.bring(pn)).state, 'kept');
  f.state.file = () => new Response(null, { status: 503 });
  for (const n of [2, 3]) await f.bring(person(n));
  assert.equal((await f.ask(pn)).paused, null);
  await f.bring(person(4));
  assert.equal((await f.ask(pn)).retryAt, f.state.now + MINUTE);
});

test('what is not a small JPEG from WhatsApp is not kept', async () => {
  const f = runtime();
  f.state.file = () => new Response('<html>Fictional</html>');
  assert.equal((await f.bring(pn)).state, 'unknown');
  f.state.file = () =>
    new Response(
      new Uint8Array(Buffer.concat([jpeg('x'), Buffer.alloc(65536)])),
    );
  assert.equal((await f.bring(other)).state, 'unknown');
  await f.bring(group);
  f.advance(10 * MINUTE);
  const before = f.downloads.length;
  f.state.reply = () => 'https://pictures.example/x';
  assert.equal((await f.bring(person(1))).state, 'unknown');
  assert.equal(f.downloads.length, before);
  assert.deepEqual(f.files(), []);
});

test('with a full disk the copies answer, and nothing is asked of WhatsApp', async () => {
  const f = runtime();
  await f.bring(pn);
  f.state.free = GIB - 1;
  f.advance(MINUTE);
  const answer = await f.ask(pn, other);
  assert.equal(answer.paused, 'low-disk');
  assert.deepEqual(
    answer.pictures.map(({ state, pending }) => [state, pending]),
    [
      ['kept', undefined],
      ['unknown', undefined],
    ],
  );
  await quiet();
  assert.deepEqual(f.asked, [pn]);
});

test('a missing or damaged copy is unknown and is brought again', async () => {
  const f = runtime();
  await f.bring(pn);
  const path = join(f.directory, 'profile-pictures', f.files()[0]!);
  writeFileSync(path, 'Fictional damage');
  f.advance(MINUTE);
  assert.deepEqual(await f.one(pn), {
    jid: pn,
    state: 'unknown',
    pending: true,
  });
  await quiet();
  assert.deepEqual(readFileSync(path), jpeg(pn));
});

test('decision: a proven person has one picture under both JIDs, and a conflict separates them', async () => {
  const f = runtime({
    seed: (store) => store.observeMapping(pn, lid, 'lid-mapping.update'),
  });
  await f.ask(pn, lid);
  await quiet();
  f.advance(MINUTE);
  const both = await f.ask(pn, lid);
  assert.deepEqual(f.asked, [pn]);
  assert.deepEqual(both.pictures.map(content), [jpeg(pn), jpeg(pn)]);
  // The number belongs to someone else too, it seems: what was asked under it stays there alone.
  f.ev.emit('lid-mapping.update', { pn, lid: '900000000000209@lid' });
  assert.deepEqual(content(await f.one(pn)), jpeg(pn));
  assert.equal((await f.one(lid)).state, 'unknown');
});

test('a removal under one JID of a proven person erases the copy asked under the other', async () => {
  const f = runtime({
    seed: (store) => store.observeMapping(pn, lid, 'lid-mapping.update'),
  });
  await f.bring(pn);
  f.notice(lid, 'removed');
  assert.deepEqual(f.files(), []);
  assert.equal((await f.one(pn)).state, 'none');
});

test('a picture taken off before both JIDs were proven to be one person does not come back', async () => {
  const f = runtime();
  await f.bring(pn);
  f.advance(SECOND);
  f.notice(lid, 'removed');
  f.ev.emit('lid-mapping.update', { pn, lid });
  assert.equal((await f.one(pn)).state, 'none');
  assert.deepEqual(f.files(), []);
  f.notice(lid, 'changed');
  assert.equal((await f.one(pn)).state, 'unknown');

  // Also when nobody asked in between.
  const silentLid = '900000000000207@lid';
  await f.bring(other);
  f.advance(SECOND);
  f.notice(silentLid, 'removed');
  f.ev.emit('lid-mapping.update', { pn: other, lid: silentLid });
  f.notice(silentLid, 'changed');
  assert.equal((await f.one(other)).state, 'unknown');
});

test('two people with the same picture share a file until neither has it', async () => {
  const f = runtime();
  f.state.file = () => new Response(new Uint8Array(jpeg('same')));
  await f.bring(pn);
  await f.bring(other);
  assert.equal(f.files().length, 1);
  f.notice(pn, 'removed');
  assert.deepEqual(content(await f.one(other)), jpeg('same'));
  f.notice(other, 'removed');
  assert.deepEqual(f.files(), []);
});

test('a stranger is never looked up; a member or author that a client read of is', async () => {
  const author = '900000000000206@lid';
  const f = runtime({
    seed: (store) =>
      store.observeMessage(
        {
          key: {
            remoteJid: group,
            id: 'theirs',
            fromMe: false,
            participant: author,
          },
          messageTimestamp: 1_700_000_000,
          message: { conversation: 'Fictional words' },
        },
        false,
      ),
  });
  assert.deepEqual(await f.ask(stranger, silent), {
    pictures: [
      { jid: stranger, state: 'unknown', reason: 'not-observed' },
      { jid: silent, state: 'unknown', reason: 'not-observed' },
    ],
    paused: null,
  });
  await f.live.execute({ command: 'group', jid: group, members: true });
  await f.bring(silent);
  await f.live.execute({
    command: 'messages',
    jid: group,
    limit: 20,
    offset: 0,
  });
  await f.bring(author);
  assert.deepEqual(f.asked, [silent, author]);
});

test('a number that WhatsApp confirmed has a picture before its first message; one it did not has none', async () => {
  const resolve = {
    command: 'resolve',
    phone: `+${stranger.split('@')[0]}`,
  } as const;
  const f = runtime({ phones: [{ jid: stranger, type: 'in' }] });
  await f.live.execute(resolve);
  assert.deepEqual(content(await f.bring(stranger)), jpeg(stranger));
  assert.deepEqual(f.asked, [stranger]);
  const without = runtime({ phones: [{ jid: stranger, type: 'out' }] });
  await without.live.execute(resolve);
  assert.equal((await without.one(stranger)).reason, 'not-observed');
});

test('the account has its own picture, with no chat with itself, and a stranger is still refused', async () => {
  const f = runtime();
  const row = await f.bring(me);
  assert.deepEqual([row.state, content(row)], ['kept', jpeg(me)]);
  assert.equal((await f.one(stranger)).reason, 'not-observed');
  // Its LID is not in the credentials: nobody says that this one is of the account.
  assert.equal((await f.one(myLid)).reason, 'not-observed');
  await quiet();
  assert.deepEqual(f.asked, [me]);
  await f.close();
  // The last one known still answers without a connection.
  const offline = runtime({ directory: f.directory, connect: false });
  assert.deepEqual(content(await offline.one(me)), jpeg(me));
});

test('when the person changes the own picture the account hears it, and has one under both JIDs', async () => {
  const f = runtime({ lid: '900000000000299:7@lid' });
  await f.bring(me);
  const notice = (tag: string) =>
    f.ws.emit('CB:notification,type:account_sync', {
      tag: 'notification',
      attrs: { type: 'account_sync' },
      content: [{ tag, attrs: {} }],
    });
  notice('devices');
  assert.equal((await f.one(me)).outdated, undefined);
  notice('picture');
  assert.equal((await f.one(me)).outdated, true);
  await quiet();
  f.state.file = () => new Response(new Uint8Array(jpeg('new')));
  notice('picture');
  assert.deepEqual(content(await f.bring(me)), jpeg('new'));
  assert.deepEqual(content(await f.one(myLid)), jpeg('new'));
  // The notice does not say that it was taken off: WhatsApp does, when asked.
  f.state.reply = () => Promise.reject(refused(404));
  notice('picture');
  assert.equal((await f.bring(me)).state, 'none');
  assert.deepEqual(f.files(), []);
  assert.ok(f.asked.every((jid) => jid === me));
});

test('media delete-all erases the pictures too, and a wrong number erases nothing', async () => {
  const f = runtime();
  await f.bring(pn);
  const remove = (confirmFiles: number) =>
    f.live.execute({ command: 'media', action: 'delete-all', confirmFiles });
  await assert.rejects(remove(1));
  assert.equal(f.files().length, 1);
  const result = (await remove(0)) as Record<string, unknown>;
  assert.equal(result.deletedProfilePictures, 1);
  assert.deepEqual(f.files(), []);
  assert.equal((await f.one(pn)).state, 'unknown');
});

test('a backup has no profile pictures, also with media, and says so', async () => {
  const f = runtime();
  await f.bring(pn);
  const path = join(temporary(), 'copy');
  const result = (await f.live.execute({
    command: 'backup',
    path,
    withMedia: true,
  })) as { excluded: string[] };
  assert.ok(result.excluded.includes('profile-pictures'));
  assert.ok(!readdirSync(path).includes('profile-pictures'));
});

test('a stop does not wait for WhatsApp, and leftovers go at the next start', async () => {
  const f = runtime();
  await f.bring(pn);
  f.state.reply = () => new Promise(() => {});
  f.advance(MINUTE);
  await f.ask(other);
  await quiet();
  await f.close();
  const root = join(f.directory, 'profile-pictures');
  writeFileSync(join(root, 'ab'.repeat(16)), 'Fictional leftover');
  const again = runtime({ directory: f.directory, connect: false });
  assert.deepEqual(again.files(), [digest(jpeg(pn))]);
});

test('no address, picture or JID of one reaches diagnostics or the journal', async (t) => {
  const written: string[] = [];
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  });
  const f = runtime();
  configureObservability(f.directory, true);
  await f.bring(pn);
  f.state.reply = () => 'https://pps.whatsapp.net/secret?token=fictional';
  f.state.file = () => new Response(null, { status: 500 });
  await f.bring(other);
  f.notice(pn, 'removed');
  const events = await f.live.execute({ command: 'events', after: 0 });
  await f.close();
  const read = (directory: string): string[] =>
    readdirSync(directory).flatMap((name) => {
      const path = join(directory, name);
      return statSync(path).isDirectory()
        ? read(path)
        : [readFileSync(path, 'utf8')];
    });
  const logs = read(join(f.directory, 'observability'));
  assert.match(logs.join(''), /profile-pictures/);
  const all = [...written, ...logs, JSON.stringify(events)].join('\n');
  for (const secret of [
    'pps.whatsapp.net',
    'fictional',
    jpeg(pn).toString('base64'),
    pn,
    other,
  ])
    assert.ok(!all.includes(secret), secret);
});

test('a request names 1 to 50 exact JIDs', () => {
  const parse = (jids: unknown) =>
    parseCommand({ command: 'profile-pictures', jids });
  assert.deepEqual(parse([pn, group]), {
    command: 'profile-pictures',
    jids: [pn, group],
  });
  for (const jids of [undefined, pn, [], ['Fictional'], Array(51).fill(pn)])
    assert.throws(() => parse(jids));
});
