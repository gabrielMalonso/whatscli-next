import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { proto } from 'baileys';
import { MediaUpload } from '../src/media-upload.js';
import { parseCommand } from '../src/protocol.js';
import { Store } from '../src/store.js';
import {
  blocks,
  daemon,
  group,
  jid,
  photo,
  request,
  voice,
  voiceFile,
  waveform,
} from './fixtures/media-daemon.js';
import { temporary } from './helpers.js';

const ready = { id: 'media', ok: true, ready: true };
const refusal = (reason: string) => ({
  ok: false,
  code: 'PRECONDITION_FAILED',
  details: { reason },
});

test('a file goes in blocks, is recorded, sent and kept, and its key never asks for it again', async () => {
  const runtime = await daemon(['seed']);
  try {
    const quote = { id: 'text', fromMe: false };
    const fields = { caption: 'Fictional caption', quote };
    const sending = runtime.send(fields);
    assert.deepEqual(await sending.line(), ready);
    assert.equal((await runtime.request('photo-1')).data, null);
    // Any cut of the bytes is the same file.
    const bytes = blocks(photo);
    for (const [from, to] of [
      [0, 2],
      [2, 70_001],
      [70_001, bytes.length],
    ])
      sending.socket.write(bytes.subarray(from, to));
    assert.deepEqual(await sending.line(), { id: 'media', phase: 'received' });
    const recorded = await sending.line();
    assert.equal(recorded.phase, 'recorded');
    assert.deepEqual(await sending.line(), { id: 'media', phase: 'uploaded' });
    const last = await sending.line();
    assert.partialDeepStrictEqual(last, {
      id: 'media',
      ok: true,
      data: {
        messageId: recorded.messageId,
        attempt: 'sdk-returned',
        acceptance: 'unknown',
        operation: { kind: 'send-media', media: 'image', bytes: photo.length },
        quote: { text: 'Fictional text' },
      },
    });
    assert.equal('notSent' in last.data, false);
    assert.equal(await sending.ended(), true);

    // Kept as it was sent: nothing is asked of WhatsApp.
    const { sha256 } = request(photo);
    for (let kept = 0; !kept; await delay(10))
      kept = (await runtime.kept()).files;
    const shown = runtime.ask(recorded.messageId, { fromMe: true });
    assert.equal((await shown.line()).ok, true);
    assert.equal((await shown.rest()).sha256, sha256);
    assert.equal(
      runtime.told.some(({ asked }) => asked === 'up'),
      false,
    );

    const again = runtime.send(fields);
    assert.partialDeepStrictEqual(await again.line(), {
      ok: true,
      data: { messageId: recorded.messageId },
    });
    const other = runtime.send({ ...fields, caption: 'Another caption' });
    assert.partialDeepStrictEqual(await other.line(), { code: 'KEY_CONFLICT' });
    assert.equal(runtime.told.filter(({ sent }) => sent).length, 1);
  } finally {
    await runtime.stop();
  }
});

test('a file quotes an own message in a group, and can wait for the server', async () => {
  const runtime = await daemon(['seed']);
  try {
    const sending = runtime.send({
      jid: group,
      quote: { id: 'own', fromMe: true },
      waitAckMs: 1,
    });
    assert.deepEqual(await sending.line(), ready);
    sending.socket.write(blocks(photo));
    let line;
    do line = await sending.line();
    while (line.phase);
    assert.partialDeepStrictEqual(line.data, {
      attempt: 'sdk-returned',
      quote: { author: '123450099@lid', text: 'Fictional own text' },
      wait: { requestedMs: 1, outcome: 'timeout' },
    });
  } finally {
    await runtime.stop();
  }
});

test('a voice message goes as one, once, and never as a sound file', async () => {
  const runtime = await daemon(['seed']);
  try {
    const file = voiceFile();
    const quote = { id: 'text', fromMe: false };
    const fields = { ...request(file), ...voice, key: 'voice-1', quote };
    const heard = { ...ready, voice: true };
    // The type is right, and what is inside is not.
    for (const wrong of [voiceFile(2), photo]) {
      const refused = runtime.send({
        ...request(wrong),
        ...voice,
        key: 'voice-1',
      });
      assert.deepEqual(await refused.line(), heard);
      refused.socket.write(blocks(wrong));
      assert.partialDeepStrictEqual(await refused.line(), {
        id: 'media',
        phase: 'received',
      });
      assert.partialDeepStrictEqual(await refused.line(), {
        ok: false,
        code: 'INVALID_ARGUMENT',
        details: { reason: 'unsupported-voice-format' },
      });
    }
    assert.equal((await runtime.request('voice-1')).data, null);

    const sending = runtime.send(fields);
    assert.deepEqual(await sending.line(), heard);
    sending.socket.write(blocks(file));
    let line;
    do line = await sending.line();
    while (line.phase);
    assert.partialDeepStrictEqual(line.data, {
      attempt: 'sdk-returned',
      operation: { kind: 'send-media', media: 'audio', voice: true },
      quote: { text: 'Fictional text' },
    });
    const { content } = await runtime.until(
      ({ sent }) => sent === line.data.messageId,
    );
    assert.partialDeepStrictEqual(content!.audioMessage, {
      mimetype: 'audio/ogg; codecs=opus',
      seconds: 3,
      ptt: true,
      waveform,
    });

    const again = runtime.send(fields);
    assert.equal((await again.line()).data.messageId, line.data.messageId);
    const { voice: _, waveform: __, ...sound } = fields;
    const other = runtime.send(sound);
    assert.partialDeepStrictEqual(await other.line(), { code: 'KEY_CONFLICT' });
    assert.equal(runtime.told.filter(({ sent }) => sent).length, 1);
  } finally {
    await runtime.stop();
  }
});

test('a file that did not arrive whole, or is another, leaves no trace of a send', async () => {
  const runtime = await daemon(['seed']);
  try {
    const bytes = blocks(photo);
    for (const cut of [0, 3, 90_000, bytes.length - 4]) {
      const left = runtime.send();
      assert.deepEqual(await left.line(), ready);
      left.socket.write(bytes.subarray(0, cut));
      left.socket.destroy();
      // The next one has the place only after this one is over.
      for (;;) {
        const next = runtime.send();
        const line = await next.line();
        next.socket.destroy();
        if (line.ready) break;
        assert.equal(line.details.reason, 'too-many-uploads');
      }
    }
    const changed = Buffer.from(photo);
    changed[5]! ^= 1;
    const large = Buffer.alloc(4);
    large.writeUInt32BE(2 ** 31);
    for (const wrong of [
      blocks(changed),
      blocks(photo.subarray(1)),
      blocks(Buffer.concat([photo, photo])),
      large,
    ])
      for (;;) {
        const sending = runtime.send();
        const first = await sending.line();
        if (!first.ready) continue;
        sending.socket.write(wrong);
        assert.partialDeepStrictEqual(
          await sending.line(),
          refusal('upload-mismatch'),
        );
        break;
      }
    assert.equal((await runtime.request('photo-1')).data, null);
    assert.equal(
      runtime.told.some(({ sent, uploading }) => sent || uploading),
      false,
    );
    // The same key is free, and works.
    const sending = runtime.send();
    await sending.line();
    sending.socket.write(bytes);
    let line;
    do line = await sending.line();
    while (line.phase);
    assert.equal(line.data.attempt, 'sdk-returned');
  } finally {
    await runtime.stop();
  }
});

test('one file at a time; an upload that failed or was stopped says it was not sent', async () => {
  const runtime = await daemon(['seed']);
  try {
    runtime.uploads('fail');
    const failing = runtime.send();
    await failing.line();
    failing.socket.write(blocks(photo));
    let line;
    do line = await failing.line();
    while (line.phase);
    assert.partialDeepStrictEqual(line, {
      ok: true,
      data: { attempt: 'uncertain', notSent: 'upload-failed' },
    });
    // The intent stays: the same key never sends.
    const again = runtime.send();
    assert.equal((await again.line()).data.notSent, 'upload-failed');

    runtime.uploads('wait');
    const waiting = runtime.send({ key: 'photo-2' });
    await waiting.line();
    waiting.socket.write(blocks(photo));
    assert.equal((await waiting.line()).phase, 'received');
    assert.equal((await waiting.line()).phase, 'recorded');
    const second = runtime.send({ key: 'photo-3' });
    assert.partialDeepStrictEqual(
      await second.line(),
      refusal('too-many-uploads'),
    );
    const unknown = runtime.send({ key: 'photo-4', jid: '12025550177@lid' });
    assert.partialDeepStrictEqual(
      await unknown.line(),
      refusal('recipient-not-observed'),
    );
    const quoting = runtime.send({
      key: 'photo-5',
      quote: { id: 'not-stored', fromMe: false },
    });
    assert.equal((await quoting.line()).ok, false);

    const stopping = runtime.stop();
    assert.partialDeepStrictEqual(await waiting.line(), {
      data: { attempt: 'uncertain', notSent: 'upload-failed' },
    });
    await stopping;
    assert.equal(
      runtime.told.some(({ sent }) => sent),
      false,
    );
  } finally {
    await runtime.stop();
  }
});

test('a stop while the file comes in ends it, and nothing is recorded', async () => {
  const runtime = await daemon(['seed']);
  const sending = runtime.send();
  await sending.line();
  sending.socket.write(blocks(photo).subarray(0, 1000));
  const stopping = runtime.stop();
  assert.partialDeepStrictEqual(await sending.line(), {
    ok: false,
    code: 'PRECONDITION_FAILED',
    details: { reason: 'runtime-stopping' },
  });
  await stopping;
  const store = new Store(runtime.directory);
  assert.equal(store.request('photo-1'), undefined);
  store.close();
});

test('the same key waits for a transfer, and has its place when that one fails', async () => {
  const runtime = await daemon(['seed']);
  try {
    const leaving = runtime.send();
    assert.deepEqual(await leaving.line(), ready);
    const waiting = runtime.send();
    // Any other answer shows that the runtime has read the waiting request.
    await runtime.status();
    leaving.socket.destroy();
    assert.deepEqual(await waiting.line(), ready);
    waiting.socket.write(blocks(photo));
    let line;
    do line = await waiting.line();
    while (line.phase);
    assert.equal(line.data.attempt, 'sdk-returned');
  } finally {
    await runtime.stop();
  }
});

test('a client that stops writing is not waited for', async () => {
  const path = join(temporary(), 'upload.sock');
  const server = createServer().listen(path);
  await once(server, 'listening');
  const accepted = once(server, 'connection');
  const client = connect(path);
  const [socket] = (await accepted) as [Socket];
  const upload = new MediaUpload(
    socket,
    'x',
    { bytes: 10, sha256: '' },
    Buffer.alloc(0),
    20,
  );
  await assert.rejects(upload.receive(new AbortController().signal), {
    code: 'PRECONDITION_FAILED',
    details: { reason: 'upload-stalled' },
  });
  client.destroy();
  server.close();
});

test('a receipt is worth more than the proof that nothing was sent', () => {
  const store = new Store(temporary());
  store.saveRequest({
    key: 'photo-1',
    operation: {
      kind: 'send-media',
      jid,
      media: 'image',
      mime: 'image/jpeg',
      caption: '',
      bytes: 1,
      sha256: '',
    },
    messageId: 'FICTIONAL',
    attempt: 'uncertain',
    acceptance: 'unknown',
    delivery: 'unknown',
    read: 'unknown',
    errorObserved: true,
    notSent: 'upload-failed',
  });
  const key = { remoteJid: jid, id: 'FICTIONAL', fromMe: true };
  store.recordReceipt(key, proto.WebMessageInfo.Status.ERROR);
  assert.equal(store.request('photo-1')?.notSent, 'upload-failed');
  store.recordReceipt(key, proto.WebMessageInfo.Status.SERVER_ACK);
  assert.equal(store.request('photo-1')?.notSent, undefined);
  store.close();
});

test('the request is checked before any byte', () => {
  const base = request(photo);
  const parse = (extra: object) => parseCommand({ ...base, ...extra });
  const jpeg = Buffer.from('ffd8ffe000', 'hex').toString('base64');
  const { kind, ...rest } = base;
  const sticker = { kind: 'sticker', mime: 'image/webp' };
  assert.deepEqual(
    parse({ thumbnail: jpeg, width: 4, height: 3, waitAckMs: 5 }),
    {
      ...rest,
      media: kind,
      caption: '',
      thumbnail: jpeg,
      width: 4,
      height: 3,
      waitAckMs: 5,
    },
  );
  assert.partialDeepStrictEqual(
    parse({ kind: 'document', mime: 'application/pdf', fileName: 'a b.pdf' }),
    { media: 'document', fileName: 'a b.pdf' },
  );
  for (const mime of ['image/webp', 'image/svg+xml', 'video/mp4'])
    assert.throws(() => parse({ mime }), {
      details: { reason: 'unsupported-media-type' },
    });
  assert.deepEqual(parse(voice), {
    ...rest,
    media: 'audio',
    mime: voice.mime,
    caption: '',
    seconds: 3,
    voice: { waveform: Buffer.from(waveform, 'base64') },
  });
  const { mime } = sticker;
  assert.deepEqual(parse(sticker), {
    ...rest,
    media: 'sticker',
    mime,
    caption: '',
  });
  assert.throws(() => parse({ ...sticker, bytes: 1024 * 1024 + 1 }), {
    details: { reason: 'sticker-too-large' },
  });
  for (const mime of ['audio/mp4', 'audio/ogg', 'audio/ogg; codecs=vorbis'])
    assert.throws(() => parse({ ...voice, mime }), {
      details: { reason: 'unsupported-voice-format' },
    });
  for (const wrong of [
    { voice: true },
    { ...voice, voice: undefined },
    { ...voice, voice: false },
    { ...voice, seconds: undefined },
    { ...voice, waveform: undefined },
    { ...voice, waveform: 'not base64' },
    { ...voice, waveform: Buffer.alloc(63).toString('base64') },
    { ...voice, waveform: Buffer.alloc(64, 101).toString('base64') },
    { kind: 'poll' },
    { kind: 'sticker' },
    { ...sticker, mime: 'application/was' },
    { ...sticker, caption: 'x' },
    { ...sticker, width: 512, height: 512 },
    { bytes: 0 },
    { bytes: 64 * 1024 * 1024 + 1 },
    { sha256: createHash('sha256').digest('base64') },
    { width: 4 },
    { width: 4, height: 0 },
    { seconds: 3 },
    { gif: true },
    { fileName: 'a.jpg' },
    { thumbnail: 'not base64' },
    { thumbnail: Buffer.from('PNG').toString('base64') },
    { thumbnail: Buffer.alloc(32769, 255).toString('base64') },
    { caption: 5 },
    { kind: 'audio', mime: 'audio/mpeg', caption: 'x' },
    { kind: 'document', mime: 'application/pdf' },
    { kind: 'document', mime: 'application/pdf', fileName: '../a' },
    { kind: 'video', mime: 'video/mp4', gif: 'yes' },
    { jid: 'Ana' },
    { key: '' },
  ])
    assert.throws(
      () => parse(wrong),
      { code: 'INVALID_ARGUMENT' },
      JSON.stringify(wrong),
    );
});
