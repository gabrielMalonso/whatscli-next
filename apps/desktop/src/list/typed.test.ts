import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invitedBy, phonesAmong, samePhone, typedIn } from './typed.ts';

// Fictional accounts and numbers.
const account = '5561900000100';
const phones = (text: string, from = account) =>
  typedIn(text, from).map(({ phone }) => phone);
const mobile = '+5511987654321';

test('a number is understood in each way that people write it', () => {
  for (const text of [
    '+55 11 98765-4321',
    '+5511987654321',
    '5511987654321',
    '55 (11) 98765.4321',
    '(11) 98765-4321',
    '11 9 8765 4321',
    '11987654321',
    '011 98765-4321',
    '0 15 11 98765-4321',
    '0055 11 98765-4321',
    ' \u202a+55 11 98765\u20114321\u202c ',
    // Without the ninth digit.
    '11 8765-4321',
    '+55 11 8765-4321',
    'wa.me/5511987654321',
    'https://wa.me/+5511987654321?text=11%2091234-5678',
    'https://api.whatsapp.com/send?text=oi&phone=5511987654321',
    'https://api.whatsapp.com/send/?phone=55+11+98765-4321&text',
    'whatsapp://send?phone=5511987654321',
    'fala com o Davi, 11 98765-4321, é o encanador',
    'Davi (11)98765-4321.',
    'tel:+5511987654321',
  ])
    assert.deepEqual(phones(text), [mobile], text);
  assert.deepEqual(phones('(11) 3456-7890'), ['+551134567890']);
  assert.deepEqual(phones('+1 (202) 555-0143'), ['+12025550143']);
  assert.deepEqual(phones('00 351 912 345 678'), ['+351912345678']);
  assert.deepEqual(phones('(+51) 987 654 321'), ['+51987654321']);
  assert.deepEqual(phones('ligue +1 202 555 0143 hoje'), ['+12025550143']);
});

test('a mobile without an area code gets that of the account, which is said', () => {
  assert.deepEqual(typedIn('98765-4321', account), [
    { phone: '+5561987654321', added: '61' },
  ]);
  assert.deepEqual(typedIn('98765-4321', '12025550100'), []);
  // Among words it is as likely an order or a document.
  assert.deepEqual(phones('pedido 987654321 pronto'), []);
});

test('each number of a text comes once, in its order, up to three', () => {
  assert.deepEqual(
    phones('wa.me/5511987654321 21 99876-5432 e 11 98765-4321'),
    [mobile, '+5521998765432'],
  );
  assert.deepEqual(phones('11 98765-4321 21 99876-5432'), [
    mobile,
    '+5521998765432',
  ]);
  assert.equal(
    phones('11 98765-4321, 11 98765-4322, 11 98765-4323, 11 98765-4324').length,
    3,
  );
});

test('what is no telephone number gives none', () => {
  for (const text of [
    '',
    'Oficina',
    '1234',
    '11 9876',
    '119.876.543-21',
    '11.987.654/0001-32',
    '98765-432',
    '30/12/2026',
    '30-12-2026',
    '2026-12-30',
    '0800 123 4567',
    '20 98765-4321',
    // Of another country, which only `+` or `00` says.
    '12025550143',
    'https://exemplo.com/11987654321',
    'https://wa.me/message/ABC123',
    'pedido A11987654321',
    '11987654321@exemplo.com',
    '34191.79001 01043.510047 91020.150008 1 98760000012345',
  ])
    assert.deepEqual(phones(text), [], text);
});

test('one mobile has two spellings, and no other number does', () => {
  assert.ok(samePhone('+55 11 98765-4321', '+551187654321'));
  assert.ok(!samePhone('+5511987654321', '+5521987654321'));
  // A landline is of somebody else.
  assert.ok(!samePhone('+5511934567890', '+551134567890'));
  assert.ok(samePhone('+12025550143', '12025550143'));
});

test('a number among words says where it is written', () => {
  const found = (text: string) =>
    phonesAmong(text).map(({ at, text: written, phone }) => {
      assert.equal(text.slice(at, at + written.length), written);
      return [written, phone];
    });
  assert.deepEqual(found('Davi (11) 98765\u20114321, ou +1 202 555-0143.'), [
    ['(11) 98765\u20114321', mobile],
    ['+1 202 555-0143', '+12025550143'],
  ]);
  // Each line of a list is its own.
  assert.deepEqual(
    found('+351 912 345 678\n912 345 679\nEscadas: 11\n98765-4321'),
    [['+351 912 345 678', '+351912345678']],
  );
  assert.deepEqual(found('(11 98765-4321)'), [['11 98765-4321', mobile]]);
  for (const text of [
    '98765-4321',
    'CPF 123.456.789-09',
    'CEP 12345-678',
    'pedido 1234567890123',
    'em 30/12/2026 às 10:30',
    'R$ 11.987.654,32',
    '@5511987654321',
    'nota_11987654321',
  ])
    assert.deepEqual(found(text), [], text);
});

test('a link of WhatsApp says whom it is to and what it brings, and no other one does', () => {
  for (const address of [
    'https://wa.me/5511987654321',
    'http://www.wa.me/+5511987654321/',
    'https://wa.me/%2B5511987654321',
    'https://api.whatsapp.com/send?phone=5511987654321',
    'https://web.whatsapp.com/send/?phone=+55+11+98765-4321',
  ])
    assert.deepEqual(invitedBy(address), { phone: mobile, text: '' }, address);
  assert.deepEqual(invitedBy('https://wa.me/12025550143?text=Oi%2C+tudo%3F'), {
    phone: '+12025550143',
    text: 'Oi, tudo?',
  });
  for (const address of [
    'https://wa.me/',
    'https://wa.me/message/ABC123',
    'https://wa.me/qr/5511987654321',
    'https://wa.me/123',
    'https://wa.me/?text=oi',
    'https://wa.me.exemplo.invalid/5511987654321',
    'https://exemplo.invalid/wa.me/5511987654321',
    'https://exemplo.invalid/send?phone=5511987654321',
    'https://chat.whatsapp.com/5511987654321',
    'https://whatsapp.com/channel/5511987654321',
    'mailto:5511987654321@wa.me',
    'wa.me/5511987654321',
  ])
    assert.equal(invitedBy(address), null, address);
});
