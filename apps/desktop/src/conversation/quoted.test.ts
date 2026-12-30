import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMessages } from './message.ts';
import type { Quote } from './message.ts';
import { originals, quotedOf } from './quoted.ts';

const quote = (contentType: string, change: Partial<Quote> = {}): Quote => ({
  jid: null,
  id: 'm1',
  participant: null,
  deleted: false,
  text: null,
  contentType,
  mentions: [],
  ...change,
});
const original = (contentType: string, change: Record<string, unknown>) =>
  readMessages(
    [
      {
        jid: '12025550101@s.whatsapp.net',
        id: 'm1',
        fromMe: false,
        timestamp: 1000,
        contentType,
        ...change,
      },
    ],
    '12025550101@s.whatsapp.net',
  )[0]!;
const line = (type: string, change?: Record<string, unknown>) =>
  quotedOf(quote(type), change ? original(type, change) : null).line;

test('a quote without text tells what the message is', () => {
  assert.equal(line('audioMessage', { media: { seconds: 4 } }), '0:04 Áudio');
  assert.equal(
    line('documentMessage', { media: { fileName: 'mapa.pdf' } }),
    'mapa.pdf',
  );
  assert.equal(line('imageMessage', { media: {} }), 'Foto');
  const cards = [{ name: 'Robô\nLimonada' }, { name: 'Dragão' }];
  assert.equal(
    line('contactMessage', { contacts: { cards: cards.slice(1) } }),
    'Dragão',
  );
  assert.equal(
    line('contactsArrayMessage', { contacts: { cards } }),
    'Robô Limonada e mais 1',
  );
  const animated = { media: { animated: true } };
  assert.equal(line('videoMessage', animated), 'GIF');
  assert.equal(line('stickerMessage', animated), 'Figurinha');
});

test('without the message itself only its kind is known', () => {
  assert.equal(line('audioMessage'), 'Áudio');
  assert.equal(line('documentMessage'), 'Documento');
  assert.equal(line('unknownMessage'), 'Mensagem indisponível');
});

test('another message with the same ID lends nothing', () => {
  const photo = original('imageMessage', { media: { thumbnail: 'AAAA' } });
  const file = original('documentMessage', { media: { fileName: 'a.pdf' } });
  assert.equal(quotedOf(quote('documentMessage'), photo).thumbnail, null);
  assert.equal(originals([photo]).get('m1'), photo);
  assert.equal(originals([photo, file, photo]).get('m1'), null);
});

test('a quote never shows what was deleted or is to be seen once', () => {
  const photo = (change: Record<string, unknown>) =>
    original('imageMessage', { media: { thumbnail: 'AAAA' }, ...change });
  const image = quote('imageMessage');
  assert.equal(quotedOf(image, photo({})).thumbnail, 'AAAA');
  for (const [asked, message] of [
    [image, photo({ media: { thumbnail: 'AAAA', viewOnce: true } })],
    [image, photo({ deletion: { source: 'revoke' } })],
    [{ ...image, deleted: true }, photo({})],
  ] as const)
    assert.equal(quotedOf(asked, message).thumbnail, null);
  const once = photo({ media: { viewOnce: true } });
  const captioned = quotedOf({ ...image, text: 'Legenda' }, once);
  assert.deepEqual([captioned.line, captioned.text], ['Foto', null]);
  const deleted = quotedOf({ ...image, text: 'Oi', deleted: true }, photo({}));
  assert.deepEqual([deleted.line, deleted.text], ['Mensagem apagada', null]);
});
