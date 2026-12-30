import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { MediaStream } from '../src/media.js';
import type { Command } from '../src/protocol.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import { encrypted } from './fixtures/media-files.js';
import { opus } from './fixtures/sounds.js';
import { canvas, chunk, webp } from './fixtures/stickers.js';
import {
  collection,
  favorite,
  hashOf,
  jid,
  NOW,
  reuploaded,
  soundOf,
  stickerMessage,
  stickerRuntime,
} from './fixtures/sticker-runtime.js';

process.umask(0o077);
const HOUR = 60 * 60_000;
const sticker = (name: string) =>
  webp(canvas(2), chunk('EXIF', Buffer.from(name)));
/** The hash that a record has of its file as WhatsApp holds it. */
const closed = async (file: Buffer) => ({
  fileEncSha256: createHash('sha256')
    .update(await encrypted(file, 'sticker'))
    .digest(),
});
/** The record names the first one, and WhatsApp has the second one under it. */
const [first, now] = [sticker('first'), sticker('written again')];
const name = hashOf(first);

function running(
  t: TestContext,
  options: Parameters<typeof stickerRuntime>[0] = {},
) {
  const runtime = stickerRuntime(options);
  t.after(runtime.close);
  return runtime;
}
type Runtime = ReturnType<typeof stickerRuntime>;
const drawn = async (runtime: Runtime, one: string) => {
  const stream = (await runtime.execute({
    command: 'download',
    sticker: one,
    stream: true,
  })) as MediaStream;
  const chunks: Buffer[] = [];
  for await (const part of stream.chunks()) chunks.push(part);
  return Buffer.concat(chunks);
};
/** What a client that draws the chat is told of the only sticker there. */
const mark = async (runtime: Runtime) =>
  (
    (await runtime.execute({
      ...{ command: 'messages', jid, limit: 9, offset: 0 },
      include: ['media-preview'],
    } as Command)) as { media: { sticker?: object } | null }[]
  ).flatMap(({ media }) => media?.sticker ?? [])[0];
const change = async (
  runtime: Runtime,
  key: string,
  value: boolean,
  what: object,
) =>
  (await runtime.execute({
    ...{ command: 'favorite-sticker', key, value },
    ...what,
  } as Command)) as RequestRecord;
const whole = ({ known, coming }: { known: boolean; coming: number }) =>
  known && !coming;

test('a favorite whose file has another hash than its name is the one that its record points to', async (t) => {
  const server = collection();
  await server.add(
    favorite(first, 'now', {
      ...(await closed(now)),
      audio: soundOf(opus('song', 3), 'audio-song', 3),
    }),
  );
  const runtime = running(t, {
    server,
    files: { now, shown: now, 'audio-song': opus('song', 3) },
    messages: [
      {
        key: { remoteJid: jid, id: 'hello', fromMe: false },
        messageTimestamp: NOW / 1000,
        message: { conversation: 'Hello' },
      },
    ],
  });
  const { items } = await runtime.until(({ items }) =>
    Boolean(items?.[0]?.sound && items[0].sound.kept),
  );
  assert.partialDeepStrictEqual(items, [
    { sha256: name, bytes: now.length, kept: true },
  ]);
  assert.deepEqual(runtime.phoned, []);
  assert.deepEqual(await drawn(runtime, name), now);

  // It goes by its name, and its key is of that same request.
  const send = () =>
    runtime.execute({
      command: 'send-sticker',
      jid,
      key: 's',
      sticker: name,
    }) as Promise<RequestRecord>;
  assert.partialDeepStrictEqual((await send()).operation, {
    sha256: name,
    bytes: now.length,
    sound: { sha256: hashOf(opus('song', 3)) },
  });
  await send();
  assert.equal(runtime.sent.length, 1);

  // The same picture in a message is that favorite, with its sound.
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [stickerMessage('shown', now, 9, { accessibilityLabel: 'Sun' })],
  });
  assert.deepEqual(await mark(runtime), { sha256: name, favorite: true });
  assert.partialDeepStrictEqual((await runtime.recent()).items[0], {
    sha256: name,
    sound: { seconds: 3 },
  });
  for (let turn = 0; ; turn++) {
    const [one] = (await runtime.favorites()).items!;
    if (one!.label === 'Sun') break;
    assert.ok(turn < 500);
    await delay(5);
  }

  // Whichever way it is told, WhatsApp's own record changes, and no other appears.
  const message = { jid, target: { id: 'shown', fromMe: true } };
  const index = Buffer.from(name, 'hex').toString('base64');
  const steps: [string, boolean, object][] = [
    ['out', false, message],
    ['in', true, message],
    ['out by file', false, { sticker: hashOf(now) }],
    ['in by file', true, { sticker: hashOf(now) }],
    ['out by name', false, { sticker: name }],
    ['in by name', true, { sticker: name }],
  ];
  for (const [key, value, what] of steps) {
    await change(runtime, key, value, what);
    await change(runtime, key, value, what);
    const patch = runtime.patches.at(-1)!;
    assert.equal(patch.index[1], index);
    assert.equal(patch.syncAction.stickerAction!.isFavorite, value);
    assert.deepEqual(await mark(runtime), {
      sha256: name,
      favorite: value,
    });
    const { items } = await runtime.until(whole);
    assert.deepEqual(
      items!.map(({ sha256 }) => sha256),
      value ? [name] : [],
    );
  }
  assert.equal(runtime.patches.length, steps.length);
  // Nothing was brought again for that.
  assert.deepEqual(
    runtime.asked.filter((one) => one === 'now'),
    ['now'],
  );
});

test('the recent ones name a favorite as the favorites do, once, with its file', async (t) => {
  const server = collection();
  await server.add(favorite(first, 'now', await closed(now)));
  const runtime = running(t, {
    server,
    files: { now, before: first, shown: now, other: sticker('other') },
    messages: [
      stickerMessage('before', first, 1),
      stickerMessage('other', sticker('other'), 2),
      stickerMessage('shown', now, 3, { accessibilityLabel: 'Sun' }),
    ],
  });
  const { items } = await runtime.until(({ items }) => items?.length === 1);
  for (let turn = 0; ; turn++) {
    const { files } = (await runtime.execute({
      command: 'media',
      action: 'status',
    })) as { files: number };
    if (files === 3) break;
    assert.ok(turn < 500);
    await delay(5);
  }
  const recent = await runtime.recent();
  assert.deepEqual(
    recent.items.map(({ sha256 }) => sha256),
    [items![0]!.sha256, hashOf(sticker('other'))],
  );
  const [shown] = recent.items;
  assert.partialDeepStrictEqual(shown, {
    sha256: name,
    kept: true,
    label: 'Sun',
    sound: false,
  });
  assert.equal((await drawn(runtime, name)).length, shown!.bytes);
  // One that comes twice does not count twice for the limit.
  assert.equal((await runtime.recent(2)).truncated, false);
});

test('of two favorites with the same file, the one that is named changes', async (t) => {
  const audio = soundOf(opus('song', 3), 'audio-song', 3);
  const server = collection();
  await server.add(
    favorite(first, 'now', { ...(await closed(now)), audio }),
    favorite(now, 'now', { ...(await closed(now)), audio }),
  );
  const runtime = running(t, {
    server,
    files: { now, shown: now, 'audio-song': opus('song', 3) },
    messages: [stickerMessage('shown', now, 1, { audioMessage: audio })],
  });
  await runtime.until(({ items }) => items?.length === 2);
  for (const value of [false, true]) {
    await change(runtime, String(value), value, { sticker: name });
    assert.equal(
      runtime.patches.at(-1)!.index[1],
      Buffer.from(name, 'hex').toString('base64'),
    );
    const { items } = await runtime.until(whole);
    assert.equal(items!.length, value ? 2 : 1);
  }
});

test('a link that brings another file is refused, whatever a message or the phone says of it', async (t) => {
  const [wrong, a, b, c] = ['wrong', 'a', 'b', 'c'].map(sticker) as [
    Buffer,
    Buffer,
    Buffer,
    Buffer,
  ];
  const server = collection();
  const sealed = await closed(now);
  await server.add(
    favorite(a, 'a', sealed),
    // Only the name can tell of this one.
    favorite(b, 'b', { fileEncSha256: null }),
    favorite(c, 'c', sealed),
  );
  const runtime = running(t, {
    server,
    files: { a: wrong, b: now, c: 410, told: wrong, phone: wrong, again: now },
    messages: [stickerMessage('told', a, 1, sealed)],
  });
  // The phone gives a new link to each: only the last one is to the file of the record.
  runtime.state.phone = (sha256) =>
    sha256 === hashOf(c)
      ? reuploaded(c, 'again')
      : reuploaded(sha256 === hashOf(a) ? a : b, 'phone', sealed);
  const { items, unavailable } = await runtime.until(
    (answer) => whole(answer) && answer.items!.length > 0,
  );
  assert.deepEqual(
    items!.map(({ sha256 }) => sha256),
    [hashOf(c)],
  );
  assert.equal(unavailable, 2);
  assert.ok(runtime.asked.includes('told'));
  assert.equal(runtime.asked.filter((one) => one === 'phone').length, 2);
});

test('the file of such a favorite goes with delete-all, comes back by a message and survives a restart', async (t) => {
  const server = collection();
  await server.add(favorite(first, 'now', await closed(now)));
  const runtime = running(t, { server, files: { now, shown: now } });
  await runtime.until(({ items }) => items?.length === 1);
  await runtime.execute({
    command: 'media',
    action: 'delete-all',
    confirmFiles: 1,
  });
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    items: [],
    unavailable: 1,
  });
  await runtime.execute({ command: 'media', action: 'on' });
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [stickerMessage('shown', now, 1)],
  });
  await runtime.until(({ items }) => items?.length === 1);
  await runtime.close();
  const { directory } = runtime;
  const again = running(t, { directory, server, connect: false });
  assert.deepEqual(await drawn(again, name), now);
  assert.equal(runtime.asked.filter((one) => one === 'now').length, 1);
});

test('one that an older build gave up for its hash comes back by itself, without the phone', async (t) => {
  const server = collection();
  await server.add(
    favorite(first, 'now', await closed(now)),
    favorite(sticker('gone'), 'gone'),
  );
  const old = running(t, { server, files: { now: 410 } });
  await old.until(({ known, unavailable }) => known && unavailable === 2);
  while (old.phoned.length < 1) await delay(5);
  await old.close();
  // As that build left it: given up by its link, and asked for.
  const store = new Store(old.directory);
  store.db.exec(
    "DELETE FROM values_store WHERE category='favorite-stickers' AND id='by-record'",
  );
  store.close();
  const { directory } = old;
  const runtime = running(t, { directory, server, files: { now } });
  runtime.advance(HOUR);
  const { items } = await runtime.until(
    (answer) => whole(answer) && answer.items!.length === 1,
  );
  assert.equal(items![0]!.sha256, name);
  runtime.advance(HOUR);
  await delay(20);
  assert.deepEqual(runtime.phoned, []);
});
