import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { parseCommand } from '../src/protocol.js';
import { MAX_STICKER_BYTES, stickerSize } from '../src/sticker.js';
import type { RequestRecord } from '../src/store.js';
import {
  blocks,
  daemon,
  jid,
  received,
  request,
} from './fixtures/media-daemon.js';
import { image } from './fixtures/media-files.js';
import {
  animated,
  canvas,
  chunk,
  frame,
  still,
  webp,
} from './fixtures/stickers.js';
import { fakeDaemon, runCli, tempDir } from './helpers.js';

process.umask(0o077);
const other = '12025550102@s.whatsapp.net';
const hashOf = (file: Buffer | string) =>
  createHash('sha256').update(file).digest('hex');
const large = webp(
  canvas(2),
  frame(),
  chunk('EXIF', Buffer.alloc(MAX_STICKER_BYTES)),
);

type Answer = {
  ok: boolean;
  code?: string;
  details?: { reason?: string };
  data: RequestRecord;
};

/** The runtime, with stickers in its machine's disk and the CLI to send them. */
async function running() {
  const runtime = await daemon(
    [],
    [
      {
        ...received('hello', { conversation: 'Hello' }),
        key: { remoteJid: other, id: 'hello', fromMe: false },
      },
      received('sound', {
        audioStickerMessage: {
          message: {
            stickerMessage: {
              ...image('sound').imageMessage,
              mimetype: 'image/webp',
              audioMessage: { mimetype: 'audio/mp4' },
            },
          },
        },
      }),
    ],
  );
  return {
    ...runtime,
    write: (name: string, file: Buffer) => {
      const path = join(runtime.directory, name);
      writeFileSync(path, file);
      return path;
    },
    sticker: async (key: string, to: string, ...args: string[]) => {
      const { result } = await runCli(runtime.directory, [
        'send-sticker',
        ...['--jid', to, '--key', key, ...args],
      ]);
      return result as unknown as Answer;
    },
    content: async (id: string | null) =>
      (await runtime.until(({ sent }) => sent === id)).content!,
    sent: () => runtime.told.filter(({ sent }) => sent).length,
    /** Until this many files are kept. */
    keeps: async (files: number) => {
      while ((await runtime.kept()).files < files) await delay(10);
    },
  };
}

test('a sticker of a file goes as one, once, and one already here goes again by its hash', async () => {
  const runtime = await running();
  try {
    const path = runtime.write('robot.webp', animated);
    const quote = ['--quote-id', 'text', '--quote-from-me', 'false'];
    const both = await Promise.all([
      runtime.sticker('s1', jid, '--file', path, ...quote),
      runtime.sticker('s1', jid, '--file', path, ...quote),
    ]);
    const { messageId } = both[0].data;
    assert.equal(both[1].data.messageId, messageId);
    // Either can arrive first and send it. The other can be told of it while it is on its way.
    const sender = both.find(({ data }) => data.attempt === 'sdk-returned');
    assert.partialDeepStrictEqual(sender, {
      ok: true,
      data: {
        attempt: 'sdk-returned',
        operation: {
          kind: 'send-media',
          jid,
          media: 'sticker',
          mime: 'image/webp',
          bytes: animated.length,
          sha256: hashOf(animated),
          path,
        },
        quote: { text: 'Fictional text' },
      },
    });
    const { stickerMessage } = await runtime.content(messageId);
    assert.partialDeepStrictEqual(stickerMessage, {
      directPath: '/up',
      mimetype: 'image/webp',
      width: 512,
      height: 512,
      isAnimated: true,
      contextInfo: { stanzaId: 'text' },
    });

    // The record outlives the file, and holds the key.
    rmSync(path);
    const again = await runtime.sticker('s1', jid, '--file', path, ...quote);
    assert.equal(again.data.messageId, messageId);
    const unquoted = await runtime.sticker('s1', jid, '--file', path);
    assert.equal(unquoted.code, 'KEY_CONFLICT');
    assert.equal(runtime.sent(), 1);

    await runtime.keeps(1);
    const kept = await runtime.sticker(
      ...(['s2', other, '--sticker', hashOf(animated)] as const),
    );
    assert.partialDeepStrictEqual(kept.data, {
      attempt: 'sdk-returned',
      operation: { media: 'sticker', bytes: animated.length },
    });
    const copy = (await runtime.content(kept.data.messageId)).stickerMessage;
    assert.partialDeepStrictEqual(copy, {
      width: 512,
      height: 512,
      isAnimated: true,
    });
    // It is the account's own, not a forward, and brings no quote.
    assert.equal(copy!.contextInfo, undefined);
    const repeated = await runtime.sticker(
      ...(['s2', other, '--sticker', hashOf(animated)] as const),
    );
    assert.equal(repeated.data.messageId, kept.data.messageId);
    assert.equal(runtime.sent(), 2);
    assert.equal(
      runtime.told.some(({ asked }) => asked),
      false,
    );
  } finally {
    await runtime.stop();
  }
});

test('a sticker that WhatsApp may not show is refused, and records nothing', async () => {
  const runtime = await running();
  try {
    for (const [name, file, reason] of [
      ['photo.webp', Buffer.from('ffd8ffe000', 'hex'), 'format'],
      ['cut.webp', animated.subarray(0, -1), 'format'],
      ['small.webp', still(511, 512), 'size'],
      ['large.webp', large, 'large'],
    ] as const) {
      const path = runtime.write(name, file);
      const refused = await runtime.sticker(name, jid, '--file', path);
      assert.equal(refused.code, 'INVALID_ARGUMENT', name);
      assert.equal(
        refused.details?.reason,
        reason === 'large'
          ? 'sticker-too-large'
          : `unsupported-sticker-${reason}`,
      );
      assert.equal((await runtime.request(name)).data, null);
    }
    const missing = await runtime.sticker('none', jid, '--file', '/none.webp');
    assert.equal(missing.details?.reason, 'file-not-found');

    // Kept, but its sound is nowhere: it is not sent mute.
    const sound = runtime.ask('sound');
    await sound.line();
    await sound.rest();
    await runtime.keeps(1);
    for (const [file, reason] of [
      [hashOf('Fictional file sound'), 'sound-not-brought'],
      [hashOf('unknown'), 'sticker-not-kept'],
    ] as const) {
      const refused = await runtime.sticker('kept', jid, '--sticker', file);
      assert.equal(refused.code, 'PRECONDITION_FAILED');
      assert.equal(refused.details?.reason, reason);
    }
    assert.equal((await runtime.request('kept')).data, null);

    // One whose only message was deleted is no longer here to send.
    const path = runtime.write('still.webp', still());
    const { data } = await runtime.sticker('s1', jid, '--file', path);
    await runtime.keeps(2);
    await runtime.order({
      emit: [
        'messages.delete',
        { keys: [{ remoteJid: jid, id: data.messageId, fromMe: true }] },
      ],
    });
    const hidden = await runtime.sticker(
      ...(['s2', jid, '--sticker', hashOf(still())] as const),
    );
    assert.equal(hidden.details?.reason, 'sticker-not-kept');
    assert.equal(runtime.sent(), 1);
  } finally {
    await runtime.stop();
  }
});

test('a sticker whose upload failed is never sent again by its key', async () => {
  const runtime = await running();
  try {
    runtime.uploads('fail');
    const path = runtime.write('still.webp', still());
    const failed = await runtime.sticker('s1', jid, '--file', path);
    const proof = { attempt: 'uncertain', notSent: 'upload-failed' };
    assert.partialDeepStrictEqual(failed.data, proof);
    runtime.uploads('work');
    const again = await runtime.sticker('s1', jid, '--file', path);
    assert.partialDeepStrictEqual(again.data, proof);
    assert.equal(runtime.sent(), 0);
  } finally {
    await runtime.stop();
  }
});

test('a client of the socket sends the bytes of a sticker, which are checked before the intent', async () => {
  const runtime = await running();
  try {
    const stream = async (file: Buffer) => {
      const sending = runtime.send({
        ...request(file),
        kind: 'sticker',
        mime: 'image/webp',
        key: 's1',
      });
      assert.equal((await sending.line()).ready, true);
      sending.socket.write(blocks(file));
      let line;
      do line = await sending.line();
      while (line.phase);
      return line;
    };
    assert.partialDeepStrictEqual(await stream(still(96, 96)), {
      code: 'INVALID_ARGUMENT',
      details: { reason: 'unsupported-sticker-size', width: 96, height: 96 },
    });
    assert.equal((await runtime.request('s1')).data, null);
    const { data } = await stream(still());
    assert.partialDeepStrictEqual(data, {
      attempt: 'sdk-returned',
      operation: { kind: 'send-media', media: 'sticker' },
    });
    assert.partialDeepStrictEqual(
      (await runtime.content(data.messageId)).stickerMessage,
      { width: 512, height: 512, isAnimated: false },
    );
  } finally {
    await runtime.stop();
  }
});

test('only a whole WebP of the measure of a sticker passes', () => {
  const size = { width: 512, height: 512 };
  const lossy = (start = '9d012a', first = 0) =>
    chunk('VP8 ', Buffer.from(`0${first}0000${start}00020002ffff`, 'hex'));
  for (const good of [
    still(),
    animated,
    webp(lossy()),
    webp(canvas(16), chunk('ALPH', Buffer.alloc(3)), lossy()),
    webp(canvas(2), frame(undefined, 100, 90, 412)),
    // What comes after the image is not part of it.
    Buffer.concat([still(), Buffer.alloc(5)]),
  ])
    assert.deepEqual(stickerSize(good), size);
  for (const [name, wrong] of Object.entries({
    empty: Buffer.alloc(0),
    'a name alone': Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'),
    'no picture': webp(),
    'a canvas alone': webp(canvas(0)),
    'cut in the picture': still().subarray(0, 30),
    'a chunk past the end': webp(chunk('VP8L', still()).subarray(0, 20)),
    'not a key frame': webp(lossy(undefined, 1)),
    'another start code': webp(lossy('9d012b')),
    'two pictures': webp(lossy(), lossy()),
    'moves without frames': webp(canvas(2), lossy()),
    'frames that do not move': webp(canvas(0), frame()),
    'another canvas': webp(canvas(0, 512, 500), lossy()),
    'a frame out of the canvas': webp(canvas(2), frame(undefined, 512, 512, 2)),
    'an empty frame': webp(canvas(2), chunk('ANMF', Buffer.alloc(16))),
  }))
    assert.throws(
      () => stickerSize(wrong),
      { details: { reason: 'unsupported-sticker-format' } },
      name,
    );
});

test('send-sticker names one file or one sticker, by the socket and by the command line', async (t) => {
  const base = { command: 'send-sticker', jid, key: 's1' };
  const sticker = hashOf('sticker');
  const quote = { id: 'text', fromMe: false };
  for (const good of [
    { ...base, path: '/robot.webp', waitAckMs: 5 },
    { ...base, sticker, quote },
  ])
    assert.deepEqual(parseCommand(good), good);
  for (const wrong of [
    {},
    { path: '/robot.webp', sticker },
    { path: '' },
    { sticker: sticker.toUpperCase() },
    { sticker, quote: 'text' },
    { sticker, jid: 'Ana' },
    { sticker, key: '' },
  ])
    assert.throws(
      () => parseCommand({ ...base, ...wrong }),
      { code: 'INVALID_ARGUMENT' },
      JSON.stringify(wrong),
    );

  const directory = tempDir(t);
  const { requests } = await fakeDaemon(t, directory, () => ({
    ok: false,
    code: 'INVALID_ARGUMENT',
    error: 'Unknown command',
  }));
  const cli = (...args: string[]) =>
    runCli(directory, ['send-sticker', '--jid', jid, '--key', 's1', ...args]);
  await cli('--file', 'robot.webp', '--wait-ack-ms', '5');
  await cli(
    ...['--sticker', sticker, '--quote-id', 'text', '--quote-from-me', 'false'],
  );
  assert.partialDeepStrictEqual(requests, [
    { ...base, path: join(process.cwd(), 'robot.webp'), waitAckMs: 5 },
    { ...base, sticker, quote },
  ]);
  for (const wrong of [
    [],
    ['--file', 'robot.webp', '--sticker', sticker],
    ['--sticker', sticker, '--quote-id', 'text'],
    ['--sticker', sticker, '--caption', 'x'],
  ])
    assert.equal((await cli(...wrong)).result.code, 'INVALID_ARGUMENT');
  assert.equal(requests.length, 2);
});
