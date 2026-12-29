import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chatModificationToAppPatch, proto } from 'baileys';
import type { WAMessage } from 'baileys';
import type { MediaStream } from '../src/media.js';
import { parseCommand } from '../src/protocol.js';
import type { RequestRecord } from '../src/store.js';
import { animated, canvas, chunk, still, webp } from './fixtures/stickers.js';
import {
  collection,
  favorite,
  hashOf,
  jid,
  NOW,
  stickerMessage,
  stickerRuntime,
} from './fixtures/sticker-runtime.js';
import { fakeDaemon, runCli, tempDir } from './helpers.js';

process.umask(0o077);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** As many different stickers as a test needs. */
const sticker = (name: string) =>
  webp(canvas(2), chunk('EXIF', Buffer.from(name)));

function running(
  t: TestContext,
  options: Parameters<typeof stickerRuntime>[0] = {},
) {
  const runtime = stickerRuntime(options);
  t.after(runtime.close);
  return runtime;
}
const hello: WAMessage = {
  key: { remoteJid: jid, id: 'hello', fromMe: false },
  messageTimestamp: NOW / 1000,
  message: { conversation: 'Hello' },
};
const read = async (stream: unknown) => {
  const chunks: Buffer[] = [];
  for await (const part of (stream as MediaStream).chunks()) chunks.push(part);
  return Buffer.concat(chunks);
};
/** The same MAC, over a content that does not open any more. */
const damaged = (snapshot: proto.SyncdSnapshot) => {
  const { value } = snapshot.records[0]!;
  value!.blob = Buffer.from(value!.blob!);
  value!.blob[20]! ^= 1;
  return snapshot;
};
/** An answer of WhatsApp that a test gives when it wants. */
function held<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}
const names = (items: { sha256: string }[] | null) =>
  items?.map(({ sha256 }) => sha256);

test('the favorites from before are read once, checked, and kept as files; nothing is written', async (t) => {
  const server = collection();
  const [removed, readded, late] = ['removed', 'readded', 'late'].map(sticker);
  await server.add(
    favorite(still(), 'still', {}, NOW - 9),
    chatModificationToAppPatch({ archive: true, lastMessages: [] }, jid),
    favorite(removed!, 'removed'),
    favorite(removed!, 'removed', { isFavorite: false }),
    favorite(sticker('lottie'), 'lottie', { mimetype: 'application/was' }),
    favorite(sticker('sound'), 'sound'),
    // As some of a real account.
    favorite(sticker('unlinked'), 'unlinked', {
      directPath: null,
      mediaKey: null,
    }),
    favorite(sticker('expired'), 'expired'),
    favorite(sticker('other'), 'other'),
    favorite(readded!, 'readded', { isFavorite: false }),
    favorite(animated, 'kept', {}, NOW - 5),
    favorite(late!, 'late', {}, NOW - 1),
    favorite(readded!, 'readded', {}, NOW - 2),
  );
  const runtime = running(t, {
    server,
    messages: [
      stickerMessage('kept', animated, 1, { accessibilityLabel: 'A robot' }),
      stickerMessage('sound', sticker('sound'), 0, {
        audioMessage: { mimetype: 'audio/mp4' },
      }),
    ],
    files: {
      kept: animated,
      sound: sticker('sound'),
      still: still(),
      readded: readded!,
      late: late!,
      expired: 410,
      other: still(),
    },
  });
  // A copy of the collection, and one page for each change after it.
  runtime.state.snapshot = 11;
  const files = async () =>
    (await runtime.execute({ command: 'media', action: 'status' })) as {
      files: number;
    };
  while ((await files()).files < 2) await delay(5);

  const first = await runtime.favorites();
  assert.deepEqual(first, {
    list: 'favorites',
    source: 'app-state',
    known: false,
    items: null,
    truncated: false,
    reading: true,
    reason: null,
    coming: 0,
    unavailable: 0,
  });
  const done = await runtime.until(({ known, coming }) => known && !coming);
  const row = (file: Buffer, moves: boolean, label: string | null = null) => ({
    sha256: hashOf(file),
    animated: moves,
    bytes: file.length,
    kept: true,
    label,
  });
  assert.deepEqual(done, {
    ...first,
    known: true,
    reading: false,
    items: [
      row(late!, true),
      row(readded!, true),
      row(animated, true, 'A robot'),
      row(still(), false),
    ],
    unavailable: 5,
  });
  assert.partialDeepStrictEqual(await runtime.favorites(1), {
    items: [{ sha256: hashOf(late!) }],
    truncated: true,
  });
  // The one of a message was here, and what cannot be drawn is not asked for.
  assert.deepEqual(runtime.asked.toSorted(), [
    'expired',
    'kept',
    'late',
    'other',
    'readded',
    'sound',
    'still',
  ]);
  assert.equal(runtime.queries.length, 3);
  // Totals alone, for who checks it with a real account.
  assert.deepEqual(
    (await runtime.journal()).filter((entry) => 'read' in entry),
    [
      {
        list: 'favorites',
        read: { complete: true, records: 11, mismatches: 0, favorites: 9 },
      },
    ],
  );
});

test('a reading that fails says so, rests, and never passes for an empty list', async (t) => {
  const server = collection();
  await server.add(
    favorite(still(), 'still'),
    favorite(animated, 'animated', { isFavorite: false }),
  );
  const runtime = running(t, { server, files: { still: still() } });
  const failures = async () =>
    (await runtime.journal()).flatMap(({ read }) =>
      read ? [(read as { cause?: string }).cause] : [],
    );
  const failed = async (cause: string) => {
    const before = (await failures()).length;
    assert.equal((await runtime.favorites()).reading, true);
    const answer = await runtime.until(({ reading }) => !reading);
    assert.partialDeepStrictEqual(answer, {
      known: false,
      items: null,
      reason: 'read-failed',
    });
    assert.deepEqual((await failures()).slice(before), [cause]);
    // It is not asked again before its time.
    const asked = runtime.queries.length;
    await runtime.favorites();
    assert.equal(runtime.queries.length, asked);
    runtime.advance(60 * MINUTE);
  };
  // The hash of the collection is still right.
  runtime.state.change = damaged;
  await failed('other');
  // A record that is missing would be a favorite that nobody hears of.
  runtime.state.change = (snapshot) =>
    proto.SyncdSnapshot.fromObject({
      ...snapshot,
      records: snapshot.records.slice(1),
    });
  await failed('hash-mismatch');
  runtime.state.change = (snapshot) => {
    for (const { keyId } of [snapshot, ...snapshot.records])
      keyId!.id = Buffer.from('ANOTHER-KEY');
    return snapshot;
  };
  await failed('missing-key');
  runtime.state.change = (snapshot) => snapshot;
  runtime.state.answer = (answer) => ({
    ...answer,
    attrs: { ...answer.attrs, type: 'error' },
    content: [{ tag: 'error', attrs: { code: '429' } }],
  });
  await failed('code-429');
  runtime.state.answer = (answer) => ({ ...answer, content: [] });
  await failed('other');

  // What came by itself is shown, still without passing for the whole.
  runtime.state.hold = new Promise(() => {});
  runtime.notify(server.version, favorite(still(), 'still'));
  assert.partialDeepStrictEqual(
    await runtime.until(({ items }) => items?.length === 1),
    { known: false, reading: true },
  );
});

test('a change that declares a wrong hash does not hide the favorites, and a missing record still does', async (t) => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(sticker) as [
    Buffer,
    Buffer,
    Buffer,
    Buffer,
  ];
  const files = { a, b, c, d };
  const server = collection();
  await server.add(favorite(a, 'a', {}, NOW - 9));
  await server.addMistaken(favorite(b, 'b', {}, NOW - 8));
  await server.add(favorite(c, 'c', {}, NOW - 7));
  const read = async (runtime: ReturnType<typeof running>) =>
    (await runtime.journal()).flatMap((entry) => entry.read ?? []);
  const done = { complete: true, mismatches: 1 };

  // One in the middle, and the last one: the snapshot before them agrees.
  const middle = running(t, { server, files });
  middle.state.snapshot = 1;
  const all = await middle.until(({ known, coming }) => known && !coming);
  assert.deepEqual(names(all.items), [c, b, a].map(hashOf));
  assert.deepEqual(await read(middle), [{ ...done, records: 3, favorites: 3 }]);
  await middle.close();
  await server.addMistaken(favorite(d, 'd', {}, NOW - 6));
  const last = running(t, { server, files });
  last.state.snapshot = 3;
  await last.until(({ items }) => items?.length === 4);
  assert.deepEqual(await read(last), [{ ...done, records: 4, favorites: 4 }]);
  await last.close();

  // A copy that ends in one agrees with nothing, until a later change does.
  const ends = running(t, { server, files });
  const partial = await ends.until(({ items }) => items?.length === 4);
  assert.partialDeepStrictEqual(partial, {
    known: false,
    reason: 'read-failed',
  });
  assert.partialDeepStrictEqual(await read(ends), [
    { complete: false, cause: 'hash-mismatch', favorites: 4 },
  ]);
  ends.state.snapshot = 4;
  await server.add(chatModificationToAppPatch({ pin: true }, jid));
  ends.advance(60 * MINUTE);
  await ends.until(({ known }) => known);
  assert.partialDeepStrictEqual((await read(ends)).at(-1), done);
  await ends.close();

  // The change itself must be whole, whatever its hash says.
  const cut = running(t, { server, files });
  cut.state.snapshot = 1;
  cut.state.changePatch = (patch) => {
    if (Number(patch.version!.version) === 2) patch.mutations = [];
    return patch;
  };
  await cut.favorites();
  await cut.until(({ reading }) => !reading);
  assert.partialDeepStrictEqual(await cut.favorites(), {
    known: false,
    items: null,
  });
  // Nor does a hash that agrees later speak for a record that does not open.
  cut.state.snapshot = 4;
  cut.state.change = damaged;
  cut.advance(60 * MINUTE);
  await cut.favorites();
  await cut.until(({ reading }) => !reading);
  assert.deepEqual((await read(cut)).at(-1), {
    complete: false,
    cause: 'other',
  });
});

test('without a connection the favorites are not known, and the recent ones are listed', async (t) => {
  const first = running(t, { messages: [stickerMessage('one', still(), 1)] });
  await first.close();
  const offline = running(t, { directory: first.directory, connect: false });
  assert.partialDeepStrictEqual(await offline.favorites(), {
    known: false,
    items: null,
    reading: false,
    reason: 'not-connected',
  });
  assert.deepEqual(names((await offline.recent()).items), [hashOf(still())]);
});

test('each later change is followed in the order of WhatsApp, also after a restart', async (t) => {
  const server = collection();
  await server.add(favorite(still(), 'still'));
  const files = { still: still(), animated };
  const runtime = running(t, { server, files });
  await runtime.until(({ items }) => items?.length === 1);
  runtime.notify(4, favorite(animated, 'animated', {}, NOW + 1));
  assert.deepEqual(
    names((await runtime.until(({ items }) => items?.length === 2)).items),
    [hashOf(animated), hashOf(still())],
  );
  const before = (await runtime.journal()).length;
  runtime.notify(5, favorite(still(), 'still', { isFavorite: false }));
  // From before what is known, and another collection.
  runtime.notify(3, favorite(animated, 'animated', { isFavorite: false }));
  runtime.notify(9, {
    ...favorite(animated, 'animated', { isFavorite: false }),
    type: 'regular_high',
  });
  assert.deepEqual(names((await runtime.favorites()).items), [
    hashOf(animated),
  ]);
  assert.ok((await runtime.journal()).length > before);
  await runtime.close();

  const again = running(t, { directory: runtime.directory, server, files });
  assert.partialDeepStrictEqual(await again.favorites(), {
    known: true,
    items: [{ sha256: hashOf(animated) }],
  });
  assert.equal(again.queries.length, 0);
  assert.deepEqual(again.asked, []);
});

test('a file that WhatsApp does not give now is tried again, and then given up', async (t) => {
  const server = collection();
  await server.add(favorite(still(), 'still'));
  const files: Record<string, Buffer | number> = { still: 503 };
  const runtime = running(t, { server, files });
  for (const [turn, wait] of [
    MINUTE,
    10 * MINUTE,
    60 * MINUTE,
    6 * 60 * MINUTE,
    DAY,
  ].entries()) {
    while (runtime.asked.length <= turn) {
      await runtime.favorites();
      await delay(5);
    }
    await delay(20);
    assert.partialDeepStrictEqual(await runtime.favorites(), {
      items: [],
      coming: 1,
    });
    assert.equal(runtime.asked.length, turn + 1);
    runtime.advance(wait);
  }
  await runtime.until(({ unavailable }) => unavailable === 1);
  // A message brings the same file later.
  files.message = still();
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [stickerMessage('message', still(), 1, {}, false)],
  });
  await runtime.until(({ items }) => items?.length === 1);
});

test('media off is not for the favorites: only a full disk holds their files', async (t) => {
  const server = collection();
  await server.add(favorite(still(), 'still'));
  const runtime = running(t, { server, files: { still: still(), animated } });
  const status = async () =>
    (await runtime.execute({ command: 'media', action: 'status' })) as object;
  await runtime.execute({ command: 'media', action: 'off' });
  await runtime.until(({ items }) => items?.length === 1);
  // What a message brings is still not kept.
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [stickerMessage('ordinary', sticker('ordinary'), 1, {}, false)],
  });
  runtime.state.free = 5 * 1024 ** 3 - 1;
  runtime.notify(2, favorite(animated, 'animated'));
  await delay(20);
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    coming: 1,
    reason: 'not-keeping',
  });
  assert.deepEqual(runtime.asked, ['still']);
  runtime.state.free = 6 * 1024 ** 3;
  await runtime.until(({ items }) => items?.length === 2);
  assert.partialDeepStrictEqual(await status(), {
    keeping: false,
    files: 2,
    bytes: still().length + animated.length,
    queued: 1,
  });
  assert.deepEqual(runtime.asked, ['still', 'animated']);
});

test('media delete-all takes the favorites too, also those on their way, and they do not come back', async (t) => {
  const [moving, failing, waiting, gone] = [
    'moving',
    'failing',
    'waiting',
    'gone',
  ].map(sticker);
  const server = collection();
  await server.add(
    favorite(still(), 'still', {}, NOW + 3),
    favorite(moving!, 'moving', {}, NOW + 2),
    favorite(waiting!, 'waiting', {}, NOW + 1),
  );
  const arrival = held<Buffer>();
  const failure = held<number>();
  const refusal = held<number>();
  const runtime = running(t, {
    server,
    files: {
      still: still(),
      moving: arrival.promise,
      waiting: waiting!,
      failing: failure.promise,
      gone: refusal.promise,
      renewed: gone!,
    },
  });
  const deleteAll = (confirmFiles: number) =>
    runtime.execute({ command: 'media', action: 'delete-all', confirmFiles });
  const asked = async (count: number) => {
    for (let turn = 0; turn < 500 && runtime.asked.length < count; turn++)
      await delay(5);
    assert.equal(runtime.asked.length, count);
  };
  await runtime.until(({ items }) => items?.length === 1);
  await asked(2);
  await deleteAll(1);
  arrival.resolve(moving!);
  await delay(20);
  const none = { known: true, items: [], coming: 0, reason: null };
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    ...none,
    unavailable: 3,
  });
  // One whose download fails after the deletion is not tried again either.
  runtime.notify(4, favorite(failing!, 'failing'));
  await asked(3);
  await deleteAll(0);
  failure.resolve(500);
  await delay(20);
  // Nor one that WhatsApp refuses after the deletion.
  runtime.notify(5, favorite(gone!, 'gone'));
  await asked(4);
  await deleteAll(0);
  refusal.resolve(404);
  await delay(20);
  await runtime.execute({ command: 'media', action: 'on' });
  runtime.advance(DAY);
  await delay(20);
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    ...none,
    unavailable: 5,
  });
  assert.deepEqual(runtime.asked, ['still', 'moving', 'failing', 'gone']);
  assert.partialDeepStrictEqual(
    await runtime.execute({ command: 'media', action: 'status' }),
    { files: 0, bytes: 0 },
  );
  // Nor does a new link bring one back. Whoever adds it again wants it again.
  // The newest is brought first, so the new link would be asked for before the other.
  runtime.notify(6, favorite(gone!, 'renewed', {}, NOW + 9));
  runtime.notify(7, favorite(still(), 'still', { isFavorite: false }));
  runtime.notify(8, favorite(still(), 'still'));
  await runtime.until(({ items }) => items?.length === 1);
  assert.deepEqual(runtime.asked.slice(4), ['still']);
});

test('media delete-all while a favorite is being written is no trouble with the disk', async (t) => {
  const server = collection();
  await server.add(favorite(still(), 'still'));
  const runtime = running(t, { server, files: { still: still(), animated } });
  await runtime.until(({ items }) => items?.length === 1);
  const arrival = held<Buffer>();
  runtime.files.animated = arrival.promise;
  runtime.notify(2, favorite(animated, 'animated'));
  while (runtime.asked.length < 2) await delay(5);
  // The space is looked at just before the file is written, in the same turn as its first step.
  let deletion: Promise<unknown> | undefined;
  const { free } = runtime.state;
  Object.defineProperty(runtime.state, 'free', {
    get() {
      deletion ??= Promise.resolve().then(() =>
        runtime.execute({
          command: 'media',
          action: 'delete-all',
          confirmFiles: 1,
        }),
      );
      return free;
    },
  });
  arrival.resolve(animated);
  while (!deletion) await delay(5);
  await deletion;
  await delay(20);
  runtime.notify(3, favorite(sticker('next'), 'next'));
  runtime.files.next = sticker('next');
  const answer = await runtime.until(({ items }) => items?.length === 1);
  assert.deepEqual(names(answer.items), [hashOf(sticker('next'))]);
  assert.equal(answer.unavailable, 2);
});

test('a favorite without a message is drawn and sent by its hash', async (t) => {
  const server = collection();
  await server.add(favorite(animated, 'animated'));
  const runtime = running(t, {
    server,
    files: { animated },
    messages: [hello],
  });
  await runtime.until(({ items }) => items?.length === 1);
  const hash = hashOf(animated);
  const stream = (await runtime.execute({
    command: 'download',
    sticker: hash,
    stream: true,
  })) as MediaStream;
  assert.deepEqual(stream.data, {
    mimetype: 'image/webp',
    bytes: animated.length,
  });
  assert.deepEqual(await read(stream), animated);
  const send = (key: string, one = hash) =>
    runtime.execute({ command: 'send-sticker', jid, key, sticker: one });
  assert.partialDeepStrictEqual((await send('s1')) as RequestRecord, {
    attempt: 'sdk-returned',
    operation: { media: 'sticker', bytes: animated.length, sha256: hash },
  });
  await send('s1');
  assert.equal(runtime.sent.length, 1);
  assert.partialDeepStrictEqual(runtime.sent[0]!.stickerMessage, {
    isAnimated: true,
    width: 512,
    height: 512,
  });
  assert.deepEqual(runtime.asked, ['animated']);

  const unknown = { details: { reason: 'sticker-not-kept' } };
  await assert.rejects(send('s2', hashOf(still())), unknown);
  await assert.rejects(
    runtime.execute({
      command: 'download',
      sticker: hashOf(still()),
      stream: true,
    }),
    unknown,
  );
});

test('the recent ones are those that the account sent, once each, the last one first', async (t) => {
  const [a, b, c] = ['a', 'b', 'c'].map(sticker);
  const runtime = running(t, {
    messages: [
      stickerMessage('a1', a!, 1, { accessibilityLabel: 'A robot' }),
      stickerMessage('b1', b!, 2, { isAnimated: true }),
      stickerMessage('received', sticker('received'), 3, {}, false),
      stickerMessage('sound', sticker('sound'), 4, { audioMessage: {} }),
      stickerMessage('lottie', sticker('lottie'), 5, { isLottie: true }),
      stickerMessage('deleted', sticker('deleted'), 6),
      stickerMessage('a2', a!, 7, { accessibilityLabel: 'A robot' }),
      {
        key: { remoteJid: jid, id: 'text', fromMe: true },
        messageTimestamp: NOW / 1000 + 8,
        message: {
          extendedTextMessage: {
            text: 'Fictional reply',
            contextInfo: {
              stanzaId: 'received',
              quotedMessage: stickerMessage('q', sticker('q'), 0).message!,
            },
          },
        },
      },
      stickerMessage('c1', c!, 9, {
        contextInfo: { quotedMessage: stickerMessage('q', b!, 0).message! },
      }),
    ],
    files: { a1: a!, a2: a!, b1: 410, c1: 410, again: b! },
  });
  runtime.events.emit('messages.delete', {
    keys: [{ remoteJid: jid, id: 'deleted', fromMe: true }],
  });
  while ((await runtime.recent()).items.filter(({ kept }) => kept).length < 1)
    await delay(5);
  const bytes = a!.length;
  assert.deepEqual(await runtime.recent(), {
    list: 'recent',
    source: 'messages',
    known: true,
    items: [
      { sha256: hashOf(c!), animated: false, bytes, kept: false, label: null },
      {
        sha256: hashOf(a!),
        animated: false,
        bytes,
        kept: true,
        label: 'A robot',
      },
      { sha256: hashOf(b!), animated: true, bytes, kept: false, label: null },
    ],
    truncated: false,
  });
  assert.partialDeepStrictEqual(await runtime.recent(2), {
    items: [{}, {}],
    truncated: true,
  });

  // One whose file is not here is still found by its hash, not one that quotes it.
  const file = (reupload: boolean) =>
    runtime.execute({
      command: 'download',
      sticker: hashOf(b!),
      stream: true,
      reupload,
    });
  await assert.rejects(file(false), { details: { reason: 'media-expired' } });
  assert.deepEqual(await read(await file(true)), b);
  assert.deepEqual(runtime.reuploads, ['b1']);
  assert.partialDeepStrictEqual(
    await runtime.execute({
      command: 'send-sticker',
      jid,
      key: 's1',
      sticker: hashOf(b!),
    }),
    { attempt: 'sdk-returned', operation: { sha256: hashOf(b!) } },
  );
  assert.equal(runtime.sent.length, 1);
});

test('stickers names one list, and a sticker of a download only its hash', async (t) => {
  const hash = hashOf(still());
  const download = { command: 'download', sticker: hash, stream: true };
  for (const good of [
    { command: 'stickers', list: 'favorites', limit: 200 },
    download,
    { ...download, reupload: true },
  ])
    assert.deepEqual(parseCommand(good), good);
  assert.partialDeepStrictEqual(
    parseCommand({ command: 'stickers', list: 'recent' }),
    { limit: 20 },
  );
  for (const wrong of [
    { command: 'stickers' },
    { command: 'stickers', list: 'all' },
    { command: 'stickers', list: 'recent', limit: 0 },
    { command: 'stickers', list: 'recent', limit: 201 },
    { ...download, sticker: 'x' },
    { ...download, stream: undefined, path: '/x' },
    { ...download, jid },
    { ...download, messageId: 'one' },
  ])
    assert.throws(
      () => parseCommand(wrong),
      { code: 'INVALID_ARGUMENT' },
      JSON.stringify(wrong),
    );

  const directory = tempDir(t);
  const { requests } = await fakeDaemon(t, directory, () => ({
    ok: true,
    data: {},
  }));
  const cli = (...args: string[]) => runCli(directory, ['stickers', ...args]);
  await cli();
  await cli('--favorites', '--limit', '50');
  await cli('--recent');
  assert.partialDeepStrictEqual(requests, [
    { command: 'stickers', list: 'recent', limit: 20 },
    { command: 'stickers', list: 'favorites', limit: 50 },
    { command: 'stickers', list: 'recent', limit: 20 },
  ]);
  for (const wrong of [
    ['--favorites', '--recent'],
    ['--jid', jid],
  ])
    assert.equal((await cli(...wrong)).result.code, 'INVALID_ARGUMENT');
  assert.equal(requests.length, 3);
});
