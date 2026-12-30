import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import type { MediaStream } from '../src/media.js';
import { parseCommand } from '../src/protocol.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import { opus } from './fixtures/sounds.js';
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
import { animated, canvas, chunk, still, webp } from './fixtures/stickers.js';
import { fakeDaemon, runCli, tempDir } from './helpers.js';

process.umask(0o077);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const sticker = (name: string) =>
  webp(canvas(2), chunk('EXIF', Buffer.from(name)));
const song = opus('song');
const hello: WAMessage = {
  key: { remoteJid: jid, id: 'hello', fromMe: false },
  messageTimestamp: NOW / 1000,
  message: { conversation: 'Hello' },
};
const reasonOf = (reason: string) => ({
  code: 'PRECONDITION_FAILED',
  details: { reason },
});

function running(
  t: TestContext,
  options: Parameters<typeof stickerRuntime>[0] = {},
) {
  const runtime = stickerRuntime(options);
  t.after(runtime.close);
  const send = (key: string, file: Buffer, extra: object = {}) =>
    runtime.execute({
      ...{ command: 'send-sticker', jid, key, sticker: hashOf(file) },
      ...extra,
    } as Parameters<typeof runtime.execute>[0]) as Promise<RequestRecord>;
  return {
    ...runtime,
    send,
    status: async () =>
      (await runtime.execute({ command: 'media', action: 'status' })) as {
        files: number;
      },
    /** The sound, as a client that plays it asks for it. */
    sound: async (where: object) => {
      const stream = (await runtime.execute({
        ...{ command: 'download', stream: 'sound' },
        ...where,
      } as Parameters<typeof runtime.execute>[0])) as MediaStream;
      const parts: Buffer[] = [];
      for await (const part of stream.chunks()) parts.push(part);
      return { data: stream.data, file: Buffer.concat(parts) };
    },
    /** Whether a send was recorded under this key. */
    recorded: async (key: string) =>
      (await runtime.execute({ command: 'request', key })) !== null,
    /** What each message says of its sound. */
    media: async () =>
      Object.fromEntries(
        (
          (await runtime.execute({
            command: 'messages',
            jid,
            limit: 50,
            offset: 0,
          })) as { id: string; media: { sound?: unknown } | null }[]
        ).map(({ id, media }) => [id, media?.sound]),
      ),
  };
}
const eventually = async (done: () => unknown) => {
  for (let turn = 0; turn < 500; turn++) {
    if (await done()) return;
    await delay(5);
  }
  assert.fail('Not in time');
};
/** The sound, in the form that WhatsApp wraps a sticker with one. */
const sentSound = (message: proto.IMessage | undefined) =>
  message?.audioStickerMessage?.message?.stickerMessage?.audioMessage;

test('a sticker with a sound keeps both files, and is told, played, sent and forwarded with it', async (t) => {
  const messages = [
    stickerMessage(
      'loud',
      animated,
      1,
      { audioMessage: soundOf(song, 'audio-song', 3) },
      false,
    ),
    stickerMessage('mute', still(), 2),
  ];
  const files = { loud: animated, mute: still(), 'audio-song': song };
  const runtime = running(t, { messages, files });
  await eventually(async () => (await runtime.status()).files === 3);
  const told = { kept: true, seconds: 3 };
  assert.deepEqual(await runtime.media(), { loud: told, mute: undefined });
  assert.partialDeepStrictEqual((await runtime.recent()).items, [
    { sha256: hashOf(still()), sound: false },
  ]);

  // Both are here now: WhatsApp has nothing more to give.
  for (const name of Object.keys(files)) runtime.files[name] = 410;
  const asked = runtime.asked.length;
  const played = {
    data: { mimetype: 'audio/ogg; codecs=opus', bytes: song.length },
    file: song,
  };
  assert.deepEqual(await runtime.sound({ sticker: hashOf(animated) }), played);
  const message = { jid, messageId: 'loud' };
  assert.deepEqual(await runtime.sound(message), played);
  const path = join(runtime.directory, 'song.ogg');
  await runtime.execute({ command: 'download', ...message, soundPath: path });
  assert.deepEqual(readFileSync(path), song);
  await assert.rejects(
    runtime.sound({ sticker: hashOf(still()) }),
    reasonOf('no-sound'),
  );
  await assert.rejects(
    runtime.sound({ jid, messageId: 'mute' }),
    reasonOf('no-sound'),
  );

  const sound = { sha256: hashOf(song), bytes: song.length };
  const record = await runtime.send('s1', animated);
  assert.partialDeepStrictEqual(record, {
    attempt: 'sdk-returned',
    operation: { media: 'sticker', sha256: hashOf(animated), sound },
  });
  await runtime.send('s1', animated);
  assert.equal(runtime.sent.length, 1);
  assert.partialDeepStrictEqual(sentSound(runtime.sent[0]), {
    mimetype: 'audio/ogg; codecs=opus',
    seconds: 3,
    fileSha256: Buffer.from(hashOf(song), 'hex'),
  });
  assert.partialDeepStrictEqual((await runtime.recent()).items[0]!, {
    sha256: hashOf(animated),
    sound: told,
  });
  const forward = (await runtime.execute({
    command: 'forward',
    jid,
    key: 'f1',
    source: { jid, id: 'loud', fromMe: false },
  })) as RequestRecord;
  assert.partialDeepStrictEqual(forward.operation, { kind: 'forward', sound });
  assert.partialDeepStrictEqual(
    runtime.sent[1]!.audioStickerMessage!.message!.stickerMessage!,
    { contextInfo: { isForwarded: true }, audioMessage: { seconds: 3 } },
  );

  // Without it only when a person says so, and the key keeps the choice.
  const { operation } = await runtime.send('s2', animated, {
    withoutSound: true,
  });
  assert.partialDeepStrictEqual(operation, { withoutSound: true });
  assert.equal('sound' in operation, false);
  assert.ok(runtime.sent[2]!.stickerMessage);
  assert.equal(runtime.sent[2]!.stickerMessage!.audioMessage, null);
  await assert.rejects(runtime.send('s2', animated), { code: 'KEY_CONFLICT' });
  // The same picture went without one since, and still has it.
  assert.deepEqual((await runtime.recent()).items[0]!.sound, told);
  // The clock of this test is quick enough to look for a picture just sent, and for no old file.
  assert.deepEqual(
    runtime.asked.slice(asked).filter((path) => path !== 'up'),
    [],
  );
});

test('a sound that cannot go stops the send, records nothing and frees the key', async (t) => {
  const bad = {
    long: opus('long', 31),
    heavy: Buffer.concat([opus('heavy'), Buffer.alloc(1_000_000)]),
    other: Buffer.from('ID3 a fictional sound of another format'),
  };
  const names = Object.keys(bad) as (keyof typeof bad)[];
  const runtime = running(t, {
    messages: [
      ...names.map((name) =>
        stickerMessage(name, sticker(name), 1, {
          audioMessage: soundOf(bad[name], `audio-${name}`),
        }),
      ),
      stickerMessage('lost', sticker('lost'), 1, {
        audioMessage: soundOf(song, 'audio-lost'),
      }),
      // Its sender says that it has one, and nothing of where.
      stickerMessage('empty', sticker('empty'), 1, { audioMessage: {} }),
      stickerMessage('wrong', sticker('wrong'), 1, {
        audioMessage: soundOf(opus('expected'), 'audio-wrong'),
      }),
    ],
    files: Object.fromEntries([
      ...[...names, 'lost', 'empty', 'wrong'].map((name) => [
        name,
        sticker(name),
      ]),
      ...names.map((name) => [`audio-${name}`, bad[name]]),
      ['audio-lost', 410],
      ['audio-wrong', song],
    ]),
  });
  const refusals = {
    long: 'unsupported-sound',
    heavy: 'unsupported-sound',
    other: 'unsupported-sound',
    lost: 'sound-not-brought',
    empty: 'sound-not-brought',
    wrong: 'sound-not-brought',
  };
  for (const [name, reason] of Object.entries(refusals)) {
    await assert.rejects(
      runtime.send('one key', sticker(name)),
      reasonOf(reason),
      name,
    );
    const forward = {
      command: 'forward',
      jid,
      key: 'one key',
      source: { jid, id: name, fromMe: true },
    } as const;
    await assert.rejects(runtime.execute(forward), reasonOf(reason), name);
  }
  assert.equal(runtime.sent.length, 0);
  assert.equal(await runtime.recorded('one key'), false);
  await assert.rejects(
    runtime.sound({ jid, messageId: 'lost', fromMe: true }),
    reasonOf('media-expired'),
  );
  assert.deepEqual((await runtime.media()).lost, {
    kept: false,
    seconds: null,
  });
  await runtime.send('one key', sticker('lost'), { withoutSound: true });
  assert.equal(runtime.sent.length, 1);
});

test('the stickers of an older build gain their sound, by any message that still has it', async (t) => {
  const loud = (id: string, at: number) =>
    stickerMessage(id, animated, at, {
      audioMessage: soundOf(song, `audio-${id}`),
    });
  const first = running(t, {
    messages: [loud('old', 1), loud('new', 2)],
    files: { old: animated, new: animated },
  });
  await eventually(async () => (await first.status()).files === 1);
  await first.close();
  const store = new Store(first.directory);
  store.db.exec('DROP TABLE sticker_sounds');
  store.set('media', 'sounds-noted', null);
  store.close();
  const runtime = running(t, {
    directory: first.directory,
    files: { 'audio-old': song, 'audio-new': 410 },
  });
  await eventually(async () => (await runtime.status()).files === 2);
  assert.deepEqual(
    runtime.asked.filter((path) => path.startsWith('audio-')),
    ['audio-new', 'audio-old'],
  );
  assert.deepEqual((await runtime.recent()).items[0]!.sound, {
    kept: true,
    seconds: null,
  });
});

test('media off holds the sound of a message and not of a favorite, and delete-all takes both', async (t) => {
  const [mine, theirs] = [opus('mine'), opus('theirs')];
  const server = collection();
  await server.add(
    favorite(animated, 'animated', { audio: soundOf(mine, 'audio-mine', 2) }),
  );
  const runtime = running(t, {
    server,
    files: {
      animated,
      'audio-mine': mine,
      'audio-theirs': theirs,
      theirs: sticker('theirs'),
    },
  });
  await runtime.execute({ command: 'media', action: 'off' });
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [
      stickerMessage('theirs', sticker('theirs'), 1, {
        audioMessage: soundOf(theirs, 'audio-theirs'),
      }),
    ],
  });
  const kept = { kept: true, seconds: 2 };
  const kepts = (items: { sound: unknown }[] | null) =>
    items?.map(({ sound }) => sound);
  await runtime.until(
    ({ items }) => JSON.stringify(kepts(items)) === JSON.stringify([kept]),
  );
  await delay(20);
  assert.deepEqual(runtime.asked, ['animated', 'audio-mine']);
  // Who plays or sends it brings it all the same, and it is not kept.
  await runtime.sound({ sticker: hashOf(sticker('theirs')) });
  assert.equal((await runtime.status()).files, 2);
  assert.deepEqual((await runtime.media()).theirs, {
    kept: false,
    seconds: null,
  });

  await runtime.execute({
    command: 'media',
    action: 'delete-all',
    confirmFiles: 2,
  });
  assert.equal((await runtime.status()).files, 0);
  runtime.advance(DAY);
  await delay(20);
  assert.equal((await runtime.status()).files, 0);
  // Whoever adds it again wants it whole again.
  const again = favorite(animated, 'animated', {
    audio: soundOf(mine, 'audio-mine', 2),
  });
  runtime.notify(2, favorite(animated, 'animated', { isFavorite: false }));
  runtime.notify(3, again);
  await runtime.until(({ items }) => kepts(items)?.length === 1);
  await eventually(async () => (await runtime.status()).files === 2);
});

test('a full disk holds the sounds, and a missing one is brought again', async (t) => {
  const messages = [
    stickerMessage('loud', animated, 1, {
      audioMessage: soundOf(song, 'audio-song'),
    }),
  ];
  const files = { loud: animated, 'audio-song': song };
  const runtime = running(t, { files });
  runtime.state.free = 5 * 1024 ** 3 - 1;
  runtime.events.emit('messages.upsert', { type: 'notify', messages });
  await delay(30);
  assert.deepEqual(runtime.asked, []);
  runtime.state.free = 6 * 1024 ** 3;
  await eventually(async () => {
    runtime.advance(MINUTE);
    return (await runtime.status()).files === 2;
  });
  await runtime.close();
  const store = new Store(runtime.directory);
  store.db.prepare('DELETE FROM media_files WHERE sha256=?').run(hashOf(song));
  store.close();
  const again = running(t, { directory: runtime.directory, files });
  await eventually(async () => (await again.status()).files === 2);
  assert.deepEqual(again.asked, ['audio-song']);
});

test('a reading tells of the sounds of the favorites, which the notices do not, and names their fields', async (t) => {
  const [a, b, c] = ['a', 'b', 'c'].map(sticker);
  const server = collection();
  const audio = soundOf(song, 'audio-song', 3);
  // One in the snapshot, and one in a change after it.
  await server.add(
    favorite(a!, 'a', { audio, isAvatarSticker: false }, NOW - 1),
    favorite(b!, 'b', {}, NOW - 2),
    favorite(c!, 'c', { audio }, NOW - 3),
  );
  const files = { a: a!, b: b!, c: c!, 'audio-song': song };
  const runtime = running(t, { server, files, messages: [hello] });
  runtime.state.snapshot = 2;
  // A change too large for the answer comes as a file.
  runtime.state.changePatch = (patch) => {
    const { mutations } = patch;
    runtime.files['changes-3'] = Buffer.from(
      proto.SyncdMutations.encode({ mutations }).finish(),
    );
    patch.mutations = [];
    patch.externalMutations = proto.ExternalBlobReference.fromObject({
      mediaKey: Buffer.alloc(32, 7),
      directPath: '/changes-3',
    });
    return patch;
  };
  const kept = { kept: true, seconds: 3 };
  const { items } = await runtime.until(
    (answer) =>
      answer.items?.length === 3 &&
      answer.items.every(
        ({ sound }) => sound === false || (sound && sound.kept),
      ),
  );
  assert.deepEqual(
    items!.map(({ sound }) => sound),
    [kept, false, kept],
  );
  // One sound for the two: it comes once.
  assert.equal(runtime.asked.filter((path) => path === 'audio-song').length, 1);
  const [read] = (await runtime.journal()).flatMap((entry) => entry.read ?? []);
  assert.partialDeepStrictEqual(read, {
    complete: true,
    sounds: {
      favorites: 2,
      fields: {
        directPath: 2,
        isAvatarSticker: 1,
        audio: 2,
        'audio.directPath': 2,
        'audio.seconds': 2,
      },
    },
  });
  assert.doesNotMatch(
    JSON.stringify(read),
    /song|http|[0-9a-f]{64}/,
    'Names of fields alone',
  );
  await runtime.send('s1', a!);
  assert.equal(sentSound(runtime.sent[0])?.seconds, 3);
});

test('a key that WhatsApp replaced under the same name still opens the sounds', async (t) => {
  const server = collection();
  await server.add(
    favorite(animated, 'animated', { audio: soundOf(song, 'audio-song') }),
  );
  const [id] = Object.keys(server.keys);
  const older = server.keys[id!]!;
  Object.assign(server.keys, {
    [id!]: proto.Message.AppStateSyncKeyData.fromObject({
      keyData: Buffer.alloc(32, 8),
      timestamp: 2,
    }),
    [`${id}.1`]: older,
  });
  const runtime = running(t, {
    server,
    files: { animated, 'audio-song': song },
  });
  await runtime.until(({ items }) => Boolean(items?.[0]?.sound));
});

test('a send waits for the reading that tells whether a favorite has a sound', async (t) => {
  const server = collection();
  await server.add(favorite(still(), 'still'));
  const files = {
    still: still(),
    animated,
    quiet: sticker('quiet'),
    'audio-song': song,
  };
  const runtime = running(t, { server, files, messages: [hello] });
  await runtime.until(({ known, items }) => known && items?.length === 1);
  const learn = async (change: ReturnType<typeof favorite>) => {
    await server.add(change);
    // As the core of the SDK leaves it.
    const { audio: _, ...told } = change.syncAction.stickerAction!;
    runtime.notify(server.version, {
      ...change,
      syncAction: { ...change.syncAction, stickerAction: told },
    });
  };
  await learn(
    favorite(animated, 'animated', { audio: soundOf(song, 'audio-song') }),
  );
  await eventually(async () => (await runtime.status()).files === 2);
  const queries = runtime.queries.length;
  await runtime.send('s1', animated);
  assert.ok(sentSound(runtime.sent[0]));
  assert.ok(runtime.queries.length > queries);

  // One without a sound is held no longer than that.
  await learn(favorite(sticker('quiet'), 'quiet'));
  await eventually(async () => (await runtime.status()).files === 4);
  let release = () => {};
  runtime.state.hold = new Promise((resolve) => (release = resolve));
  const waiting = runtime.send('s2', sticker('quiet'));
  await eventually(() => runtime.waits(10_000));
  assert.partialDeepStrictEqual(
    (await runtime.favorites()).items!.find(
      ({ sha256 }) => sha256 === hashOf(sticker('quiet')),
    )!,
    { sound: null },
  );
  assert.equal(await runtime.recorded('s2'), false);
  runtime.advance(10_000);
  await assert.rejects(waiting, reasonOf('sound-unknown'));
  assert.equal(await runtime.recorded('s2'), false);
  const patient = runtime.send('s2', sticker('quiet'));
  await eventually(() => runtime.waits(10_000));
  release();
  runtime.state.hold = undefined;
  assert.equal((await patient).attempt, 'sdk-returned');
  assert.ok(runtime.sent[1]!.stickerMessage);
  // It is known from now on, and nothing is read again for it.
  const known = runtime.queries.length;
  await runtime.favorites();
  await runtime.recent();
  assert.equal(runtime.queries.length, known);
});

test('the reading of an older build did not look at the sounds, and a new one does without hiding the list', async (t) => {
  const server = collection();
  await server.add(
    favorite(animated, 'animated', { audio: soundOf(song, 'audio-song') }),
  );
  const files = { animated, 'audio-song': song };
  const first = running(t, { server, files });
  await first.until(({ items }) => items?.length === 1);
  await first.close();
  const store = new Store(first.directory);
  store.db.exec(
    "UPDATE favorite_stickers SET link=json_remove(link,'$.sound','$.record')",
  );
  store.set('favorite-stickers', 'read', { version: 1, at: 1 });
  store.close();
  const runtime = running(t, { directory: first.directory, server, files });
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    known: true,
    reading: true,
    items: [{ sha256: hashOf(animated), sound: null }],
  });
  await runtime.until(({ items }) => Boolean(items?.[0]?.sound));
  // The picture was not looked for again.
  assert.equal(runtime.asked.includes('animated'), false);
});

test('the phone is asked once for the sound of a favorite that no link gives', async (t) => {
  const server = collection();
  await server.add(
    favorite(animated, 'animated', { audio: soundOf(song, 'audio-old') }),
    favorite(still(), 'still', { audio: soundOf(opus('b'), 'audio-none') }),
  );
  const runtime = running(t, {
    server,
    files: { animated, still: still(), 'audio-new': song },
  });
  runtime.state.phone = (sha256) =>
    sha256 === hashOf(animated)
      ? reuploaded(animated, 'again', {
          audioMessage: soundOf(song, 'audio-new'),
        })
      : {
          mediaUploadResult: proto.MediaRetryNotification.ResultType.NOT_FOUND,
        };
  await eventually(async () => {
    const { items } = await runtime.favorites();
    return items?.some(({ sound }) => sound && sound.kept);
  });
  // The pictures were here all along, and count as such.
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    items: [{}, {}],
    coming: 0,
    unavailable: 0,
  });
  assert.deepEqual(runtime.phoned.flat().toSorted(), [
    ...[hashOf(animated), hashOf(still())].toSorted(),
  ]);
  assert.equal(runtime.asked.includes('again'), false);
  runtime.advance(DAY);
  await delay(20);
  assert.equal(runtime.phoned.flat().length, 2);
});

test('a favorite that an older build put aside for its sound comes back by itself, whole', async (t) => {
  const [a, b] = [sticker('a'), sticker('b')];
  const server = collection();
  await server.add(
    favorite(a, 'old-a', {}, NOW - 1),
    favorite(b, 'old-b', {}, NOW - 2),
    favorite(sticker('l'), 'l', { mimetype: 'application/was' }),
  );
  const first = running(t, { server, messages: [hello] });
  first.state.phone = undefined;
  await first.until(({ known, coming }) => known && coming === 2);
  await eventually(() => first.phoned.length);
  await first.close();
  // What that build left when the phone gave it two stickers with a sound.
  const store = new Store(first.directory);
  const given = (path: string) =>
    JSON.stringify({
      directPath: `/${path}`,
      mediaKey: Buffer.alloc(32, 7).toString('base64'),
      fileEncSha256: null,
      mimetype: 'image/webp',
      width: 512,
      height: 512,
      other: false,
    });
  for (const [file, path] of [
    [a, 'given-a'],
    [b, 'given-b'],
  ] as const) {
    store.db
      .prepare('UPDATE favorite_sticker_links SET given=? WHERE sha256=?')
      .run(given(path), hashOf(file));
    store.db
      .prepare(
        "UPDATE favorite_stickers SET state='unsupported' WHERE sha256=?",
      )
      .run(hashOf(file));
  }
  store.set('favorite-stickers', 'with-sound', null);
  store.close();

  const sounds = { a: opus('a'), b: opus('b') };
  const runtime = running(t, {
    directory: first.directory,
    server,
    // One link still works, and the other does not any more.
    files: {
      'given-a': a,
      'given-b': 410,
      'again-b': b,
      'audio-a': sounds.a,
      'audio-b': sounds.b,
    },
  });
  runtime.state.phone = (sha256) =>
    sha256 === hashOf(a)
      ? reuploaded(a, 'again-a', { audioMessage: soundOf(sounds.a, 'audio-a') })
      : reuploaded(b, 'again-b', {
          audioMessage: soundOf(sounds.b, 'audio-b'),
        });
  // Nobody asks for anything, and while its sound is only known to exist it does not go mute.
  await eventually(async () => (await runtime.status()).files === 1);
  await assert.rejects(runtime.send('s1', a), reasonOf('sound-not-brought'));
  runtime.advance(60 * MINUTE);
  await eventually(async () => (await runtime.status()).files === 4);
  assert.partialDeepStrictEqual(await runtime.favorites(), {
    items: [
      { sha256: hashOf(a), sound: { kept: true } },
      { sha256: hashOf(b), sound: { kept: true } },
    ],
    coming: 0,
    unavailable: 1,
  });
  await runtime.send('s1', a);
  assert.ok(sentSound(runtime.sent[0]));
});

test('a sticker with a sound is added to the favorites as WhatsApp writes it, and taken out with its record whole', async (t) => {
  const server = collection();
  const audio = {
    ...soundOf(song, 'audio-song', 3),
    mediaKeyTimestamp: 1_700_000_000,
    waveform: Buffer.from([1, 2]),
  };
  // One of long ago, without a link of its own.
  await server.add(
    favorite(sticker('old'), 'old', { audio, directPath: null }),
    favorite(animated, 'animated', { audio, isAvatarSticker: true }),
  );
  const loud = {
    audioMessage: {
      ...audio,
      ptt: false,
      streamingSidecar: Buffer.from([3]),
      contextInfo: { stanzaId: 'private' },
    },
  };
  const runtime = running(t, {
    server,
    files: { animated, loud: sticker('loud'), 'audio-song': song },
    messages: [
      stickerMessage('loud', sticker('loud'), 1, loud),
      // The same picture, and the favorite, in messages that have no sound.
      stickerMessage('mute', sticker('loud'), 2),
      stickerMessage('animated', animated, 3),
      // Its sound cannot be written, and the record of the favorite has it whole.
      stickerMessage('half', animated, 4, {
        audioMessage: { ...audio, mediaKey: null },
      }),
    ],
  });
  await runtime.until(({ items }) => Boolean(items?.[0]?.sound));
  const change = async (key: string, value: boolean, what: object) => {
    await runtime.execute({
      ...{ command: 'favorite-sticker', key, value },
      ...what,
    } as Parameters<typeof runtime.execute>[0]);
    return runtime.patches.at(-1)!.syncAction.stickerAction!;
  };
  const message = (id: string) => ({ jid, target: { id, fromMe: true } });
  const marks = async () =>
    Object.fromEntries(
      (
        (await runtime.execute({
          ...{ command: 'messages', jid, limit: 9, offset: 0 },
          include: ['media-preview'],
        })) as { id: string; media: { sticker?: { favorite: unknown } } }[]
      ).map(({ id, media }) => [id, media.sticker?.favorite]),
    );
  assert.deepEqual(await marks(), {
    ...{ loud: false, mute: false },
    ...{ animated: true, half: true },
  });

  // By its message, and by its hash, also when a newer message shows it mute.
  for (const what of [message('loud'), { sticker: hashOf(sticker('loud')) }]) {
    const added = await change(`add ${Object.keys(what)[0]}`, true, what);
    assert.deepEqual(Object.keys(added.audio!).toSorted(), [
      'directPath',
      'fileEncSha256',
      'fileLength',
      'fileSha256',
      'mediaKey',
      'mediaKeyTimestamp',
      'mimetype',
      'seconds',
      'url',
      'waveform',
    ]);
    assert.partialDeepStrictEqual(added, {
      isFavorite: true,
      directPath: '/loud',
      audio: { directPath: '/audio-song', seconds: 3 },
    });
  }
  const loudHere = await runtime.until(
    ({ items }) => items?.[0]?.sha256 === hashOf(sticker('loud')),
  );
  assert.deepEqual(loudHere.items![0]!.sound, { kept: true, seconds: 3 });
  assert.equal((await marks()).loud, true);
  // Nothing that WhatsApp has says less than what was written.
  const again = await change('mute', true, message('mute'));
  assert.equal(again.audio!.directPath, '/audio-song');

  const whole = {
    directPath: '/animated',
    isAvatarSticker: true,
    deviceIdHint: 39,
    audio: {
      directPath: '/audio-song',
      seconds: 3,
      waveform: Buffer.from([1, 2]),
      fileSha256: Buffer.from(hashOf(song), 'hex'),
    },
  };
  const out = await change('out', false, message('half'));
  assert.partialDeepStrictEqual(out, { ...whole, isFavorite: false });
  assert.partialDeepStrictEqual(await marks(), {
    ...{ animated: false, half: undefined },
  });
  await assert.rejects(
    change('half', true, message('half')),
    reasonOf('sticker-link-missing'),
  );
  const back = await change('back', true, message('animated'));
  assert.partialDeepStrictEqual(back, { ...whole, isFavorite: true });
  assert.equal((await marks()).animated, true);

  // What has no link goes away as it is written, and cannot come back by it.
  const old = { sticker: hashOf(sticker('old')) };
  const gone = await change('old', false, old);
  assert.partialDeepStrictEqual(gone, {
    isFavorite: false,
    audio: { seconds: 3 },
  });
  assert.equal(gone.directPath ?? null, null);
  await assert.rejects(
    change('old again', true, old),
    reasonOf('sticker-link-missing'),
  );
});

test('a favorite added again by a message keeps what only its record says of the sound', async (t) => {
  const server = collection();
  const audio = {
    ...soundOf(song, 'audio-song', 5),
    waveform: Buffer.from([1, 2]),
  };
  await server.add(favorite(still(), 'still', { audio }));
  const mine = { ...soundOf(song, 'audio-new'), mimetype: null };
  const other = opus('other');
  const runtime = running(t, {
    server,
    files: {
      ...{ still: still(), 'audio-song': song, 'audio-new': song },
      'audio-other': other,
    },
    messages: [
      stickerMessage('other', still(), 1, {
        audioMessage: soundOf(other, 'audio-other'),
      }),
      stickerMessage('mine', still(), 2, { audioMessage: mine }),
    ],
  });
  await runtime.until(({ items }) => Boolean(items?.[0]?.sound));
  const change = async (key: string, value: boolean, what: object) => {
    await runtime.execute({
      ...{ command: 'favorite-sticker', key, value },
      ...what,
    } as Parameters<typeof runtime.execute>[0]);
    return runtime.patches.at(-1)!.syncAction.stickerAction!.audio!;
  };
  const hash = { sticker: hashOf(still()) };
  const message = (id: string) => ({ jid, target: { id, fromMe: true } });
  for (const what of [hash, message('mine')]) {
    const [key] = Object.keys(what);
    await change(`out ${key}`, false, what);
    assert.partialDeepStrictEqual(await change(`in ${key}`, true, what), {
      directPath: '/audio-new',
      seconds: 5,
      waveform: Buffer.from([1, 2]),
      mimetype: audio.mimetype,
    });
    const { items } = await runtime.until(
      ({ items, coming }) => items?.length === 1 && !coming,
    );
    assert.partialDeepStrictEqual(items![0]!.sound, { seconds: 5 });
  }
  // Another sound takes nothing from it.
  const another = await change('other', true, message('other'));
  assert.equal(another.directPath, '/audio-other');
  assert.equal(another.seconds || null, null);
  assert.equal(another.waveform?.length || null, null);
});

test('a favorite whose sound nobody told of yet does not lose it when it is taken out and added again', async (t) => {
  const server = collection();
  await server.add(favorite(still(), 'still'));
  const runtime = running(t, {
    server,
    files: { still: still(), animated, 'audio-song': song },
  });
  await runtime.until(({ items }) => items?.length === 1);
  const whole = favorite(animated, 'animated', {
    audio: soundOf(song, 'audio-song', 3),
  });
  const { audio: _, ...told } = whole.syncAction.stickerAction!;
  const arrive = async () => {
    await server.add(whole);
    runtime.notify(server.version, {
      ...whole,
      syncAction: { ...whole.syncAction, stickerAction: told },
    });
  };
  const change = (key: string, value: boolean) =>
    runtime.execute({
      ...{ command: 'favorite-sticker', key, value },
      sticker: hashOf(animated),
    } as Parameters<typeof runtime.execute>[0]);
  await arrive();
  await change('k1', false);
  assert.equal(
    runtime.patches[0]!.syncAction.stickerAction!.audio?.directPath,
    '/audio-song',
  );
  await change('k2', true);
  assert.partialDeepStrictEqual(runtime.patches[1]!.syncAction.stickerAction!, {
    isFavorite: true,
    audio: { directPath: '/audio-song' },
  });

  // While WhatsApp does not answer, it can still be taken out, and not written over.
  await arrive();
  runtime.notify(server.version, {
    ...whole,
    syncAction: {
      ...whole.syncAction,
      stickerAction: { ...told, directPath: '/other' },
    },
  });
  runtime.state.hold = new Promise(() => {});
  const removal = change('k3', false);
  await eventually(() => runtime.waits(10_000));
  runtime.advance(10_000);
  await removal;
  const adding = change('k4', true);
  await eventually(() => runtime.waits(10_000));
  runtime.advance(10_000);
  await assert.rejects(adding, reasonOf('sound-unknown'));
  assert.equal(runtime.patches.length, 3);
});

test('the sound of a sticker is asked for in words that an older runtime refuses', async (t) => {
  const hash = hashOf(still());
  const byHash = { command: 'download', sticker: hash, stream: 'sound' };
  const byMessage = { command: 'download', jid, messageId: 'one' };
  const send = { command: 'send-sticker', jid, key: 'k', sticker: hash };
  for (const good of [
    byHash,
    { ...byMessage, stream: 'sound' },
    { ...byMessage, soundPath: '/x.ogg' },
    { ...send, withoutSound: true },
  ])
    assert.deepEqual(parseCommand(good), good);
  for (const wrong of [
    { ...byHash, reupload: true },
    { ...byHash, jid },
    { ...byHash, stream: 'picture' },
    { ...byMessage, stream: 'sound', path: '/x' },
    { ...byMessage, soundPath: '/x', path: '/x' },
    { ...send, withoutSound: false },
    { ...send, sticker: undefined, path: '/x.webp', withoutSound: true },
  ])
    assert.throws(
      () => parseCommand(wrong as Record<string, unknown>),
      { code: 'INVALID_ARGUMENT' },
      JSON.stringify(wrong),
    );
  const directory = tempDir(t);
  const { requests } = await fakeDaemon(t, directory, () => ({
    ok: true,
    data: {},
  }));
  const cli = (...args: string[]) => runCli(directory, args);
  const to = ['--jid', jid];
  await cli('download', ...to, '--id', 'one', '--out', '/x.ogg', '--sound');
  await cli(
    ...['send-sticker', ...to, '--key', 'k', '--sticker', hash],
    '--without-sound',
  );
  assert.partialDeepStrictEqual(requests, [
    { ...byMessage, soundPath: '/x.ogg' },
    { ...send, withoutSound: true },
  ]);
  const mute = await cli(
    ...['send-sticker', ...to, '--key', 'k', '--file', '/x', '--without-sound'],
  );
  assert.equal(mute.result.code, 'INVALID_ARGUMENT');
  assert.equal(requests.length, 2);
});
