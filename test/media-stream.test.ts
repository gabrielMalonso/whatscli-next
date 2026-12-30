import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { WAMessage } from 'baileys';
import { CommandError } from '../src/errors.js';
import { MediaStream, saveMedia, writeMedia } from '../src/media.js';
import { messageOutput } from '../src/output.js';
import { daemon, received } from './fixtures/media-daemon.js';
import { encrypted } from './fixtures/media-files.js';
import { bigBytes } from './fixtures/media-runtime.js';
import { temporary } from './helpers.js';

test('a streamed download arrives whole, says so at the end, and is refused where it cannot work', async () => {
  const runtime = await daemon([
    'photo',
    'corrupt',
    'expired',
    'expired-lost',
    'old',
    'old-lost',
  ]);
  try {
    const photo = runtime.ask('photo');
    assert.partialDeepStrictEqual(await photo.line(), {
      id: 'media',
      ok: true,
      data: { mimetype: 'image/jpeg', bytes: 20 },
    });
    const body = Buffer.from('Fictional file photo');
    const sha256 = createHash('sha256').update(body).digest('hex');
    assert.deepEqual(await photo.rest(), {
      bytes: body.length,
      sha256,
      last: { id: 'media', ok: true, data: { bytes: body.length, sha256 } },
    });

    const corrupt = runtime.ask('corrupt');
    assert.equal((await corrupt.line()).ok, true);
    assert.equal((await corrupt.rest()).last.ok, false);

    // Showing a chat must not ask the phone for anything. WhatsApp answers 410 for some of
    // the files it no longer has, and 403 for others.
    for (const id of ['expired', 'old']) {
      const { code, details } = await runtime.ask(id).line();
      assert.deepEqual(
        [code, details.reason],
        ['PRECONDITION_FAILED', 'media-expired'],
      );
    }
    assert.ok(!runtime.told.some((message) => message.reupload));
    for (const id of ['expired', 'old']) {
      const again = runtime.ask(id, { reupload: true });
      assert.equal((await again.line()).ok, true);
      assert.equal((await again.rest()).last.ok, true);
    }
    // The phone refuses, or answers and WhatsApp still does not have the file.
    for (const id of ['expired-lost', 'old-lost']) {
      const lost = await runtime.ask(id, { reupload: true }).line();
      assert.deepEqual(
        [lost.code, lost.details.reason],
        ['UNKNOWN', 'media-unavailable'],
      );
    }
    // Each is told by another way than the answer, and can come after it. They keep their order.
    await runtime.until(({ reupload }) => reupload === 'old-lost');
    assert.deepEqual(
      runtime.told.flatMap(({ reupload }) => reupload ?? []),
      ['expired', 'old', 'expired-lost', 'old-lost'],
    );

    const once = await runtime.ask('once').line();
    assert.equal(once.details.reason, 'view-once');
    const both = await runtime.ask('photo', { path: '/tmp/x' }).line();
    assert.equal(both.code, 'INVALID_ARGUMENT');
    // Nothing about the files on disk or in diagnostics.
    assert.doesNotMatch(runtime.stderr(), /Fictional file|mmg|photo/);
  } finally {
    await runtime.stop();
  }
});

test('a client that leaves ends only its own transfer, and a fourth one is refused', async () => {
  const runtime = await daemon(['endless', 'big-one', 'big-two', 'photo']);
  try {
    const endless = runtime.ask('endless');
    const one = runtime.ask('big-one');
    const two = runtime.ask('big-two');
    for (const other of [endless, one, two])
      assert.equal((await other.line()).ok, true);
    const refused = await runtime.ask('photo').line();
    assert.equal(refused.details.reason, 'too-many-media-streams');

    endless.socket.destroy();
    await runtime.until((message) => message.cancelled === 'endless');
    const photo = runtime.ask('photo');
    assert.equal((await photo.line()).ok, true);
    assert.equal((await photo.rest()).last.ok, true);
    for (const big of [one, two]) {
      const { bytes, last } = await big.rest();
      assert.deepEqual([bytes, last.ok], [bigBytes, true]);
    }
    assert.equal((await runtime.status()).connection, 'open');
  } finally {
    await runtime.stop();
  }
});

test('a slow client stops the reading from WhatsApp, and a stop ends its transfer', async () => {
  const runtime = await daemon(['big-slow']);
  try {
    const slow = runtime.ask('big-slow');
    assert.equal((await slow.line()).ok, true);
    slow.socket.pause();
    await delay(500);
    const stopping = runtime.stop();
    const { taken } = await runtime.until(
      (message) => message.cancelled === 'big-slow',
    );
    assert.ok(taken! < 4 * 1024 * 1024, `${taken} bytes were taken`);
    await stopping;
  } finally {
    await runtime.stop();
  }
});

async function drain(media: MediaStream): Promise<void> {
  for await (const chunk of media.chunks()) void chunk;
}

test('waiting for the phone or for WhatsApp has an end that says what to do', async (t) => {
  const data = { mimetype: null, bytes: null };
  let phoneFails: (error: Error) => void;
  const phone = new Promise<WAMessage>((_, reject) => {
    phoneFails = reject;
  });
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 403 }),
  );
  const options = {
    data,
    reupload: () => phone,
    limits: { phone: 20, idle: 20 },
  };
  const path = join(temporary(), 'late.bin');
  await assert.rejects(
    saveMedia(path, async () =>
      (await MediaStream.open(received('late'), options)).chunks(),
    ),
    {
      code: 'TIMEOUT',
      details: { reason: 'media-reupload-timeout' },
      message: /may still arrive.*choose a new --out/s,
    },
  );
  // The connection closing much later is nobody's unhandled rejection.
  phoneFails!(new Error('Fictional close'));
  await delay(1);

  const start = (await encrypted(Buffer.alloc(4096))).subarray(0, 2048);
  let ended = 0;
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(start),
        }),
      ),
  );
  const stalled = await MediaStream.open(received('stalled'), {
    ...options,
    onEnd: () => ended++,
  });
  await assert.rejects(drain(stalled), {
    code: 'TIMEOUT',
    details: { reason: 'media-stalled' },
  });
  stalled.close();
  assert.equal(ended, 1);
});

test('media says its size, length and kind only when the sender did, and previews only when asked', () => {
  const thumbnail = Buffer.from('Fictional thumbnail');
  const waveform = Buffer.from([0, 50, 99]);
  const media = (message: WAMessage['message'], mediaPreview = false) =>
    messageOutput(received('x', message), { mediaPreview }).media;
  const plain = { mimetype: null, fileName: null, bytes: null };
  assert.deepEqual(media({ imageMessage: {} }), plain);
  const photo = {
    imageMessage: { width: 1200, height: 1600, jpegThumbnail: thumbnail },
  };
  assert.deepEqual(media(photo), { ...plain, width: 1200, height: 1600 });
  assert.deepEqual(media(photo, true), {
    ...plain,
    width: 1200,
    height: 1600,
    thumbnail: thumbnail.toString('base64'),
  });
  const audio = { audioMessage: { seconds: 7, ptt: true, waveform } };
  assert.deepEqual(media(audio), { ...plain, seconds: 7, voice: true });
  assert.equal(media(audio, true)!.waveform, waveform.toString('base64'));
  assert.deepEqual(media({ videoMessage: { seconds: 3, gifPlayback: true } }), {
    ...plain,
    seconds: 3,
    animated: true,
  });
  assert.deepEqual(media({ documentMessage: { pageCount: 4 } }), {
    ...plain,
    pages: 4,
  });
  assert.deepEqual(media({ viewOnceMessage: { message: photo } }, true), {
    ...plain,
    width: 1200,
    height: 1600,
    viewOnce: true,
  });
  const note = { ptvMessage: { viewOnce: true, jpegThumbnail: thumbnail } };
  const wrapped = {
    associatedChildMessage: {
      message: { viewOnceMessageV2: { message: photo } },
    },
  };
  for (const hidden of [note, wrapped]) {
    const { viewOnce, thumbnail: preview } = media(hidden, true)!;
    assert.deepEqual([viewOnce, preview], [true, undefined]);
  }
  const large = { imageMessage: { jpegThumbnail: Buffer.alloc(33 * 1024) } };
  assert.deepEqual(media(large, true), plain);
});

test('a transfer cut while its client is slow still ends with whole blocks and the reason', async (t) => {
  const body = await encrypted(Buffer.alloc(256 * 1024));
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(new Uint8Array(body)),
  );
  const stop = new AbortController();
  const media = await MediaStream.open(received('cut'), {
    data: { mimetype: null, bytes: null },
    cancel: stop.signal,
  });
  const sent: Buffer[] = [];
  await writeMedia(media, 'media', async (data) => {
    sent.push(Buffer.from(data));
    if (sent.length > 1) return;
    // As a full socket behaves: the bytes are queued, and the wait is cut.
    stop.abort(new CommandError('PRECONDITION_FAILED', 'Daemon is stopping'));
    throw new DOMException('The operation was aborted', 'AbortError');
  });
  let rest = Buffer.concat(sent);
  let blocks = 0;
  for (let length; (length = rest.readUInt32BE()); blocks++)
    rest = rest.subarray(4 + length);
  assert.equal(blocks, 1);
  assert.partialDeepStrictEqual(JSON.parse(String(rest.subarray(4))), {
    id: 'media',
    ok: false,
    error: 'Daemon is stopping',
  });
});
