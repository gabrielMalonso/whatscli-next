import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { proto } from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import { commandOf } from '../src/cli-command.js';
import type { CommandError } from '../src/errors.js';
import { linkExpiry } from '../src/media-keeper.js';
import { formatResponse } from '../src/response.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { encrypted, image, mediaKey } from './fixtures/media-files.js';

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'keeping-'));
const jid = '12025550101@s.whatsapp.net';
const other = '12025550102@s.whatsapp.net';
const DAY = 86_400_000;
const sent = 1_700_000_000;
const digest = (data: Buffer | string) => createHash('sha256').update(data);
const body = (path: string) => `Fictional file ${path}`;
const link = (path: string, at: number) =>
  `${path}?oe=${(at / 1000).toString(16)}`;

/** As WhatsApp sends it, with the hashes and a link that is good for 30 days. */
const picture = (
  path: string,
  { expires = sent * 1000 + 30 * DAY, declared = body(path) } = {},
): proto.IMessage => ({
  imageMessage: {
    ...image(link(path, expires)).imageMessage,
    fileSha256: digest(declared).digest(),
    fileEncSha256: digest(`encrypted ${path}`).digest(),
  },
});
const message = (
  id: string,
  content: proto.IMessage = picture(id),
  remoteJid = jid,
): WAMessage => ({
  key: { remoteJid, id, fromMe: false },
  messageTimestamp: sent,
  // The SDK's own object, which is stored with its bytes as base64 text.
  message: proto.Message.fromObject(content),
});

const cleanups: (() => Promise<unknown>)[] = [];
const realFetch = globalThis.fetch;
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  globalThis.fetch = realFetch;
});

type Answer = (
  path: string,
) => Response | undefined | Promise<Response | undefined>;

/** A runtime with a fictional socket, files, clock and disk. */
function runtime(
  options: {
    directory?: string;
    messages?: WAMessage[];
    answer?: Answer;
    connect?: boolean;
  } = {},
) {
  const directory = options.directory ?? temporary();
  const asked: string[] = [];
  const reuploads: string[] = [];
  const state = {
    now: sent * 1000 + DAY,
    free: 100 * 1024 ** 3,
    answer: options.answer ?? ((): undefined => undefined),
  };
  globalThis.fetch = async (input, init) => {
    const path = new URL(
      input instanceof Request ? input.url : input,
    ).pathname.slice(1);
    asked.push(path);
    const special = await state.answer(path);
    init?.signal?.throwIfAborted();
    return (
      special ??
      new Response(new Uint8Array(await encrypted(Buffer.from(body(path)))))
    );
  };
  const later = new Set<{ at: number; callback: () => void }>();
  const events = new EventEmitter();
  const live = createRuntime(
    {
      dataDir: directory,
      connect: options.connect ?? true,
      keepMedia: {
        now: () => state.now,
        freeBytes: () => state.free,
        schedule(callback, wait) {
          if (wait <= 1000) {
            const timer = setTimeout(callback, 1);
            return () => clearTimeout(timer);
          }
          const entry = { at: state.now + wait, callback };
          later.add(entry);
          return () => later.delete(entry);
        },
      },
    },
    () =>
      ({
        ev: events,
        ws: { isClosed: true },
        end: async () => {
          events.emit('connection.update', { connection: 'close' });
        },
        updateMediaMessage: async (item: WAMessage) => {
          reuploads.push(item.key.id!);
          return { ...item, message: picture('sent-again') };
        },
      }) as unknown as WASocket, // Deliberately partial SDK boundary.
  );
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= live.close());
  cleanups.push(close);
  const receive = (...messages: WAMessage[]) =>
    events.emit('messages.upsert', { type: 'notify', messages });
  live.start();
  if (options.connect !== false) {
    events.emit('connection.update', { connection: 'open' });
    if (options.messages) receive(...options.messages);
    events.emit('connection.update', { receivedPendingNotifications: true });
  }
  const status = async () =>
    (await live.execute({ command: 'media', action: 'status' })) as Record<
      string,
      unknown
    >;
  return {
    directory,
    asked,
    reuploads,
    state,
    events,
    live,
    receive,
    close,
    status,
    /** Waits until the status has these values. */
    async until(expected: Record<string, unknown>) {
      let last: Record<string, unknown> = {};
      for (let turn = 0; turn < 500; turn++) {
        last = await status();
        const part = Object.fromEntries(
          Object.keys(expected).map((name) => [name, last[name]]),
        );
        try {
          assert.deepEqual(part, expected);
          return;
        } catch {
          await delay(5);
        }
      }
      assert.fail(`Not reached: ${JSON.stringify(last)}`);
    },
    /**
     * Until this many downloads were asked for and each failure is noted. The next try counts from
     * that note, so a clock that moves before it moves too early.
     */
    async failures(count: number) {
      const db = new DatabaseSync(join(directory, 'probe.sqlite'), {
        readOnly: true,
      });
      try {
        const noted = db.prepare(
          'SELECT coalesce(sum(attempts), 0) AS count FROM media_messages',
        );
        await settled(
          () => asked.length === count && noted.get()!.count === count,
        );
      } finally {
        db.close();
      }
    },
    advance(ms: number) {
      state.now += ms;
      for (const entry of [...later])
        if (entry.at <= state.now) {
          later.delete(entry);
          entry.callback();
        }
    },
    async download(messageId: string, chat = jid) {
      const path = join(temporary(), 'out');
      await live.execute({ command: 'download', jid: chat, messageId, path });
      return readFileSync(path, 'utf8');
    },
  };
}

/** Until it holds, and still holds a little later. */
async function settled(condition: () => boolean) {
  for (let turn = 0; turn < 300 && !condition(); turn++) await delay(5);
  await delay(20);
  assert.ok(condition());
}
const kept = (directory: string, content: string) => {
  const name = digest(content).digest('hex');
  return join(directory, 'media', name.slice(0, 2), name);
};

test('a received file is kept once and served without WhatsApp, also offline', async () => {
  const first = runtime({ messages: [message('a')] });
  await first.until({ files: 1, queued: 0 });
  first.receive(message('forwarded', picture('a'), other));
  await first.until({ files: 1, queued: 0 });
  assert.deepEqual(first.asked, ['a']);
  const path = kept(first.directory, body('a'));
  assert.equal(readFileSync(path, 'utf8'), body('a'));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(join(first.directory, 'media')).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(join(first.directory, 'media', 'incoming')), []);
  assert.equal(await first.download('a'), body('a'));
  assert.equal(await first.download('forwarded', other), body('a'));
  assert.deepEqual(first.asked, ['a']);
  first.state.answer = () => new Response(null, { status: 503 });
  first.receive(message('b'));
  await first.until({ queued: 1 });
  await first.close();

  const offline = runtime({ directory: first.directory, connect: false });
  assert.equal(await offline.download('a'), body('a'));
  await assert.rejects(offline.download('b'), /requires network access/);
  assert.deepEqual(offline.asked, []);
});

test('nothing is asked of WhatsApp before the offline messages have arrived', async () => {
  const live = runtime();
  live.events.emit('connection.update', {
    receivedPendingNotifications: false,
  });
  live.receive(message('a'));
  await live.until({ queued: 1 });
  await delay(20);
  assert.deepEqual(live.asked, []);
  live.events.emit('connection.update', { receivedPendingNotifications: true });
  await live.until({ files: 1 });
});

test('status, channels, view-once and quoted media are never kept', async () => {
  const live = runtime({
    messages: [
      message('status', picture('status'), 'status@broadcast'),
      message('channel', picture('channel'), '120363000000000009@newsletter'),
      message('once', { viewOnceMessageV2: { message: picture('once') } }),
      message('quoting', {
        extendedTextMessage: {
          text: 'Fictional reply',
          contextInfo: { stanzaId: 'x', quotedMessage: picture('quoted') },
        },
      }),
    ],
  });
  await delay(30);
  await live.until({ queued: 0, files: 0, expired: 0 });
  assert.equal(await live.download('once'), body('once'));
  await live.until({ files: 0 });
  assert.deepEqual(live.asked, ['once']);
});

test('a link past its date is not tried, and a refused one is not insisted on', async () => {
  const live = runtime({
    messages: [
      message('past', picture('past', { expires: sent * 1000 + 1000 })),
      message('refused'),
    ],
    answer: (path) =>
      path === 'refused' ? new Response(null, { status: 403 }) : undefined,
  });
  await live.until({ expired: 2, queued: 0, refused: { 403: 1 } });
  live.advance(3 * DAY);
  await delay(20);
  assert.deepEqual(live.asked, ['refused']);
  assert.deepEqual(live.reuploads, []);
});

test('a file brought back by the phone for a download is kept then', async () => {
  const live = runtime({
    messages: [
      message('gone', picture('gone', { declared: body('sent-again') })),
    ],
    answer: (path) =>
      path === 'gone' ? new Response(null, { status: 410 }) : undefined,
  });
  await live.until({ expired: 1 });
  assert.equal(await live.download('gone'), body('sent-again'));
  assert.deepEqual(live.reuploads, ['gone']);
  await live.until({ files: 1, expired: 0 });
});

test('the date of a link counts only when it makes sense', () => {
  const at = (expires: number) =>
    linkExpiry(picture('a', { expires }).imageMessage!, sent * 1000);
  assert.equal(at(sent * 1000 + 30 * DAY), sent * 1000 + 30 * DAY);
  assert.equal(at(sent * 1000 - DAY), null);
  assert.equal(at(sent * 1000 + 400 * DAY), null);
  assert.equal(linkExpiry(image('a').imageMessage!, sent * 1000), null);
});

test('trouble with the network is tried again later, each time after longer', async () => {
  const live = runtime({
    messages: [message('a')],
    answer: () => new Response(null, { status: 503 }),
  });
  await live.failures(1);
  live.advance(59_000);
  await live.failures(1);
  live.advance(1_000);
  await live.failures(2);
  live.advance(60_000);
  await live.failures(2);
  live.state.answer = () => undefined;
  live.advance(9 * 60_000);
  await live.until({ files: 1, queued: 0 });
});

test('content that is not what the message declares is not kept', async () => {
  const live = runtime({
    messages: [message('a', picture('a', { declared: 'something else' }))],
  });
  await live.failures(1);
  await live.until({ files: 0, queued: 1 });
  assert.deepEqual(readdirSync(join(live.directory, 'media', 'incoming')), []);
  // Who asks for it still gets what WhatsApp has, as before.
  assert.equal(await live.download('a'), body('a'));
  await live.until({ files: 0 });
});

test('a file over the limit is counted and not asked for', async () => {
  const content = picture('big');
  content.imageMessage!.fileLength = 65 * 1024 * 1024;
  const live = runtime({ messages: [message('big', content)] });
  await live.until({ tooLarge: 1, queued: 0 });
  assert.deepEqual(live.asked, []);
});

test('low disk space pauses the keeping, and nothing is deleted', async () => {
  const live = runtime({ messages: [message('a')] });
  await live.until({ files: 1 });
  live.state.free = 5 * 1024 ** 3 - 1;
  live.receive(message('b'));
  await live.until({ paused: 'low-disk', queued: 1, files: 1 });
  // Who asks still gets the file, without a copy.
  assert.equal(await live.download('b'), body('b'));
  live.state.free = 5.5 * 1024 ** 3;
  live.advance(60_000);
  await delay(20);
  await live.until({ paused: 'low-disk', files: 1 });
  live.state.free = 6 * 1024 ** 3;
  live.advance(60_000);
  await live.until({ paused: null, queued: 0, files: 2 });
});

test('a disk that refuses the copy does not harm the download', async () => {
  const directory = temporary();
  writeFileSync(join(directory, 'media'), 'in the way');
  const live = runtime({ directory, messages: [message('a')] });
  await live.until({ paused: 'storage-error', queued: 1, files: 0 });
  assert.equal(await live.download('a'), body('a'));
  rmSync(join(directory, 'media'));
  live.advance(60_000);
  await live.until({ paused: null, files: 1, queued: 0 });
});

test('media off stops the keeping over a restart, and still serves', async () => {
  const first = runtime({ messages: [message('a')] });
  await first.until({ files: 1 });
  assert.equal(
    (
      (await first.live.execute({ command: 'media', action: 'off' })) as {
        keeping: boolean;
      }
    ).keeping,
    false,
  );
  await first.close();
  const live = runtime({
    directory: first.directory,
    messages: [message('b')],
  });
  await live.until({ keeping: false, files: 1, queued: 1 });
  await delay(20);
  assert.equal(await live.download('a'), body('a'));
  assert.deepEqual(live.asked, []);
  await live.live.execute({ command: 'media', action: 'on' });
  await live.until({ keeping: true, files: 2, queued: 0 });
});

test('a damaged or missing file is noticed and brought again', async () => {
  const first = runtime({ messages: [message('a'), message('b')] });
  await first.until({ files: 2 });
  writeFileSync(kept(first.directory, body('a')), 'X'.repeat(16));
  assert.equal(await first.download('a'), body('a'));
  await first.until({ files: 2, queued: 0 });
  assert.equal(
    readFileSync(kept(first.directory, body('a')), 'utf8'),
    body('a'),
  );
  await first.close();
  // As after restoring a backup, which has no media.
  rmSync(join(first.directory, 'media'), { recursive: true });
  const live = runtime({ directory: first.directory });
  const path = kept(first.directory, body('b'));
  for (let turn = 0; turn < 300 && !existsSync(path); turn++) await delay(5);
  assert.ok(existsSync(path));
  await live.until({ files: 2, queued: 0 });
});

test('the file of a deleted message stays, hidden; one not here yet is not brought', async () => {
  const live = runtime({ messages: [message('a')] });
  await live.until({ files: 1 });
  live.state.free = 0;
  live.receive(message('b'));
  await live.until({ paused: 'low-disk', queued: 1 });
  live.events.emit('messages.delete', {
    keys: [message('a').key, message('b').key],
  });
  live.state.free = 100 * 1024 ** 3;
  live.advance(60_000);
  await live.until({ files: 1, queued: 0 });
  assert.deepEqual(live.asked, ['a']);
  assert.ok(existsSync(kept(live.directory, body('a'))));
  await assert.rejects(live.download('a'), /deletion/);
});

test('media stored by a build that did not keep them is found at the start', async () => {
  const directory = temporary();
  const store = new Store(directory);
  // The first one stored is the last to expire.
  const names = Array.from({ length: 60 }, (_, index) => `old-${index}`);
  for (const [index, name] of names.entries())
    store.observeMessage(
      message(
        name,
        picture(name, { expires: sent * 1000 + (30 * DAY - index * 1000) }),
      ),
    );
  store.close();
  const db = new DatabaseSync(join(directory, 'probe.sqlite'));
  db.exec(
    'DROP TRIGGER media_noted_insert; DROP TRIGGER media_changed; DROP TABLE media_messages; DROP TABLE media_files;',
  );
  db.close();
  mkdirSync(join(directory, 'media'));
  mkdirSync(join(directory, 'media', 'incoming'));
  writeFileSync(join(directory, 'media', 'incoming', 'half'), 'half');
  const live = runtime({ directory });
  await live.until({ files: 60, queued: 0 });
  // One at a time, what expires first before the others.
  assert.deepEqual(live.asked, names.reverse());
  assert.deepEqual(readdirSync(join(directory, 'media', 'incoming')), []);
});

test('stopping during a download leaves it for the next start', async () => {
  const first = runtime({
    messages: [message('a')],
    answer: () => new Promise(() => {}),
  });
  for (let turn = 0; turn < 300 && !first.asked.length; turn++) await delay(5);
  await first.close();
  const live = runtime({ directory: first.directory });
  await live.until({ files: 1, queued: 0 });
});

test('a backup says how many kept files it leaves out', async () => {
  const live = runtime({ messages: [message('a')] });
  await live.until({ files: 1 });
  const result = (await live.live.execute({
    command: 'backup',
    path: join(temporary(), 'copy'),
  })) as Record<string, unknown>;
  assert.deepEqual(result.mediaNotIncluded, {
    files: 1,
    bytes: body('a').length,
  });
  assert.ok((result.excluded as string[]).includes('kept-media'));
  assert.equal(result.scope, 'sqlite-only');
  assert.equal('media' in result, false);
  assert.equal(existsSync(join(String(result.directory), 'media')), false);
  // Compact output, the only one there is, shows all of it.
  assert.deepEqual(
    formatResponse('backup', { ok: true, data: result }).data,
    result,
  );
});

test('the totals carry no identity, name or hash', async () => {
  const live = runtime({ messages: [message('a')] });
  await live.until({ files: 1 });
  const text = JSON.stringify([
    await live.status(),
    await live.live.execute({ command: 'status' }),
  ]);
  for (const secret of [
    jid.slice(0, 11),
    digest(body('a')).digest('hex'),
    mediaKey.toString('base64'),
  ])
    assert.ok(!text.includes(secret), secret);
  assert.ok(!JSON.stringify(await live.status()).includes(live.directory));
});

test('a late refusal in the queue does not undo a file a download already kept', async () => {
  let refuse = (_: Response) => {};
  let first = true;
  const live = runtime({
    messages: [message('a')],
    answer: () => {
      if (!first) return undefined;
      first = false;
      return new Promise((resolve) => (refuse = resolve));
    },
  });
  await settled(() => live.asked.length === 1);
  assert.equal(await live.download('a'), body('a'));
  refuse(new Response(null, { status: 403 }));
  await delay(20);
  await live.until({ files: 1, expired: 0, queued: 0 });
  assert.equal(await live.download('a'), body('a'));
  assert.equal(live.asked.length, 2);
});

test('new media come also after the computer slept through a retry', async () => {
  const live = runtime({
    messages: [message('a')],
    answer: () => new Response(null, { status: 503 }),
  });
  await live.failures(1);
  // The clock moved, the timer did not.
  live.state.now += 3 * 3_600_000;
  live.state.answer = () => undefined;
  live.receive(message('b'));
  await live.until({ files: 2, queued: 0 });
});

test('a stored message that cannot be read does not hold the others', async () => {
  const directory = temporary();
  const store = new Store(directory);
  store.db
    .prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)')
    .run(jid, 'broken', 0, '', sent, '{"message":{"mediaKey"');
  store.close();
  const live = runtime({ directory, messages: [message('a')] });
  await live.until({ files: 1, queued: 0, paused: null });
});

test('a disk that stays in trouble is left alone, whatever arrives', async () => {
  const directory = temporary();
  writeFileSync(join(directory, 'media'), 'in the way');
  const live = runtime({ directory, messages: [message('a')] });
  await live.until({ paused: 'storage-error' });
  const before = live.asked.length;
  for (let index = 0; index < 20; index++) {
    live.receive(message(`text-${index}`, { conversation: 'Fictional' }));
    await delay(3);
  }
  assert.equal(live.asked.length, before);
  await live.until({ paused: 'storage-error' });
});

test('trouble with the kept copy never fails the download', async () => {
  const live = runtime({ messages: [message('a')] });
  await live.until({ files: 1 });
  const path = kept(live.directory, body('a'));
  rmSync(path);
  mkdirSync(path);
  assert.equal(await live.download('a'), body('a'));
  // The database refuses the record of the next one.
  const db = new DatabaseSync(join(live.directory, 'probe.sqlite'));
  db.exec('DROP TABLE media_files');
  db.close();
  live.receive(message('b'));
  assert.equal(await live.download('b'), body('b'));
});

test('a status posted in a group is not kept', async () => {
  const group = '120363000000000001@g.us';
  const post = message(
    'post',
    { groupStatusMessageV2: { message: picture('post') } },
    group,
  );
  post.key.participant = other;
  const live = runtime({ messages: [post, message('a')] });
  await live.until({ files: 1, queued: 0 });
  assert.deepEqual(live.asked, ['a']);
});

test('files that were away at one start are found again when they are back', async () => {
  const first = runtime({ messages: [message('a')] });
  await first.until({ files: 1 });
  await first.close();
  const media = join(first.directory, 'media');
  renameSync(media, `${first.directory}-away`);
  const gone = () => new Response(null, { status: 410 });
  const without = runtime({ directory: first.directory, answer: gone });
  await without.until({ files: 0, expired: 1 });
  await without.close();
  rmSync(media, { recursive: true, force: true });
  renameSync(`${first.directory}-away`, media);
  const live = runtime({ directory: first.directory, answer: gone });
  await live.until({ files: 1, expired: 0 });
  assert.deepEqual(live.asked, []);
  assert.equal(await live.download('a'), body('a'));
});

test('when WhatsApp refuses for being too much, the whole queue waits', async () => {
  const names = Array.from({ length: 20 }, (_, index) => `many-${index}`);
  const live = runtime({
    messages: names.map((name) => message(name)),
    answer: () => new Response(null, { status: 429 }),
  });
  await live.failures(1);
  live.receive(message('one-more'));
  await live.failures(1);
  live.state.answer = () => undefined;
  live.advance(60_000);
  await live.until({ files: 21, queued: 0 });
});

test('a group message stored twice, with and without its author, is kept', async () => {
  const group = '120363000000000001@g.us';
  const directory = temporary();
  const store = new Store(directory);
  const direct = message('a', picture('a'), group);
  store.observeMessage({
    ...direct,
    key: { ...direct.key, participant: other },
  });
  store.db.exec(
    "INSERT INTO messages SELECT jid,id,from_me,'',timestamp,json FROM messages",
  );
  store.close();
  const live = runtime({ directory });
  await live.until({ files: 1, queued: 0 });
});

test('a message that gets another file or a new link is looked at again', async () => {
  const live = runtime({
    messages: [message('a'), message('b')],
    answer: (path) =>
      path === 'b' ? new Response(null, { status: 403 }) : undefined,
  });
  await live.until({ files: 1, expired: 1 });
  const change = (id: string, path: string) => {
    const content = picture(path);
    if (path === 'other') content.imageMessage!.mediaKey = Buffer.alloc(32, 7);
    live.events.emit('messages.update', [
      { key: message(id).key, update: { message: content } },
    ]);
  };
  change('a', 'other');
  change('b', 'b-again');
  await live.until({ files: 3, expired: 0, queued: 0 });
  assert.equal(await live.download('a'), body('other'));
});

test('a file that never matches its message is given up soon', async () => {
  const live = runtime({
    messages: [message('a', picture('a', { declared: 'something else' }))],
  });
  for (const [turn, wait] of [60_000, 600_000].entries()) {
    await live.failures(turn + 1);
    live.advance(wait);
  }
  await live.until({ failed: 1, queued: 0 });
  assert.equal(live.asked.length, 3);
});

const status = (id: string, value: number) => ({
  key: message(id).key,
  update: { status: value },
});

test('a receipt does not bring a file up again', async () => {
  const live = runtime({
    messages: [message('kept'), message('refused')],
    answer: (path) =>
      path === 'refused' ? new Response(null, { status: 403 }) : undefined,
  });
  await live.until({ files: 1, expired: 1 });
  for (const value of [2, 3, 4]) {
    live.events.emit('messages.update', [
      status('kept', value),
      status('refused', value),
    ]);
    await live.until({ files: 1, expired: 1, queued: 0 });
    await delay(10);
  }
  assert.deepEqual(live.asked.sort(), ['kept', 'refused']);
});

test('files that always fail do not hold the ones behind them', async () => {
  const bad = Array.from({ length: 6 }, (_, index) => `bad-${index}`);
  const good = Array.from({ length: 5 }, (_, index) => `good-${index}`);
  const live = runtime({
    messages: [...bad, ...good].map((name, index) =>
      message(
        name,
        picture(name, { expires: sent * 1000 + 20 * DAY + index * 1000 }),
      ),
    ),
    answer: (path) =>
      path.startsWith('bad') ? new Response(null, { status: 500 }) : undefined,
  });
  // Ten minutes at a time, for two hours.
  for (let turn = 0; turn < 12; turn++) {
    await delay(40);
    live.advance(600_000);
  }
  await live.until({ files: 5 });
});

test('a file whose folder cannot be used waits longer each time', async () => {
  const directory = temporary();
  const folder = digest(body('a')).digest('hex').slice(0, 2);
  mkdirSync(join(directory, 'media'));
  writeFileSync(join(directory, 'media', folder), 'in the way');
  const live = runtime({ directory, messages: [message('a')] });
  for (let turn = 0; turn < 30; turn++) {
    await delay(15);
    live.advance(60_000);
  }
  await live.until({ files: 0, queued: 1 });
  assert.ok(live.asked.length <= 4, String(live.asked.length));
  live.receive(message('b'));
  live.advance(60_000);
  await live.until({ files: 1 });
});

test('a clock set back does not stretch a pause', async () => {
  const live = runtime({
    messages: [message('a')],
    answer: () => new Response(null, { status: 429 }),
  });
  await live.failures(1);
  live.state.now -= 30 * 3_600_000;
  live.state.answer = () => undefined;
  live.receive(message('b'));
  await live.until({ files: 2, queued: 0, retryAt: null });
});

test('a message that changes during its download is not judged by the old one', async () => {
  const waiting = new Map<string, (response: Response | undefined) => void>();
  const live = runtime({
    messages: [message('a'), message('b')],
    answer: (path) =>
      path === 'a' || path === 'b'
        ? new Promise((resolve) => waiting.set(path, resolve))
        : undefined,
  });
  await settled(() => waiting.size > 0);
  const change = (id: string, content: proto.IMessage) =>
    live.events.emit('messages.update', [
      { key: message(id).key, update: { message: content } },
    ]);
  const newLink = picture('new-link', { declared: body('new-link') });
  const newFile = picture('new-file');
  for (const [id, content, answer] of [
    ['a', newFile, undefined],
    ['b', newLink, new Response(null, { status: 403 })],
  ] as const) {
    await settled(() => waiting.has(id));
    change(id, content);
    await delay(20);
    waiting.get(id)!(answer);
  }
  await live.until({ files: 2, expired: 0, queued: 0 });
  assert.equal(await live.download('a'), body('new-file'));
  assert.equal(await live.download('b'), body('new-link'));
});

test('one bad transfer after trouble with the network does not give a file up', async () => {
  const live = runtime({
    messages: [message('a')],
    answer: () => new Response(null, { status: 503 }),
  });
  await live.failures(1);
  live.advance(60_000);
  await live.failures(2);
  live.state.answer = () => new Response(Buffer.alloc(64));
  live.advance(600_000);
  await live.failures(3);
  live.state.answer = () => undefined;
  live.advance(3_600_000);
  await live.until({ files: 1, failed: 0 });
});

test('media without a link are given up without asking', async () => {
  const content = picture('a');
  delete content.imageMessage!.url;
  const live = runtime({ messages: [message('a', content)] });
  await live.until({ failed: 1, queued: 0 });
  assert.deepEqual(live.asked, []);
});

const deleteAll = (
  runtime: ReturnType<typeof createRuntime>,
  confirmFiles: number,
) => runtime.execute({ command: 'media', action: 'delete-all', confirmFiles });

test('deleting every kept file needs their exact number, and they do not come back', async () => {
  const first = runtime({ messages: [message('a'), message('b')] });
  await first.until({ files: 2 });
  writeFileSync(join(first.directory, 'media', 'notes'), 'not a kept file');
  await assert.rejects(deleteAll(first.live, 1), (error: CommandError) => {
    assert.equal(error.code, 'PRECONDITION_FAILED');
    assert.deepEqual(error.details, { reason: 'confirm-files', files: 2 });
    return true;
  });
  await first.until({ files: 2, keeping: true });
  const result = (await deleteAll(first.live, 2)) as Record<string, unknown>;
  assert.equal(result.deletedFiles, 2);
  assert.equal(result.deletedBytes, body('a').length * 2);
  await first.until({ files: 0, bytes: 0, deleted: 2, keeping: false });
  assert.equal(existsSync(kept(first.directory, body('a'))), false);
  const away = join(first.directory, 'media-deleted');
  const [folder] = readdirSync(away);
  assert.deepEqual(readdirSync(join(away, folder!)), ['notes']);
  // The messages stay, and WhatsApp still has the file.
  assert.equal(await first.download('a'), body('a'));
  await first.close();

  const live = runtime({ directory: first.directory });
  await live.live.execute({ command: 'media', action: 'on' });
  live.receive(message('c'));
  await live.until({ files: 1, deleted: 2, queued: 0 });
  assert.deepEqual(live.asked, ['c']);
});

test('a file on its way when everything is deleted is not kept', async () => {
  let release = () => {};
  const live = runtime({
    messages: [message('a')],
    answer: () =>
      new Promise((resolve) => (release = () => resolve(undefined))),
  });
  await settled(() => live.asked.length === 1);
  const download = live.download('a');
  await settled(() => live.asked.length === 2);
  await deleteAll(live.live, 0);
  release();
  assert.equal(await download, body('a'));
  await live.until({ files: 0, keeping: false });
  assert.equal(existsSync(kept(live.directory, body('a'))), false);
});

test('a deletion that failed ends later, and never takes what was kept after it', async () => {
  const first = runtime({ messages: [message('a'), message('b')] });
  await first.until({ files: 2 });
  // A folder in place of a file cannot be unlinked; the other file goes all the same.
  const path = kept(first.directory, body('a'));
  rmSync(path);
  mkdirSync(path);
  writeFileSync(join(path, 'inside'), '');
  await assert.rejects(deleteAll(first.live, 2), (error: CommandError) => {
    assert.equal(error.code, 'LOCAL_STATE');
    assert.ok(!error.message.includes(first.directory));
    return true;
  });
  const away = join(first.directory, 'media-deleted');
  const left = () =>
    readdirSync(away, { recursive: true, withFileTypes: true })
      .filter((entry) => /^[0-9a-f]{64}$/.test(entry.name))
      .map((entry) => entry.name);
  assert.deepEqual(left(), [digest(body('a')).digest('hex')]);
  await first.live.execute({ command: 'media', action: 'on' });
  first.receive(message('precious'));
  await first.until({ files: 1 });
  const copy = join(temporary(), 'copy');
  await first.live.execute({ command: 'backup', path: copy, withMedia: true });
  await first.close();
  const obstacle = readdirSync(away)[0]!;
  rmSync(join(away, obstacle, left()[0]!.slice(0, 2), left()[0]!, 'inside'));
  rmSync(join(away, obstacle, left()[0]!.slice(0, 2), left()[0]!), {
    recursive: true,
  });

  for (const directory of [first.directory, copy]) {
    if (directory === copy) rmSync(join(copy, 'backup.pending.json'));
    const live = runtime({ directory, connect: false });
    await delay(50);
    await live.until({ files: 1 });
    assert.equal(await live.download('precious'), body('precious'));
    await live.close();
  }
  assert.equal(existsSync(away), false);
});

test('a deleted file does not come back with a new link', async () => {
  const live = runtime({ messages: [message('a')] });
  await live.until({ files: 1 });
  await deleteAll(live.live, 1);
  await live.live.execute({ command: 'media', action: 'on' });
  live.events.emit('messages.update', [
    { key: message('a').key, update: { message: picture('new-link') } },
  ]);
  await delay(30);
  await live.until({ files: 0, deleted: 1, queued: 0 });
  assert.deepEqual(live.asked, ['a']);
});

test('a backup whose directory goes away during the copy is not complete', async () => {
  const names = Array.from({ length: 30 }, (_, index) => `many-${index}`);
  const live = runtime({ messages: names.map((name) => message(name)) });
  await live.until({ files: 30 });
  const directory = join(temporary(), 'copy');
  const work = live.live.execute({
    command: 'backup',
    path: directory,
    withMedia: true,
  });
  const refused = assert.rejects(work, /did not complete/);
  while (!existsSync(join(directory, 'media'))) await delay(0);
  renameSync(directory, `${directory}-moved`);
  await refused;
  assert.equal(existsSync(join(directory, 'backup.json')), false);
});

test('a backup with media has a checked copy of each file, and restores whole', async () => {
  const live = runtime({
    messages: [message('a'), message('b'), message('c')],
  });
  await live.until({ files: 3 });
  // One unreadable and one damaged: the backup says so instead of failing.
  rmSync(kept(live.directory, body('b')));
  mkdirSync(kept(live.directory, body('b')));
  writeFileSync(kept(live.directory, body('c')), 'damaged');
  const directory = join(temporary(), 'copy');
  const run = () =>
    live.live.execute({ command: 'backup', path: directory, withMedia: true });
  live.state.free = 1024 ** 3;
  await assert.rejects(run(), /free disk space/);
  assert.equal(existsSync(directory), false);
  live.state.free = 100 * 1024 ** 3;
  const result = (await run()) as Record<string, unknown>;
  assert.equal(result.scope, 'sqlite-and-media');
  const bytes = body('a').length;
  assert.deepEqual(result.media, { files: 1, bytes });
  assert.deepEqual(result.mediaNotIncluded, { files: 2, bytes: bytes * 2 });
  assert.ok(!(result.excluded as string[]).includes('kept-media'));
  assert.deepEqual(
    JSON.parse(readFileSync(join(directory, 'backup.json'), 'utf8')),
    result,
  );
  const copy = kept(directory, body('a'));
  assert.equal(readFileSync(copy, 'utf8'), body('a'));
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.equal(existsSync(kept(directory, body('c'))), false);
  await live.close();

  const target = join(temporary(), 'recovered');
  const guide = readFileSync('docs/operations/backup.md', 'utf8');
  const script = /<<'JS'\n([\s\S]*?)\nJS\n/.exec(guide)![1]!;
  const node = (...args: string[]) =>
    execFileSync(process.execPath, ['--input-type=module', '-', ...args], {
      input: script,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  node(directory, target);
  const restored = runtime({ directory: target, connect: false });
  assert.equal(await restored.download('a'), body('a'));
  // A copy that went bad is refused.
  writeFileSync(copy, 'damaged');
  assert.throws(() => node(directory, join(temporary(), 'other')), /mismatch/);
});

test('a stop ends a backup with media, which stays incomplete', async () => {
  const live = runtime({ messages: [message('a')] });
  await live.until({ files: 1 });
  const directory = join(temporary(), 'copy');
  const work = live.live.execute({
    command: 'backup',
    path: directory,
    withMedia: true,
  });
  const refused = assert.rejects(work, /did not complete/);
  await assert.rejects(deleteAll(live.live, 1), /backup is copying/);
  await live.close();
  await refused;
  assert.equal(existsSync(join(directory, 'backup.json')), false);
});

test('the command line passes the number to delete as it was written, or refuses', () => {
  const words = ['media', 'delete-all'];
  assert.deepEqual(commandOf('media', words, { 'confirm-files': '97' }), {
    command: 'media',
    action: 'delete-all',
    confirmFiles: 97,
  });
  for (const value of [undefined, '', '-1', '1.5', 'all'])
    assert.throws(
      () =>
        commandOf(
          'media',
          words,
          value === undefined ? {} : { 'confirm-files': value },
        ),
      /requires --confirm-files/,
    );
  assert.deepEqual(
    commandOf('backup', ['backup'], { out: '/x', 'with-media': true }),
    { command: 'backup', path: '/x', withMedia: true },
  );
});
