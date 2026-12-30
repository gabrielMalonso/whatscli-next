import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WAMessage } from 'baileys';
import { messageOutput } from '../src/output.js';
import { Store } from '../src/store.js';
import { received } from './fixtures/media-daemon.js';
import { temporary } from './helpers.js';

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
    { ...bare, title: '\u200b' },
    // As a damaged store could give them.
    { text: 1, matchedText: '1' },
  ])
    assert.equal(preview(change), undefined);
});

test('a link preview never opens another site than the one that is read', () => {
  const opens = (text: string, matchedText: string) =>
    cards({ extendedTextMessage: { ...link, text, matchedText } }).linkPreview
      ?.url === matchedText;
  for (const [text, address] of [
    ['https://banco.example.com/x', 'https://banco.example.co'],
    ['https://banco.example.com.br', 'https://banco.example.com'],
    ['https://banco.example/?u=outro.example', 'outro.example'],
    ['https://banco.example/x', 'https://banco.example/'],
    ['meubanco.example', 'banco.example'],
    ['eu@banco.example', 'banco.example'],
    ['banco.example-outro.example', 'banco.example'],
    // Invisible inside, it reads as one address.
    ['https://banco.example.co\ufeffm/x', 'https://banco.example.co'],
    ['meu\ufeffbanco.example', 'banco.example'],
    ['https://banco.example.co\u200am', 'https://banco.example.co'],
    // Another one stands before it.
    ['https://a.example/ \n\n https://b.example/', 'https://b.example/'],
    ['veja:https://a.example/ https://b.example/', 'https://b.example/'],
    ['\ufeffhttps://a.example/ https://b.example/', 'https://b.example/'],
    // What is not of the web, or hides how it reads.
    ['https://banco.example@b.example/x', 'https://banco.example@b.example/x'],
    ['https://:banco@b.example/x', 'https://:banco@b.example/x'],
    ['\u202e https://b.example//elpmaxe', 'https://b.example//elpmaxe'],
    ['oi', 'oi'],
    ['3.50', '3.50'],
    ['eu@banco.example', 'eu@banco.example'],
    ['javascript:alert(1)', 'javascript:alert(1)'],
    ['file:///etc/passwd', 'file:///etc/passwd'],
    ['https://a.example/\u202egnp.exe', 'https://a.example/\u202egnp.exe'],
  ] as const)
    assert.equal(opens(text, address), false, text);
  for (const [text, address] of [
    ['Veja (https://a.example/b), hoje', 'https://a.example/b'],
    ['*https://a.example/b*', 'https://a.example/b'],
    ['https://a.example/b_(c)', 'https://a.example/b_(c)'],
    ['a.example/b?', 'a.example/b'],
    ['Linha\nHTTPS://A.example!', 'HTTPS://A.example'],
  ] as const)
    assert.equal(opens(text, address), true, text);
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
  const still = { ...place, isLive: true, comment: 'Aqui' };
  assert.partialDeepStrictEqual(cards({ locationMessage: still }).location, {
    caption: 'Aqui',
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
  const two = { ...question, selectableOptionsCount: 2 };
  assert.equal(cards({ pollCreationMessage: two }).poll!.multiple, true);
  assert.deepEqual(
    cards({ pollCreationMessage: { ...question, name: ' ' } }),
    none,
  );
});

test('a page that its texts almost fill comes without cards, as before them', () => {
  const text = `${link.text} ${'a'.repeat(65_000)}`;
  const jpegThumbnail = Buffer.alloc(16 * 1024, 1);
  const store = new Store(temporary());
  const rows = (length: number) =>
    store.messageViews(
      Array.from({ length }, () =>
        received('x', {
          extendedTextMessage: { ...link, text, jpegThumbnail },
        }),
      ),
      { mediaPreview: true },
    );
  assert.ok(rows(50).every((one) => one.linkPreview));
  const full = rows(100);
  assert.ok(full.every((one) => one.text === text && !one.linkPreview));
  assert.ok(Buffer.byteLength(JSON.stringify(full)) < 7 * 1024 * 1024);
  store.close();
});

test('a full page of cards at their limits is far from the 8 MiB of an answer', () => {
  // No character takes more room in JSON.
  const long = (count: number) => `a${'\u0001'.repeat(count)}`;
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
