import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WAMessage } from 'baileys';
import { messageOutput } from '../src/output.js';
import { received } from './fixtures/media-daemon.js';

type Content = NonNullable<WAMessage['message']>;
type Options = NonNullable<Parameters<typeof messageOutput>[1]>;

const image = Buffer.from('Fictional thumbnail');
const row = (message: Content, options: Options = { mediaPreview: true }) =>
  messageOutput(received('x', message), options);
const cards = (message: Content, options?: Options) => {
  const { linkPreview, location, poll } = row(message, options);
  return { linkPreview, location, poll };
};
const none = { linkPreview: undefined, location: undefined, poll: undefined };

const link = {
  text: 'Veja https://loja.exemplo.invalid/promo hoje',
  matchedText: 'https://loja.exemplo.invalid/promo',
  title: ' Promoção de balões ',
  description: 'Só nesta semana',
  jpegThumbnail: image,
};
const place = {
  degreesLatitude: -10.5,
  degreesLongitude: 20.25,
  name: 'Praça Inventada',
  address: 'Rua dos Exemplos, 100',
  url: 'https://outro.exemplo.invalid',
  jpegThumbnail: image,
};
const question = {
  name: 'Qual balão?',
  options: [{ optionName: 'Azul' }, { optionName: 'Verde' }],
  selectableOptionsCount: 1,
  encKey: Buffer.from('fictional key'),
};

test('a card is there only when a client asks, and never of a deleted or view-once message', () => {
  const all: Content[] = [
    { extendedTextMessage: link },
    { locationMessage: place },
    { pollCreationMessageV3: question },
  ];
  for (const content of all) {
    assert.notDeepEqual(cards(content), none);
    const plain = row(content, {});
    for (const name of Object.keys(none)) assert.ok(!(name in plain));
    const source = 'revoke' as const;
    const deletion = { status: 'deleted' as const, source, observedAt: 1 };
    assert.deepEqual(cards(content, { mediaPreview: true, deletion }), none);
    assert.deepEqual(cards({ viewOnceMessage: { message: content } }), none);
    // One that disappears is shown while it is here.
    assert.deepEqual(
      cards({ ephemeralMessage: { message: content } }),
      cards(content),
    );
  }
});

test('a link preview needs its address in the text, and something to show', () => {
  const preview = (change: object) =>
    cards({ extendedTextMessage: { ...link, ...change } }).linkPreview;
  assert.deepEqual(preview({}), {
    url: link.matchedText,
    title: 'Promoção de balões',
    description: 'Só nesta semana',
    thumbnail: image.toString('base64'),
  });
  // As the store keeps it.
  assert.deepEqual(
    preview({ jpegThumbnail: image.toString('base64') }),
    preview({}),
  );
  const bare = { title: ' ', description: null, jpegThumbnail: null };
  assert.deepEqual(preview({ ...bare, title: 'Loja' }), {
    url: link.matchedText,
    title: 'Loja',
  });
  // Cut between characters, not inside one.
  assert.equal(preview({ title: '🎈'.repeat(400) })?.title, '🎈'.repeat(300));
  const long = `https://exemplo.invalid/${'a'.repeat(2048)}`;
  for (const change of [
    bare,
    { matchedText: null },
    { matchedText: 'https://banco.exemplo.invalid' },
    { matchedText: 'Veja https://loja.exemplo.invalid/promo' },
    { text: long, matchedText: long },
  ])
    assert.equal(preview(change), undefined);
});

test('a location says where, never the address that its sender adds', () => {
  const { location } = cards({ locationMessage: place });
  assert.deepEqual(location, {
    latitude: -10.5,
    longitude: 20.25,
    name: 'Praça Inventada',
    address: 'Rua dos Exemplos, 100',
    thumbnail: image.toString('base64'),
  });
  const live = { degreesLatitude: 0, degreesLongitude: 0, caption: 'Indo' };
  assert.deepEqual(cards({ liveLocationMessage: live }).location, {
    latitude: 0,
    longitude: 0,
    caption: 'Indo',
    live: true,
  });
  for (const change of [
    { degreesLatitude: 90.1 },
    { degreesLatitude: NaN },
    { degreesLongitude: -181 },
    { degreesLongitude: null },
  ])
    assert.deepEqual(cards({ locationMessage: { ...place, ...change } }), none);
});

test('a poll says its question and options, never its key or its answer', () => {
  const poll = { question: 'Qual balão?', options: ['Azul', 'Verde'] };
  for (const kind of [
    'pollCreationMessage',
    'pollCreationMessageV2',
    'pollCreationMessageV3',
    'pollCreationMessageV5',
    'pollCreationMessageV6',
  ])
    assert.deepEqual(cards({ [kind]: question }).poll, poll);
  const quiz = { ...question, correctAnswer: { optionName: 'Verde' } };
  assert.deepEqual(cards({ pollCreationMessage: quiz }).poll, poll);
  const many = Array.from({ length: 21 }, (_, index) => ({
    optionName: `Opção ${index}`,
  }));
  const wide = cards({
    pollCreationMessage: {
      ...question,
      options: many,
      selectableOptionsCount: 0,
    },
  }).poll!;
  assert.equal(wide.options.length, 20);
  assert.deepEqual([wide.multiple, wide.truncated], [true, true]);
  assert.deepEqual(
    cards({ pollCreationMessage: { ...question, name: ' ' } }),
    none,
  );
});

test('a full page of cards at their limits is far from the 8 MiB of an answer', () => {
  // No character takes more room in JSON.
  const long = (count: number) => '\u0001'.repeat(count);
  const url = `https://exemplo.invalid/${'a'.repeat(2024)}`;
  const jpegThumbnail = Buffer.alloc(16 * 1024, 1);
  const contents: Content[] = [
    {
      extendedTextMessage: {
        text: url,
        matchedText: url,
        title: long(400),
        description: long(600),
        jpegThumbnail,
      },
    },
    {
      locationMessage: {
        ...place,
        name: long(300),
        address: long(600),
        comment: long(600),
        jpegThumbnail,
      },
    },
    {
      pollCreationMessage: {
        ...question,
        name: long(400),
        options: Array.from({ length: 30 }, () => ({ optionName: long(300) })),
      },
    },
  ];
  for (const content of contents) {
    const page = JSON.stringify(
      Array.from({ length: 100 }, () => row(content)),
    );
    assert.ok(Buffer.byteLength(page) < 4 * 1024 * 1024);
  }
  const over = { ...link, jpegThumbnail: Buffer.alloc(16 * 1024 + 1) };
  const { linkPreview } = cards({ extendedTextMessage: over });
  assert.equal(linkPreview!.thumbnail, undefined);
});
