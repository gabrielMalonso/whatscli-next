import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { WAMessage } from 'baileys';
import { parseCommand } from '../src/protocol.js';
import type { Command } from '../src/protocol.js';
import type { RequestRecord } from '../src/store.js';
import { patchReply } from './fixtures/app-state.js';
import { mediaKey } from './fixtures/media-files.js';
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
const sticker = (name: string) =>
  webp(canvas(2), chunk('EXIF', Buffer.from(name)));
type Runtime = ReturnType<typeof stickerRuntime>;

function running(
  t: TestContext,
  options: Parameters<typeof stickerRuntime>[0] = {},
) {
  const runtime = stickerRuntime(options);
  t.after(runtime.close);
  return runtime;
}
const byHash = (file: Buffer, value = true, key = 'k'): Command => ({
  command: 'favorite-sticker',
  key,
  value,
  sticker: hashOf(file),
});
const byMessage = (
  id: string,
  { value = true, key = id, fromMe = true } = {},
): Command => ({
  command: 'favorite-sticker',
  key,
  value,
  jid,
  target: { id, fromMe },
});
const ask = async (runtime: Runtime, command: Command) =>
  (await runtime.execute(command)) as RequestRecord;
/** What a client that draws the chat is told of each sticker, by message. */
const marks = async (runtime: Runtime) =>
  Object.fromEntries(
    (
      (await runtime.execute({
        command: 'messages',
        jid,
        limit: 100,
        offset: 0,
        include: ['media-preview'],
      })) as { id: string; media: { sticker?: { favorite: unknown } } | null }[]
    ).map(({ id, media }) => [id, media?.sticker?.favorite]),
  );
const attempts = async (runtime: Runtime) =>
  (await runtime.execute({
    command: 'events',
    after: 0,
    kind: 'operation-attempt',
  })) as { data: Record<string, unknown> }[];
const whole = ({ known, coming }: { known: boolean; coming: number }) =>
  known && !coming;

test('a sticker is a favorite here once WhatsApp accepts it, by its hash or by a message, and is taken out the same way', async (t) => {
  const server = collection();
  await server.add(favorite(sticker('before'), 'before'));
  const runtime = running(t, {
    server,
    files: { before: sticker('before'), mine: animated, theirs: still() },
    messages: [
      stickerMessage('mine', animated, 1),
      stickerMessage('theirs', still(), 2, {}, false),
    ],
  });
  // Before the reading, "not a favorite" would be a guess.
  assert.deepEqual(await marks(runtime), { mine: null, theirs: null });
  await runtime.until(whole);
  assert.deepEqual(await marks(runtime), { mine: false, theirs: false });

  const events = (await runtime.journal()).length;
  let during: unknown;
  runtime.state.patched = async (patch) => {
    // The intent is there before anything leaves, and nothing is told ahead.
    during = [
      (await attempts(runtime)).at(-1)?.data.kind,
      (await marks(runtime)).mine,
    ];
    await server.add(patch);
    runtime.answer(patch, server.version);
  };
  const done = await ask(runtime, byHash(animated));
  assert.deepEqual(during, ['favorite-sticker', false]);
  runtime.state.patched = undefined;
  assert.partialDeepStrictEqual(done, {
    messageId: null,
    attempt: 'sdk-returned',
    errorObserved: false,
    appStateResponse: { collection: 'regular_low', status: 'version-matched' },
  });
  // Neither the link nor the key of the file is told.
  assert.deepEqual(done.operation, {
    kind: 'favorite-sticker',
    value: true,
    sha256: hashOf(animated),
  });
  assert.ok((await runtime.journal()).length > events);
  // In the form measured in WhatsApp Web, with the device that wrote it.
  const { timestamp, ...value } = runtime.patches[0]!.syncAction;
  assert.ok(Number(timestamp) > NOW);
  const measured = favorite(animated, 'mine', { deviceIdHint: 39 });
  assert.deepEqual(
    { ...runtime.patches[0], syncAction: value },
    {
      ...measured,
      syncAction: { stickerAction: measured.syncAction.stickerAction },
    },
  );

  await ask(runtime, byMessage('theirs', { fromMe: false }));
  assert.deepEqual(await marks(runtime), { mine: true, theirs: true });
  const listed = await runtime.until(whole);
  assert.deepEqual(
    listed.items?.map(({ sha256 }) => sha256),
    [still(), animated, sticker('before')].map(hashOf),
  );

  await ask(runtime, byHash(animated, false, 'out'));
  await ask(runtime, byHash(sticker('before'), false, 'out-2'));
  const { stickerAction } = runtime.patches.at(-1)!.syncAction;
  assert.partialDeepStrictEqual(stickerAction, {
    directPath: '/before',
    isFavorite: false,
  });
  assert.deepEqual(Buffer.from(stickerAction!.mediaKey!), mediaKey);
  assert.deepEqual(await marks(runtime), { mine: false, theirs: true });
  // Another device reads the same from WhatsApp's own copy.
  const phone = running(t, { server, files: runtime.files });
  assert.deepEqual(
    (await phone.until(whole)).items?.map(({ sha256 }) => sha256),
    [hashOf(still())],
  );
  assert.equal(runtime.sent.length, 0);
});

test('a key changes a favorite once, also when asked for twice at once, and never something else', async (t) => {
  const runtime = running(t, {
    messages: [
      stickerMessage('one', still(), 1),
      stickerMessage('two', animated, 2),
    ],
  });
  const both = await Promise.all([
    ask(runtime, byMessage('one', { key: 'k' })),
    ask(runtime, byMessage('one', { key: 'k' })),
  ]);
  // The second one is told of the intent, whose answer is still to come.
  assert.deepEqual(both[0].operation, both[1].operation);
  const done = await ask(runtime, byMessage('one', { key: 'k' }));
  assert.equal(done.appStateResponse?.status, 'version-matched');
  // The answer is the same after the message is gone.
  runtime.events.emit('messages.delete', {
    keys: [{ remoteJid: jid, id: 'one', fromMe: true }],
  });
  assert.deepEqual(await ask(runtime, byMessage('one', { key: 'k' })), done);
  assert.partialDeepStrictEqual(done.operation, {
    jid,
    sha256: hashOf(still()),
  });
  for (const other of [
    byMessage('one', { key: 'k', value: false }),
    byMessage('two', { key: 'k' }),
    byHash(still()),
  ])
    await assert.rejects(ask(runtime, other), { code: 'KEY_CONFLICT' });
  assert.equal(runtime.patches.length, 1);
});

test('an uncertain change of a favorite is never sent again, and the list follows WhatsApp', async (t) => {
  const messages = [
    stickerMessage('lost', still(), 1),
    stickerMessage('unproven', animated, 2),
  ];
  const runtime = running(t, { messages });
  runtime.state.patched = () => {
    throw new Error('Timed out');
  };
  const lost = await ask(runtime, byHash(still()));
  assert.partialDeepStrictEqual(lost, {
    attempt: 'uncertain',
    errorObserved: true,
  });
  assert.equal(lost.appStateResponse, undefined);
  // An answer without the version proves nothing.
  runtime.state.patched = (patch) => {
    runtime.answer(patch, 1, patchReply());
  };
  assert.partialDeepStrictEqual(
    await ask(runtime, byHash(animated, true, 'u')),
    {
      appStateResponse: { status: 'response-received' },
    },
  );
  assert.deepEqual(await marks(runtime), { lost: null, unproven: null });
  runtime.events.emit('connection.update', {
    receivedPendingNotifications: true,
  });
  runtime.advance(25 * 60 * 60_000);
  await runtime.close();

  const again = running(t, { directory: runtime.directory });
  assert.deepEqual(await ask(again, byHash(still())), lost);
  assert.equal(again.patches.length, 0);
  // WhatsApp had taken it, and the next sync brings it as that of any device.
  again.notify(1, runtime.patches[0]!);
  assert.deepEqual(await marks(again), { lost: true, unproven: null });
  assert.partialDeepStrictEqual(await ask(again, byHash(still())), {
    attempt: 'uncertain',
  });
});

test('a change that a newer one of another device passed does not undo it', async (t) => {
  const runtime = running(t, { messages: [stickerMessage('one', still(), 1)] });
  runtime.state.patched = (patch) => {
    runtime.notify(3, favorite(still(), 'one', { isFavorite: false }));
    runtime.answer(patch, 2);
  };
  await ask(runtime, byHash(still()));
  assert.deepEqual(await marks(runtime), { one: false });
});

test('what cannot be a favorite is refused with the reason, records nothing and shows no heart', async (t) => {
  const message = (id: string, content: WAMessage['message']): WAMessage => ({
    ...stickerMessage(id, still(), 1),
    message: content!,
  });
  const inside = (id: string) => stickerMessage(id, sticker(id), 1).message!;
  const server = collection();
  await server.add(
    favorite(sticker('old-lottie'), 'l', { mimetype: 'application/was' }),
    favorite(sticker('no-key'), 'k', { mediaKey: null }),
  );
  const runtime = running(t, {
    server,
    files: { sound: sticker('sound') },
    messages: [
      message('text', { conversation: 'Hello' }),
      stickerMessage('lottie', sticker('lottie'), 1, { isLottie: true }),
      message('wrapped', { lottieStickerMessage: { message: inside('w') } }),
      stickerMessage('other', sticker('other'), 1, { mimetype: 'image/png' }),
      stickerMessage('sound', sticker('sound'), 1, { audioMessage: {} }),
      message('once', { viewOnceMessageV2: { message: inside('once') } }),
      stickerMessage('pathless', sticker('a'), 1, { directPath: null }),
      stickerMessage('keyless', sticker('b'), 1, { mediaKey: null }),
      stickerMessage('hashless', sticker('c'), 1, { fileSha256: null }),
      stickerMessage('unsealed', sticker('d'), 1, { fileEncSha256: null }),
      stickerMessage('deleted', sticker('e'), 1),
    ],
  });
  runtime.events.emit('messages.delete', {
    keys: [{ remoteJid: jid, id: 'deleted', fromMe: true }],
  });
  await runtime.until(({ known }) => known);
  for (;;) {
    const { files } = (await runtime.execute({
      command: 'media',
      action: 'status',
    })) as { files: number };
    if (files) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const link = 'sticker-link-missing';
  const refused: [Command, string | undefined][] = [
    [byMessage('text'), 'not-a-sticker'],
    [byMessage('lottie'), 'unsupported-sticker'],
    [byMessage('wrapped'), 'unsupported-sticker'],
    [byMessage('other'), 'unsupported-sticker'],
    [byMessage('sound'), 'unsupported-sticker'],
    [byMessage('once'), 'view-once'],
    [byMessage('pathless'), link],
    [byMessage('keyless'), link],
    [byMessage('hashless'), link],
    [byMessage('unsealed'), link],
    [byMessage('deleted'), undefined],
    [byMessage('never seen'), undefined],
    [byHash(sticker('never seen')), 'sticker-not-kept'],
    [byHash(sticker('sound')), 'unsupported-sticker'],
    [byHash(sticker('old-lottie'), false), 'unsupported-sticker'],
    [byHash(sticker('no-key'), false), link],
  ];
  for (const [command, reason] of refused)
    await assert.rejects(ask(runtime, command), (error: unknown) => {
      const { code, details } = error as {
        code: string;
        details?: { reason?: string };
      };
      assert.equal(code, 'PRECONDITION_FAILED');
      assert.equal(details?.reason, reason, JSON.stringify(command));
      return true;
    });
  assert.deepEqual(
    new Set(Object.values(await marks(runtime))),
    new Set([undefined]),
  );
  assert.deepEqual(await attempts(runtime), []);
  assert.equal(runtime.patches.length, 0);
  // The key is still free.
  runtime.events.emit('messages.upsert', {
    type: 'notify',
    messages: [stickerMessage('good', animated, 2)],
  });
  await ask(runtime, byMessage('good', { key: 'text' }));
  assert.equal(runtime.patches.length, 1);
});

test('a favorite needs the connection, and the only chat that the runtime may change', async (t) => {
  const options = { messages: [stickerMessage('one', still(), 1)] };
  const first = running(t, options);
  await first.close();
  const { directory } = first;
  const offline = running(t, { directory, connect: false });
  await assert.rejects(ask(offline, byHash(still())), (error: unknown) => {
    const { details } = error as { details?: { reason?: string } };
    return details?.reason === 'connection-not-open';
  });
  await offline.close();
  const notAllowed = { details: { reason: 'recipient-not-allowed' } };
  const elsewhere = running(t, {
    directory,
    allowedJid: '12025550102@s.whatsapp.net',
  });
  await assert.rejects(ask(elsewhere, byMessage('one')), notAllowed);
  await elsewhere.close();
  const only = running(t, { directory, allowedJid: jid });
  await assert.rejects(ask(only, byHash(still())), notAllowed);
  await ask(only, byMessage('one'));
  assert.equal(only.patches.length, 1);
});

test('favorite-sticker names one sticker, by its hash or by a message', async (t) => {
  const command = 'favorite-sticker';
  const hash = hashOf(still());
  const target = { id: 'ID', fromMe: false };
  const good = [
    { command, key: 'k', value: true, sticker: hash },
    { command, key: 'k', value: false, jid, target },
  ];
  for (const one of good) assert.deepEqual(parseCommand(one), one);
  const [byItsHash, byItsMessage] = good as [object, object];
  for (const wrong of [
    { ...byItsHash, value: undefined },
    { ...byItsHash, key: undefined },
    { ...byItsHash, sticker: 'x' },
    { ...byItsHash, sticker: undefined },
    { ...byItsHash, jid },
    { ...byItsHash, jid, target },
    { ...byItsMessage, jid: undefined },
    { ...byItsMessage, target: undefined },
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
  const cli = (...args: string[]) =>
    runCli(directory, [command, '--key', 'k', ...args]);
  const message = ['--jid', jid, '--id', 'ID', '--from-me', 'false'];
  await cli('--sticker', hash);
  await cli(...message, '--remove');
  assert.partialDeepStrictEqual(requests, good);
  for (const wrong of [
    [],
    ['--sticker', hash, '--id', 'ID'],
    ['--jid', jid, '--id', 'ID'],
    ['--sticker', hash, '--file', '/x'],
  ])
    assert.equal((await cli(...wrong)).result.code, 'INVALID_ARGUMENT');
  assert.equal(requests.length, 2);
});
