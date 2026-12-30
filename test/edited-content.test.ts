import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { proto } from 'baileys';
import { editedContent } from '../src/message-edits.js';
import { isViewOnce, messageOutput } from '../src/output.js';

test('an edit is read in each form it can take, and keeps what guards the message', () => {
  const mediaKey = Buffer.alloc(32, 5);
  const info = { messageSecret: Buffer.alloc(32, 7) };
  const photo = {
    imageMessage: {
      mimetype: 'image/jpeg',
      mediaKey,
      caption: 'Fictional typo',
    },
  };
  const quote = {
    stanzaId: 'fictional-quoted',
    participant: '12025550199@s.whatsapp.net',
    quotedMessage: { conversation: 'Fictional question' },
  };
  const apply = (previous: proto.IMessage, edited: proto.IMessage) => {
    const message = editedContent(edited, previous);
    const { text, contentType, quote, forwarded } = messageOutput({
      key: { remoteJid: '900000000000101@lid', id: 'fictional', fromMe: false },
      message,
    });
    return {
      message,
      shown: { text, contentType, quote: quote?.text ?? null, forwarded },
    };
  };
  const preview = {
    extendedTextMessage: {
      text: 'Fictional old https://e.invalid',
      mediaKey,
      thumbnailDirectPath: '/fictional',
      contextInfo: quote,
    },
  };
  // The key of a link preview is no file: the words are the new text.
  for (const edited of [
    { conversation: 'Fictional new' },
    { extendedTextMessage: { text: 'Fictional new' } },
    // It names the quoted message without its content.
    {
      extendedTextMessage: {
        text: 'Fictional new',
        mediaKey,
        contextInfo: { stanzaId: quote.stanzaId },
      },
    },
  ])
    assert.deepEqual(apply(preview, edited).shown, {
      text: 'Fictional new',
      contentType: 'extendedTextMessage',
      quote: 'Fictional question',
      forwarded: undefined,
    });
  // A caption taken out leaves the file.
  for (const edited of [
    { conversation: '' },
    { extendedTextMessage: {} },
    { imageMessage: { caption: '' } },
  ]) {
    const { message } = apply(photo, edited);
    assert.equal(message.imageMessage?.caption, '');
    assert.deepEqual(message.imageMessage?.mediaKey, mediaKey);
  }
  for (const wrapper of ['viewOnceMessage', 'viewOnceMessageV2'] as const) {
    const once = {
      ephemeralMessage: { message: { [wrapper]: { message: photo } } },
    };
    for (const edited of [{ conversation: 'Fictional new' }, photo])
      assert.ok(isViewOnce(apply(once, edited).message), wrapper);
  }
  // The mark can also be only on one of the two, in either form.
  const marked = {
    imageMessage: { ...photo.imageMessage, viewOnce: true },
  };
  const wrapped = { viewOnceMessageV2: { message: photo } };
  const reply = {
    extendedTextMessage: { text: 'Fictional typo', contextInfo: quote },
  };
  for (const [previous, edited] of [
    [photo, wrapped],
    [{ ephemeralMessage: { message: photo } }, wrapped],
    [photo, marked],
    [marked, photo],
    [reply, wrapped],
  ] as const)
    assert.ok(isViewOnce(apply(previous, edited).message));
  assert.ok(!isViewOnce(apply(photo, photo).message));
  // An audio has no caption: the words show.
  assert.equal(
    apply({ audioMessage: { mediaKey } }, { conversation: 'Fictional new' })
      .shown.text,
    'Fictional new',
  );
  const { message, shown } = apply(
    {
      extendedTextMessage: {
        text: 'Fictional typo',
        contextInfo: {
          forwardingScore: 2,
          isForwarded: true,
          expiration: 86_400,
        },
      },
    },
    { conversation: 'Fictional new', messageContextInfo: info },
  );
  assert.equal(shown.forwarded, true);
  assert.equal(message.extendedTextMessage?.contextInfo?.expiration, 86_400);
  assert.deepEqual(message.messageContextInfo, info);
});
