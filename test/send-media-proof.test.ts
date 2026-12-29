import assert from 'node:assert/strict';
import { createHash, pbkdf2 } from 'node:crypto';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { WASocket } from 'baileys';
import { perform } from '../src/operations.js';
import { parseCommand } from '../src/protocol.js';
import { fileContent, MediaSender } from '../src/send-media.js';
import type { MediaSending, SendMediaCommand } from '../src/send-media.js';
import { Store } from '../src/store.js';
import { voice, voiceFile } from './fixtures/media-daemon.js';
import { opus } from './fixtures/sounds.js';
import { animated } from './fixtures/stickers.js';
import { keyServer } from './sdk-shapes/fixtures.js';
import { ANA, Device, jids, ME, offlineSdk } from './sdk-shapes/harness.js';

process.umask(0o077);

const plain = Buffer.alloc(100_000, 'fictional file ');
const kinds = {
  image: { mime: 'image/jpeg' },
  video: { mime: 'video/mp4' },
  audio: { mime: 'audio/mpeg' },
  document: { mime: 'application/pdf', fileName: 'fictional.pdf' },
  voice,
  sticker: { mime: 'image/webp' },
};
const files: Partial<Record<Kind, Buffer>> = {
  voice: voiceFile(),
  sticker: animated,
};
/** By the clock that the SDK's harness mocks. */
const delay = (ms: number) =>
  new Promise<void>((resolve) => void setTimeout(resolve, ms));
type Kind = keyof typeof kinds;
type Setup = {
  kind: Kind;
  /** `half`: the first one works, and no other. */
  upload?: 'works' | 'slow' | 'half';
  devices?: 'refused' | 'slow';
  /** The second file of a sticker. */
  sound?: Buffer;
};

/** One send through the pinned SDK's own socket; only the transport is played by the test. */
async function send({ kind, upload, devices, sound }: Setup) {
  const file = files[kind] ?? plain;
  const temporary = mkdtempSync(join(tmpdir(), 'send-media-'));
  const before = process.env.TMPDIR;
  const store = new Store(mkdtempSync(join(tmpdir(), 'send-media-store-')));
  const sdk = await offlineSdk();
  process.env.TMPDIR = temporary;
  const onDisk: string[] = [];
  let uploads = 0;
  try {
    if (devices === 'refused')
      sdk.respond((node) =>
        node.attrs.xmlns === 'usync'
          ? {
              tag: 'iq',
              attrs: { id: node.attrs.id!, type: 'error' },
              content: [{ tag: 'error', attrs: { code: '500', text: 'no' } }],
            }
          : undefined,
      );
    keyServer(sdk, {
      [ANA.lid]: { devices: [0], device: new Device() },
      [ME.lid]: { devices: [0, ME.device], device: new Device() },
    });
    // Without 'works', the SDK's own upload runs: the fake server names no host for it.
    const own = sdk.sock.waUploadToServer;
    const socket: WASocket = {
      ...sdk.sock,
      sendMessage: async (...args) => {
        const sent = await sdk.sock.sendMessage(...args);
        // As when WhatsApp is slow to name the devices, after the upload.
        if (devices === 'slow') await delay(45_000);
        return sent;
      },
      waUploadToServer: async (...args) => {
        uploads++;
        onDisk.push(...readdirSync(temporary));
        if (upload === 'slow') await delay(45_000);
        return upload && (upload !== 'half' || uploads === 1)
          ? { mediaUrl: 'https://mmg.whatsapp.net/up', directPath: '/up' }
          : own(...args);
      },
    };
    const command = parseCommand({
      command: 'send-media',
      jid: jids.anaLid,
      key: 'file-1',
      kind,
      ...kinds[kind],
      bytes: file.length,
      sha256: createHash('sha256').update(file).digest('hex'),
    });
    const phases: string[] = [];
    const sender = new MediaSender(new AbortController().signal);
    const sending: MediaSending = {
      connected: () => socket,
      perform: ({ operation, prepare, invoke }) =>
        perform(
          store,
          'file-1',
          operation,
          () => {},
          (messageId, destination) =>
            invoke(messageId, destination, { messageId }),
          {
            pending: new Map(),
            route: async () => assert.fail('A LID needs no route'),
            prepare,
          },
        ),
    };
    const phase = (name: string) => void phases.push(name);
    const { bytes, sha256, media, mime } = command as SendMediaCommand;
    const operation = {
      ...{ kind: 'send-media' as const, jid: jids.anaLid, caption: '' },
      ...{ bytes, sha256, media, mime },
    };
    const { record } = await sdk.run(() =>
      sound
        ? sender.run(
            {
              operation,
              prepare: async () => ({
                operation,
                content: fileContent({ media, mime, caption: '' }, file, sound),
                file,
                sound,
              }),
              phase,
            },
            sending,
          )
        : sender.send(
            {
              ...(command as SendMediaCommand),
              transfer: { receive: async () => file, phase },
            },
            sending,
          ),
    );
    return {
      record,
      phases,
      uploads,
      onDisk,
      left: readdirSync(temporary),
      relayed: sdk.sent.filter(({ tag }) => tag === 'message').length,
    };
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    await sdk.close();
    store.close();
  }
}

for (const kind of Object.keys(kinds) as Kind[])
  test(`the SDK sends ${kind} without a plain copy on disk, and sends nothing when its upload fails`, async () => {
    const good = await send({ kind, upload: 'works' });
    assert.equal(good.record.attempt, 'sdk-returned');
    assert.equal(good.record.notSent, undefined);
    assert.deepEqual(good.phases, ['recorded', 'uploaded']);
    assert.equal(good.relayed, 1);
    assert.equal(good.onDisk.length, 1);
    assert.match(good.onDisk[0]!, /-enc$/);
    assert.deepEqual(good.left, []);

    const failed = await send({ kind });
    assert.equal(failed.uploads, 1);
    assert.equal(failed.relayed, 0);
    assert.deepEqual(failed.phases, ['recorded']);
    assert.partialDeepStrictEqual(failed.record, {
      attempt: 'uncertain',
      acceptance: 'unknown',
      notSent: 'upload-failed',
    });
    assert.deepEqual(failed.left, []);
  });

test('the SDK sends a sticker with its sound as one message, and nothing when either upload fails', async () => {
  const sound = opus('proof');
  const good = await send({ kind: 'sticker', upload: 'works', sound });
  assert.equal(good.record.attempt, 'sdk-returned');
  assert.equal(good.uploads, 2);
  assert.equal(good.relayed, 1);
  assert.deepEqual(good.phases, ['recorded', 'uploaded']);
  for (const name of good.onDisk) assert.match(name, /-enc$/);
  assert.deepEqual(good.left, []);

  const half = await send({ kind: 'sticker', upload: 'half', sound });
  assert.equal(half.uploads, 2);
  assert.equal(half.relayed, 0);
  assert.deepEqual(half.phases, ['recorded']);
  assert.partialDeepStrictEqual(half.record, {
    attempt: 'uncertain',
    notSent: 'upload-failed',
  });
});

test('a slow disk takes no time of the mocked clock', async () => {
  // The threads that serve the disk are busy, so the SDK's encrypted copy waits.
  const busy = Array.from({ length: 24 }, () =>
    promisify(pbkdf2)('fictional', 'salt', 100_000, 64, 'sha512'),
  );
  const { phases, record } = await send({ kind: 'image', upload: 'works' });
  assert.deepEqual(phases, ['recorded', 'uploaded']);
  assert.equal(record.attempt, 'sdk-returned');
  await Promise.all(busy);
});

test('a long upload says that it goes on', async () => {
  const { phases } = await send({ kind: 'image', upload: 'slow' });
  assert.deepEqual(phases, ['recorded', 'uploading', 'uploaded']);
});

test('a long wait after the upload is not called an upload', async () => {
  const { phases } = await send({
    kind: 'image',
    upload: 'works',
    devices: 'slow',
  });
  assert.deepEqual(phases, ['recorded', 'uploaded', 'sending']);
});

test('a transfer that fails frees the place before its key', async () => {
  const store = new Store(mkdtempSync(join(tmpdir(), 'send-media-store-')));
  const sender = new MediaSender(new AbortController().signal);
  const pending = new Map();
  const one = (receive: () => Promise<Buffer>) =>
    sender.send(
      {
        ...(parseCommand({
          command: 'send-media',
          jid: jids.anaLid,
          key: 'file-1',
          kind: 'image',
          ...kinds.image,
          bytes: plain.length,
          sha256: createHash('sha256').update(plain).digest('hex'),
        }) as SendMediaCommand),
        transfer: { receive, phase: () => {} },
      },
      {
        connected: () => assert.fail('Nothing is sent here'),
        perform: ({ operation, prepare, invoke }) =>
          perform(
            store,
            'file-1',
            operation,
            () => {},
            (messageId, destination) => invoke(messageId, destination, {}),
            {
              pending,
              route: async () => assert.fail('A LID needs no route'),
              prepare,
            },
          ),
      },
    );
  try {
    const results = await Promise.allSettled([
      one(async () => Promise.reject(new Error('left'))),
      one(async () => Promise.reject(new Error('its turn came'))),
    ]);
    assert.deepEqual(
      results.map((r) => r.status === 'rejected' && r.reason.message),
      ['left', 'its turn came'],
    );
  } finally {
    store.close();
  }
});

test('a send that fails after its upload stays in doubt', async () => {
  const { record, phases } = await send({
    kind: 'image',
    upload: 'works',
    devices: 'refused',
  });
  assert.deepEqual(phases, ['recorded', 'uploaded']);
  assert.equal(record.attempt, 'uncertain');
  assert.equal(record.notSent, undefined);
});
