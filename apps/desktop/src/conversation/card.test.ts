import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardOf } from './card.ts';
import { readMessages } from './message.ts';

test('a link preview names the site that opens, whatever the sender calls it', () => {
  const link = (linkPreview: object) => cardOf({ linkPreview });
  assert.deepEqual(
    link({
      url: 'https://www.loja.example/promo?x=1',
      title: ' Banco\nInventado ',
      description: 'Só hoje',
      thumbnail: 'QQ==',
    }),
    {
      kind: 'link',
      address: 'https://www.loja.example/promo?x=1',
      title: 'Banco Inventado',
      about: 'Só hoje',
      end: 'www.loja.example',
      thumbnail: 'QQ==',
    },
  );
  const opens = (url: string) => {
    const card = link({ url, title: 'x' });
    return card?.kind === 'link' ? [card.address, card.end] : null;
  };
  assert.deepEqual(opens('loja.example/a'), [
    'https://loja.example/a',
    'loja.example',
  ]);
  // Letters that only look like others show what they are.
  assert.deepEqual(opens('https://bаnco.example'), [
    'https://xn--bnco-53d.example/',
    'xn--bnco-53d.example',
  ]);
  for (const url of ['', 'javascript:alert(1)', 'https://'])
    assert.equal(opens(url), null);
  const bare = link({ url: 'https://a.example', thumbnail: 'QQ==' });
  assert.equal(bare?.kind === 'link' && bare.title, 'a.example');
});

test('a location opens the map at its point, and says when it was on the way', () => {
  const place = (location: object) => cardOf({ location });
  const point = { latitude: -10.5, longitude: 20.25 };
  assert.deepEqual(
    place({ ...point, name: 'Praça', address: 'Rua dos Exemplos, 100' }),
    {
      kind: 'place',
      address: 'https://www.google.com/maps?q=-10.5,20.25',
      title: 'Praça',
      about: 'Rua dos Exemplos, 100',
      end: 'Abrir no Google Maps',
      caption: '',
      thumbnail: null,
    },
  );
  const title = (location: object) => {
    const card = place(location);
    return card?.kind === 'place' ? [card.title, card.about] : null;
  };
  assert.deepEqual(title(point), ['Localização', '']);
  assert.deepEqual(title({ ...point, live: true }), [
    'Localização em tempo real',
    '',
  ]);
  assert.deepEqual(title({ ...point, address: 'Rua' }), ['Rua', '']);
  assert.equal(title({ latitude: '1', longitude: 2 }), null);
  const way = { latitude: 1e-7, longitude: -0.1234567, live: true };
  assert.partialDeepStrictEqual(place({ ...way, caption: 'Indo' }), {
    address: 'https://www.google.com/maps?q=0,-0.123457',
    end: 'Um ponto do caminho · Abrir no Google Maps',
    caption: 'Indo',
  });
});

test('a poll has its question and options, and a message without a card has none', () => {
  const poll = { question: 'Cor?', options: ['Azul', ' ', 1, 'Verde'] };
  assert.deepEqual(cardOf({ poll }), {
    kind: 'poll',
    question: 'Cor?',
    options: ['Azul', 'Verde'],
    multiple: false,
    more: false,
  });
  assert.partialDeepStrictEqual(
    cardOf({ poll: { ...poll, multiple: true, truncated: true } }),
    { multiple: true, more: true },
  );
  assert.equal(cardOf({ poll: { question: ' ' } }), null);
  const row = { id: 'a', contentType: 'locationMessage' };
  const deletion = { source: 'revoke' };
  assert.deepEqual(
    readMessages([row, { ...row, poll }, { ...row, poll, deletion }], 'x').map(
      ({ card }) => card?.kind,
    ),
    [undefined, 'poll', undefined],
  );
});
