import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { parseCommand } from '../src/protocol.js';
import { rpc } from '../src/rpc.js';
import type { RequestRecord } from '../src/store.js';
import { daemon, jid, received } from './fixtures/media-daemon.js';
import { image, mediaKey } from './fixtures/media-files.js';

process.umask(0o077);
const other = '12025550102@s.whatsapp.net';
const from = (id: string, fromMe = false) => ({ jid, id, fromMe });
const digest = (data: string) => createHash('sha256').update(data);

/** As the SDK stores it: its own object, with bytes as base64 text. */
const message = (
  id: string,
  content: proto.IMessage,
  fromMe = false,
): WAMessage => ({
  ...received(id, proto.Message.fromObject(content)),
  key: { remoteJid: jid, id, fromMe },
});
const text = (words: string, contextInfo: proto.IContextInfo = {}) => ({
  extendedTextMessage: { text: words, contextInfo },
});

const sticker = (path: string, mimetype = 'image/webp') => ({
  ...image(path).imageMessage,
  mimetype,
});

async function running(ids: string[], seeds: WAMessage[]) {
  const runtime = await daemon(ids, [
    ...seeds,
    {
      ...received('hello', { conversation: 'Hello' }),
      key: { remoteJid: other, id: 'hello', fromMe: false },
    },
  ]);
  return {
    ...runtime,
    forward: (source: object, key: string) =>
      rpc(runtime.directory, {
        command: 'forward',
        jid: other,
        key,
        source: source as ReturnType<typeof from>,
      }) as Promise<{
        ok: boolean;
        code?: string;
        data: RequestRecord;
        details?: { reason?: string };
      }>,
    /** What the last send put in the message. */
    last: async (id: string | null) => {
      const { to, content } = await runtime.until(({ sent }) => sent === id);
      assert.equal(to, other);
      return content!;
    },
  };
}

test('forwarded words carry the mark, the count and the mentions, without the quote', async () => {
  const runtime = await running(
    [],
    [
      message(
        'reply',
        text('Fictional reply @1', {
          stanzaId: 'quoted',
          quotedMessage: { conversation: 'Fictional quote' },
          mentionedJid: [other],
        }),
      ),
      message(
        'mine',
        text('Fictional own @1', { mentionedJid: [other] }),
        true,
      ),
      message(
        'often',
        text('Fictional chain', { forwardingScore: 4, isForwarded: true }),
        true,
      ),
    ],
  );
  try {
    const first = await runtime.forward(from('reply'), 'f1');
    assert.partialDeepStrictEqual(first, {
      ok: true,
      data: {
        attempt: 'sdk-returned',
        operation: {
          kind: 'forward',
          jid: other,
          source: from('reply'),
          text: 'Fictional reply @1',
          score: 1,
          mentions: [other],
        },
      },
    });
    assert.deepEqual(
      (await runtime.last(first.data.messageId)).extendedTextMessage,
      {
        text: 'Fictional reply @1',
        contextInfo: {
          forwardingScore: 1,
          isForwarded: true,
          mentionedJid: [other],
        },
      },
    );
    const own = await runtime.forward(from('mine', true), 'f2');
    assert.deepEqual(
      (await runtime.last(own.data.messageId)).extendedTextMessage,
      { text: 'Fictional own @1', contextInfo: { mentionedJid: [other] } },
    );
    const often = await runtime.forward(from('often', true), 'f3');
    assert.equal(
      (await runtime.last(often.data.messageId)).extendedTextMessage
        ?.contextInfo?.forwardingScore,
      4,
    );

    const again = await runtime.forward(from('reply'), 'f1');
    assert.equal(again.data.messageId, first.data.messageId);
    const conflict = await runtime.forward(from('mine', true), 'f1');
    assert.equal(conflict.code, 'KEY_CONFLICT');
    assert.equal(runtime.told.filter(({ sent }) => sent).length, 3);
  } finally {
    await runtime.stop();
  }
});

test('a forwarded file goes up again from the kept copy, as it was', async () => {
  const waveform = Buffer.from([1, 9, 3]);
  const thumbnail = Buffer.from('ffd8ff00', 'hex');
  const runtime = await running(
    [],
    [
      message('photo', {
        imageMessage: {
          ...image('photo').imageMessage,
          caption: 'Fictional caption',
          contextInfo: { stanzaId: 'quoted', mentionedJid: [other] },
          width: 4,
          height: 3,
          jpegThumbnail: thumbnail,
        },
      }),
      message('gif', {
        videoMessage: {
          ...image('gif').imageMessage,
          mimetype: 'video/mp4',
          gifPlayback: true,
        },
      }),
      message('document', {
        documentMessage: {
          ...image('document').imageMessage,
          mimetype: 'application/pdf',
          fileName: 'fictional.pdf',
          pageCount: 3,
          jpegThumbnail: thumbnail,
        },
      }),
      message('voice', {
        audioMessage: {
          url: 'https://mmg.whatsapp.net/voice',
          directPath: '/voice',
          mimetype: 'audio/ogg; codecs=opus',
          mediaKey,
          seconds: 7,
          ptt: true,
          waveform,
        },
      }),
    ],
  );
  try {
    const asked = () => runtime.told.flatMap((told) => told.asked ?? []);
    const photo = await runtime.forward(from('photo'), 'f1');
    const sha256 = digest('Fictional file photo').digest('hex');
    assert.partialDeepStrictEqual(photo.data.operation, {
      text: 'Fictional caption',
      media: 'image',
      bytes: 20,
      sha256,
      score: 1,
    });
    assert.partialDeepStrictEqual(
      (await runtime.last(photo.data.messageId)).imageMessage,
      {
        directPath: '/up',
        mimetype: 'image/jpeg',
        caption: 'Fictional caption',
        width: 4,
        height: 3,
        jpegThumbnail: thumbnail.toString('base64'),
        fileSha256: Buffer.from(sha256, 'hex').toString('base64'),
        contextInfo: {
          forwardingScore: 1,
          isForwarded: true,
          mentionedJid: [other],
        },
      },
    );
    const voice = await runtime.forward(from('voice'), 'f2');
    assert.partialDeepStrictEqual(
      (await runtime.last(voice.data.messageId)).audioMessage,
      { seconds: 7, ptt: true, waveform: waveform.toString('base64') },
    );
    // Brought once: the next time it comes from the kept copy.
    assert.deepEqual(asked(), ['photo', 'voice']);
    await runtime.forward(from('photo'), 'f3');
    assert.deepEqual(asked(), ['photo', 'voice']);

    for (const [id, expected] of [
      ['gif', { videoMessage: { gifPlayback: true } }],
      [
        'document',
        {
          documentMessage: {
            fileName: 'fictional.pdf',
            mimetype: 'application/pdf',
            pageCount: 3,
            jpegThumbnail: thumbnail.toString('base64'),
          },
        },
      ],
    ] as const) {
      const { data } = await runtime.forward(from(id), id);
      assert.partialDeepStrictEqual(
        await runtime.last(data?.messageId ?? null),
        expected,
      );
    }

    runtime.uploads('fail');
    const failed = await runtime.forward(from('photo'), 'f4');
    assert.partialDeepStrictEqual(failed.data, {
      attempt: 'uncertain',
      notSent: 'upload-failed',
    });
  } finally {
    await runtime.stop();
  }
});

test('a forwarded sticker stays one, with its marks and that of the forward', async () => {
  const pngThumbnail = Buffer.from('89504e47', 'hex');
  const runtime = await running(
    [],
    [
      message('sticker', {
        stickerMessage: {
          ...sticker('sticker'),
          width: 512,
          height: 480,
          isAiSticker: true,
          accessibilityLabel: 'Fictional robot',
          pngThumbnail,
          contextInfo: { stanzaId: 'quoted', forwardingScore: 2 },
        },
      }),
    ],
  );
  try {
    const { data } = await runtime.forward(from('sticker'), 'f1');
    const sha256 = digest('Fictional file sticker').digest();
    assert.partialDeepStrictEqual(data, {
      attempt: 'sdk-returned',
      operation: {
        kind: 'forward',
        text: '',
        score: 3,
        media: 'sticker',
        bytes: 22,
        sha256: sha256.toString('hex'),
      },
    });
    const { stickerMessage } = await runtime.last(data.messageId);
    assert.partialDeepStrictEqual(stickerMessage, {
      directPath: '/up',
      mimetype: 'image/webp',
      width: 512,
      height: 480,
      isAnimated: false,
      isAiSticker: true,
      accessibilityLabel: 'Fictional robot',
      pngThumbnail: pngThumbnail.toString('base64'),
      fileSha256: sha256.toString('base64'),
      contextInfo: { forwardingScore: 3, isForwarded: true },
    });
    assert.equal(stickerMessage!.contextInfo!.stanzaId, undefined);
    const again = await runtime.forward(from('sticker'), 'f1');
    assert.equal(again.data.messageId, data.messageId);
    assert.equal(runtime.told.filter(({ sent }) => sent).length, 1);
  } finally {
    await runtime.stop();
  }
});

test('a forward that cannot be whole is refused, and records nothing', async () => {
  const runtime = await running(
    ['old-lost', 'expired-again', 'held-caption', 'held-file'],
    [
      message('sticker', { stickerMessage: { mimetype: 'image/webp' } }),
      message('lottie', {
        lottieStickerMessage: {
          message: { stickerMessage: sticker('lottie', 'application/was') },
        },
      }),
      message('lottie-inside', {
        stickerMessage: { ...sticker('lottie-inside'), isLottie: true },
      }),
      message('sound', {
        audioStickerMessage: {
          message: {
            stickerMessage: {
              ...sticker('sound'),
              audioMessage: { mimetype: 'audio/mp4', mediaKey },
            },
          },
        },
      }),
      message('sticker-once', {
        viewOnceMessageV2: { message: { stickerMessage: sticker('once') } },
      }),
      message('caption-only', { imageMessage: { caption: 'Fictional' } }),
      message('words', { conversation: 'Fictional old words' }),
      // WhatsApp refused this own message.
      { ...message('refused', { conversation: 'Fictional' }, true), status: 0 },
      message('gone', { conversation: 'Fictional deleted text' }),
      message('revoke', {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.REVOKE,
          key: { remoteJid: jid, id: 'gone', fromMe: true },
        },
      }),
    ],
  );
  try {
    for (const [id, reason] of [
      ['old-lost', 'media-unavailable'],
      ['once', 'view-once'],
      ['sticker', 'not-forwardable'],
      ['lottie', 'not-forwardable'],
      ['lottie-inside', 'not-forwardable'],
      ['sound', 'sound-not-brought'],
      ['sticker-once', 'view-once'],
      ['caption-only', 'not-forwardable'],
      ['gone', undefined],
      ['unknown', undefined],
    ] as const) {
      const answer = await runtime.forward(from(id), id);
      assert.equal(answer.code, 'PRECONDITION_FAILED', id);
      assert.equal(answer.details?.reason, reason, id);
      assert.equal((await runtime.request(id)).data, null, id);
    }
    const refused = await runtime.forward(from('refused', true), 'refused');
    assert.equal(refused.details?.reason, 'not-forwardable');
    // WhatsApp lost this one, and the phone sent it again.
    const { data } = await runtime.forward(from('expired-again'), 'again');
    assert.equal(data.attempt, 'sdk-returned');

    // Edited or deleted by its sender while the file or the route comes.
    let edits = 0;
    const edited = (id: string, editedMessage: proto.IMessage) => ({
      emit: [
        'messages.upsert',
        {
          type: 'notify',
          messages: [
            // Plain: it goes to the runtime's process as JSON.
            received(`edit-${edits}`, {
              protocolMessage: {
                // From the sender's side: their own message, in the chat with us.
                key: {
                  remoteJid: '12025550199@s.whatsapp.net',
                  id,
                  fromMe: true,
                },
                type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
                editedMessage,
                timestampMs: 1700000000000 + ++edits * 1000,
              },
            }),
          ],
        },
      ] as [string, unknown],
    });
    // Another caption, and another file with the same one.
    for (const [id, change] of [
      ['held-caption', { caption: 'New' }],
      ['held-file', { mediaKey: Buffer.alloc(32, 8).toString('base64') }],
    ] as const) {
      const forward = runtime.forward(from(id), id);
      await runtime.until(({ asked }) => asked === id);
      const imageMessage = {
        ...image(id).imageMessage,
        mediaKey: mediaKey.toString('base64'),
        ...change,
      } as unknown as proto.Message.IImageMessage;
      await runtime.order(edited(id, { imageMessage }));
      await runtime.order({ release: true });
      assert.equal((await forward).details?.reason, 'source-changed', id);
    }
    await runtime.order({ holdRoute: true });
    const words = runtime.forward(from('words'), 'words');
    await runtime.until(({ routing }) => routing !== undefined);
    await runtime.order(edited('words', { conversation: 'New words' }));
    await runtime.order({ release: true });
    assert.equal((await words).details?.reason, 'source-changed');
    runtime.told.length = 0;
    const deleted = runtime.forward(from('words'), 'deleted');
    await runtime.until(({ routing }) => routing !== undefined);
    await runtime.order({
      emit: [
        'messages.delete',
        {
          keys: [from('words')].map(({ jid, ...key }) => ({
            ...key,
            remoteJid: jid,
          })),
        },
      ],
    });
    await runtime.order({ release: true });
    assert.equal((await deleted).code, 'PRECONDITION_FAILED');
    for (const key of ['held-caption', 'held-file', 'words', 'deleted'])
      assert.equal((await runtime.request(key)).data, null);
    assert.equal(runtime.told.filter(({ sent }) => sent).length, 0);
  } finally {
    await runtime.stop();
  }
});

test('one file at a time also for a forward; words do not wait', async () => {
  const runtime = await running(
    ['held-file', 'photo'],
    [message('words', { conversation: 'Fictional words' })],
  );
  try {
    const first = runtime.forward(from('held-file'), 'first');
    await runtime.until(({ asked }) => asked === 'held-file');
    const second = await runtime.forward(from('photo'), 'second');
    assert.equal(second.details?.reason, 'too-many-uploads');
    assert.partialDeepStrictEqual(await runtime.send().line(), {
      details: { reason: 'too-many-uploads' },
    });
    const words = await runtime.forward(from('words'), 'words');
    assert.equal(words.data.attempt, 'sdk-returned');
    await runtime.order({ release: true });
    assert.equal((await first).data.attempt, 'sdk-returned');
    // The place is free, and the record outlives its source.
    const { data } = await runtime.forward(from('photo'), 'second');
    assert.equal(data.attempt, 'sdk-returned');
    await runtime.order({
      emit: [
        'messages.delete',
        { keys: [{ remoteJid: jid, id: 'photo', fromMe: false }] },
      ],
    });
    const again = await runtime.forward(from('photo'), 'second');
    assert.equal(again.data.messageId, data.messageId);
  } finally {
    await runtime.stop();
  }
});

test('a forward names one exact message', () => {
  const base = { command: 'forward', jid: other, key: 'f', source: from('a') };
  assert.deepEqual(parseCommand(base), base);
  for (const source of [
    undefined,
    'a',
    { id: 'a', fromMe: false },
    { jid, id: 'a' },
    { jid: 'Ana', id: 'a', fromMe: true },
    { ...from('a'), text: 'x' },
  ])
    assert.throws(() => parseCommand({ ...base, source }), {
      code: 'INVALID_ARGUMENT',
    });
});
