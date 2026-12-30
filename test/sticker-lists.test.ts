import assert from 'node:assert/strict';
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chatModificationToAppPatch, proto } from 'baileys';
import type { WAMessage } from 'baileys';
import type { MediaStream } from '../src/media.js';
import { parseCommand } from '../src/protocol.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import { animated, canvas, chunk, still, webp } from './fixtures/stickers.js';
import {
  collection,
  favorite,
  hashOf,
  jid,
  NOW,
  reuploaded,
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
  const row = (
    file: Buffer,
    moves: boolean,
    label: string | null = null,
    sound: unknown = false,
  ) => ({
    sha256: hashOf(file),
    animated: moves,
    bytes: file.length,
    kept: true,
    label,
    sound,
  });
  assert.deepEqual(done, {
    ...first,
    known: true,
    reading: false,
    items: [
      row(sticker('sound'), true, null, { kept: false, seconds: null }),
      row(late!, true),
      row(readded!, true),
      row(animated, true, 'A robot'),
      row(still(), false),
    ],
    unavailable: 4,
  });
  assert.partialDeepStrictEqual(await runtime.favorites(1), {
    items: [{ sha256: hashOf(sticker('sound')) }],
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
        read: {
          complete: true,
          records: 11,
          mismatches: 0,
          sounds: { favorites: 0, fields: {} },
          favorites: 9,
        },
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
  const sounds = { favorites: 0, fields: {} };
  assert.deepEqual(await read(middle), [
    { ...done, records: 3, favorites: 3, sounds },
  ]);
  await middle.close();
  await server.addMistaken(favorite(d, 'd', {}, NOW - 6));
  const last = running(t, { server, files });
  last.state.snapshot = 3;
  await last.until(({ items }) => items?.length === 4);
  assert.deepEqual(await read(last), [
    { ...done, records: 4, favorites: 4, sounds },
  ]);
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
  // The change did not say whether it has a sound, which a new reading does.
  assert.equal(again.queries.length, 1);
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
  while (runtime.asked.length < 6) await delay(5);
  await delay(20);
  // After three failures in a row everything waits, and then the phone is asked.
  runtime.advance(10 * MINUTE);
  await runtime.until(({ unavailable }) => unavailable === 1);
  assert.deepEqual(runtime.phoned, [[hashOf(still())]]);
  assert.equal(runtime.asked.length, 6);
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

test('a favorite whose kept file cannot be read waits, and does not hold the others', async (t) => {
  const other = sticker('other');
  const files: Record<string, Buffer | number> = { animated, message: still() };
  const server = collection();
  await server.add(favorite(animated, 'animated'));
  const runtime = running(t, { server, files, messages: [hello] });
  await runtime.until(({ items }) => items?.length === 1);
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [stickerMessage('message', still(), 1)],
  });
  while (!(await runtime.recent()).items[0]?.kept) await delay(5);

  // The disk refuses to open it, which is not the same as a file that is missing.
  const name = hashOf(still());
  const kept = join(runtime.directory, 'media', name.slice(0, 2), name);
  rmSync(kept);
  symlinkSync(join(runtime.directory, 'nowhere'), kept);
  files.message = 404;
  runtime.notify(
    4,
    favorite(still(), 'gone'),
    favorite(other, 'other', { directPath: null, mediaKey: null }),
  );
  await runtime.until(() => runtime.phoned.length > 0);
  assert.deepEqual(runtime.phoned, [[hashOf(other)]]);
  await delay(20);
  const { length } = await runtime.journal();
  await delay(50);
  assert.equal((await runtime.journal()).length, length);

  // The disk answers again.
  rmSync(kept);
  writeFileSync(kept, still());
  await runtime.until(({ items }) => items?.length === 2);
});

test('a favorite whose link no longer works is brought by the link of a message, without the phone', async (t) => {
  const server = collection();
  await server.add(
    favorite(still(), 'old'),
    favorite(animated, 'none', { directPath: null, mediaKey: null }),
  );
  const runtime = running(t, {
    server,
    // The files of messages are not kept, so nothing else brings them.
    messages: [hello],
    // One that keeps failing does not hold the good one behind it.
    files: { old: 403, received: still(), refused: 500, sent: animated },
  });
  await runtime.execute({ command: 'media', action: 'off' });
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [
      stickerMessage('received', still(), 1, {}, false),
      stickerMessage('sent', animated, 2),
      stickerMessage('refused', animated, 3),
    ],
  });
  await runtime.until(({ items }) => items?.length === 1);
  runtime.advance(MINUTE);
  await runtime.until(({ items }) => items?.length === 2);
  assert.deepEqual(runtime.asked.toSorted(), [
    'old',
    'received',
    'refused',
    'sent',
  ]);
  assert.deepEqual(runtime.phoned, []);
});

test('the phone is asked once for a favorite that no link gives, a few at a time', async (t) => {
  const many = [1, 2, 3, 4, 5, 6, 7].map((name) => sticker(`old-${name}`));
  const server = collection();
  await server.add(
    ...many.map((file, at) => favorite(file, `old-${at}`, {}, NOW - at)),
    favorite(sticker('lottie'), 'lottie', { mimetype: 'application/was' }),
  );
  const runtime = running(t, {
    server,
    files: Object.fromEntries([
      ...many.map((_, at) => [`old-${at}`, 410]),
      ...many.map((file, at) => [`new-${at}`, file]),
      // Not the sticker that was asked for.
      ['new-1', animated],
    ]),
  });
  const { NOT_FOUND } = proto.MediaRetryNotification.ResultType;
  const hashes = many.map(hashOf);
  runtime.state.phone = (sha256) => {
    const at = hashes.indexOf(sha256);
    if (at === 0) return { mediaUploadResult: NOT_FOUND };
    return reuploaded(
      many[at]!,
      `new-${at}`,
      at === 2 ? { isLottie: true } : {},
    );
  };
  const first = await runtime.until(({ items }) => items?.length === 2);
  assert.partialDeepStrictEqual(first, { coming: 2, reason: null });
  assert.deepEqual(names(first.items), hashes.slice(3, 5));
  assert.deepEqual(runtime.phoned, [hashes.slice(0, 5)]);
  // The rest waits for its turn.
  runtime.advance(MINUTE);
  const done = await runtime.until(({ items }) => items?.length === 4);
  assert.partialDeepStrictEqual(done, {
    coming: 0,
    unavailable: 4,
    reason: null,
  });
  assert.deepEqual(runtime.phoned, [hashes.slice(0, 5), hashes.slice(5)]);
  const phone = (await runtime.journal()).flatMap((entry) => entry.phone ?? []);
  assert.deepEqual(phone, [
    {
      asked: 5,
      found: 4,
      answered: 'yes',
      results: { NOT_FOUND: 1, SUCCESS: 4 },
    },
    { asked: 2, found: 2, answered: 'yes', results: { SUCCESS: 2 } },
  ]);

  // Never twice, also after a restart, until the account has another link.
  await runtime.close();
  const again = running(t, {
    directory: runtime.directory,
    server,
    files: { ...runtime.files, 'other-link': 410 },
  });
  again.advance(DAY);
  await delay(20);
  assert.equal((await again.favorites()).unavailable, 4);
  assert.deepEqual(again.phoned, []);
  again.notify(20, favorite(many[0]!, 'other-link'));
  await again.until(({ coming }) => !coming);
  assert.deepEqual(again.phoned, [[hashes[0]]]);
});

test('a phone that does not answer is left alone, and its answer still counts later', async (t) => {
  const many = [1, 2, 3, 4, 5, 6].map((name) => sticker(`old-${name}`));
  const [first, , , , , last] = many;
  const server = collection();
  await server.add(
    ...many.map((file, at) => favorite(file, `old-${at}`, {}, NOW - at)),
  );
  const runtime = running(t, {
    server,
    files: { renewed: first!, late: last! },
  });
  runtime.state.phone = undefined;
  const asked = async (count: number) => {
    for (let turn = 0; turn < 500 && runtime.phoned.length < count; turn++)
      await delay(5);
    assert.equal(runtime.phoned.length, count);
  };
  await runtime.favorites();
  await asked(1);
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    items: [],
    coming: 6,
    reason: null,
  });
  runtime.advance(2 * MINUTE);
  await runtime.until(({ reason }) => reason === 'phone-not-answering');
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    coming: 1,
    unavailable: 5,
  });
  runtime.advance(59 * MINUTE);
  await delay(20);
  await asked(1);
  // Nobody else speaks for the phone.
  runtime.answerPhone('ASKED-1', [reuploaded(first!, 'renewed')], false);
  await delay(20);
  assert.deepEqual((await runtime.favorites()).items, []);
  // What was not asked for is not taken, and a message beside the answer stays.
  runtime.answerPhone(
    'ASKED-1',
    [reuploaded(first!, 'renewed'), reuploaded(last!, 'late')],
    true,
    [{ ...hello, key: { ...hello.key, id: 'beside' } }],
  );
  const late = await runtime.until(({ items }) => items?.length === 1);
  assert.partialDeepStrictEqual(late, { coming: 1, reason: null });
  const messages = (await runtime.execute({
    command: 'messages',
    jid,
    limit: 10,
    offset: 0,
  })) as { id: string }[];
  assert.ok(messages.some(({ id }) => id === 'beside'));
  runtime.state.phone = () => reuploaded(last!, 'late');
  runtime.advance(MINUTE);
  await runtime.until(({ items }) => items?.length === 2);
  assert.deepEqual(runtime.phoned[1], [hashOf(last!)]);
  // The answer is no message of the account's own conversation.
  const chats = (await runtime.execute({
    command: 'chats',
    limit: 10,
    offset: 0,
  })) as { jid: string }[];
  assert.deepEqual(
    chats.map((chat) => chat.jid),
    [jid],
  );
});

test('a stop, a request that did not leave and half an answer neither ask twice nor hurry', async (t) => {
  const many = Array.from({ length: 16 }, (_, at) => sticker(`old-${at}`));
  const server = collection();
  await server.add(
    ...many.map((file, at) => favorite(file, `old-${at}`, {}, NOW - at)),
  );
  const first = running(t, { server });
  first.state.phone = undefined;
  await first.favorites();
  while (!first.phoned.length) await delay(5);
  await first.close();
  // Stopped while it waited: nobody answered, as far as is known, and the rest holds.
  const runtime = running(t, { directory: first.directory, server });
  runtime.state.phone = undefined;
  await runtime.until(({ reason }) => reason === 'phone-not-answering');
  await delay(20);
  assert.deepEqual(runtime.phoned, []);
  const phone = async () =>
    (await runtime.journal()).flatMap((entry) => entry.phone ?? []);
  runtime.state.unsent = true;
  runtime.advance(60 * MINUTE);
  while (!(await phone()).length) await delay(5);
  runtime.state.unsent = false;
  runtime.advance(60 * MINUTE);
  while (runtime.phoned.length < 1) await delay(5);
  runtime.answerPhone('ASKED-1', [
    { mediaUploadResult: proto.MediaRetryNotification.ResultType.NOT_FOUND },
  ]);
  runtime.advance(2 * MINUTE);
  while ((await phone()).length < 2) await delay(5);
  assert.deepEqual(await phone(), [
    { asked: 5, found: 0, answered: 'not-sent', results: {} },
    { asked: 5, found: 0, answered: 'part', results: { NOT_FOUND: 1 } },
  ]);
  // The phone did answer: only the last one still waits for its turn.
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    coming: 1,
    unavailable: 15,
    reason: null,
  });
  runtime.state.phone = () => ({});
  runtime.advance(60 * MINUTE);
  await runtime.until(({ coming }) => !coming);
  const hashes = many.map(hashOf);
  assert.deepEqual(first.phoned, [hashes.slice(0, 5)]);
  assert.deepEqual(runtime.phoned, [hashes.slice(10, 15), hashes.slice(15)]);
});

test('what the phone does not have is not told as silence, and none counts twice', async (t) => {
  const many = Array.from({ length: 6 }, (_, at) => sticker(`old-${at}`));
  const last = many[5]!;
  const server = collection();
  await server.add(
    ...many.map((file, at) => favorite(file, `old-${at}`, {}, NOW - at)),
  );
  const runtime = running(t, { server, files: { sent: last } });
  await runtime.until(({ known, coming }) => known && coming === 1);
  runtime.state.phone = undefined;
  runtime.advance(60 * MINUTE);
  while (runtime.phoned.length < 2) await delay(5);
  // The account has another link meanwhile, which does not work either.
  runtime.notify(20, favorite(last, 'other', {}, NOW - 5));
  while (!runtime.asked.includes('other')) await delay(5);
  await delay(20);
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    coming: 1,
    unavailable: 5,
  });
  runtime.advance(2 * MINUTE);
  await runtime.until(({ reason }) => reason === 'phone-not-answering');
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [stickerMessage('sent', last, 1)],
  });
  const done = await runtime.until(({ items }) => items?.length === 1);
  assert.partialDeepStrictEqual(done, {
    coming: 0,
    unavailable: 5,
    reason: null,
  });
});

test('a link that a message brings is tried before the phone is asked', async (t) => {
  const many = Array.from({ length: 6 }, (_, at) => sticker(`old-${at}`));
  const last = many[5]!;
  const server = collection();
  await server.add(
    ...many.map((file, at) => favorite(file, `old-${at}`, {}, NOW - at)),
  );
  const runtime = running(t, { server, files: { sent: last } });
  await runtime.execute({ command: 'media', action: 'off' });
  await runtime.until(({ known, coming }) => known && coming === 1);
  assert.equal(runtime.phoned.length, 1);
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [stickerMessage('sent', last, 1)],
  });
  runtime.advance(60 * MINUTE);
  await runtime.until(({ items }) => items?.length === 1);
  assert.equal(runtime.phoned.length, 1);
});

test('a favorite that an older build gave up is looked for again', async (t) => {
  const server = collection();
  await server.add(favorite(still(), 'old'));
  const files = { old: 410, renewed: still() };
  const old = running(t, { server, files });
  await old.until(({ known, coming }) => known && !coming);
  await old.close();
  const store = new Store(old.directory);
  store.db.exec('DROP TABLE favorite_sticker_links');
  store.close();
  const runtime = running(t, { directory: old.directory, server, files });
  runtime.state.phone = () => reuploaded(still(), 'renewed');
  runtime.advance(60 * MINUTE);
  await runtime.until(({ items }) => items?.length === 1);
});

test('the phone is not asked for what was deleted, and does not bring it back', async (t) => {
  const server = collection();
  await server.add(favorite(still(), 'old'), favorite(animated, 'animated'));
  const runtime = running(t, {
    server,
    files: { old: 410, animated, renewed: still() },
  });
  runtime.state.phone = undefined;
  await runtime.until(({ items }) => items?.length === 1);
  while (!runtime.phoned.length) await delay(5);
  await runtime.execute({
    command: 'media',
    action: 'delete-all',
    confirmFiles: 1,
  });
  runtime.answerPhone('ASKED-1', [reuploaded(still(), 'renewed')]);
  await delay(20);
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    items: [],
    coming: 0,
    unavailable: 2,
  });
  assert.equal(runtime.phoned.length, 1);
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
      {
        sha256: hashOf(c!),
        animated: false,
        bytes,
        kept: false,
        label: null,
        sound: false,
      },
      {
        sha256: hashOf(a!),
        animated: false,
        bytes,
        kept: true,
        label: 'A robot',
        sound: false,
      },
      {
        sha256: hashOf(sticker('sound')),
        animated: false,
        bytes: sticker('sound').length,
        kept: false,
        label: null,
        sound: { kept: false, seconds: null },
      },
      {
        sha256: hashOf(b!),
        animated: true,
        bytes,
        kept: false,
        label: null,
        sound: false,
      },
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
