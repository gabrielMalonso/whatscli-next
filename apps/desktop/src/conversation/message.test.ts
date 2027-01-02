import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  countsOf,
  dayLabel,
  dayTitle,
  disappearingNotice,
  itemsOf,
  kindOf,
  place,
  readMessages,
  size,
  whenLabel,
} from './message.ts';
import type { Message } from './message.ts';
import { safeText } from '../list/text.ts';

const chat = '12025550101@s.whatsapp.net';
const read = (...items: Record<string, unknown>[]): Message[] =>
  readMessages(
    items.map((item) => ({
      jid: chat,
      fromMe: false,
      participant: null,
      timestamp: 1_700_000_000,
      contentType: 'conversation',
      ...item,
    })),
    chat,
  );
const ids = (messages: readonly Message[] | null) =>
  messages?.map(({ id }) => id).join('');
const some = (list: string, extra = {}) =>
  read(...[...list].map((id) => ({ id, ...extra })));

test('a page goes over what is known and keeps unchanged messages', () => {
  const known = some('edcba');
  assert.equal(place(known, some('dc')), known);
  assert.equal(ids(place(known, some('hgfed'), true)), 'hgfedcba');
  assert.equal(ids(place(known, some('ba987'))), 'edcba987');
  // One appeared between known ones, and one is gone.
  assert.equal(ids(place(known, some('dXb'))), 'edXba');
  // Newer than the newest page: no longer there.
  assert.equal(ids(place(known, some('dcb'), true)), 'dcba');
  assert.equal(place(known, some('xyz')), null);
  const marked = place(known, some('dc', { status: 3 }))!;
  assert.equal(marked[0], known[0]);
  assert.equal(marked[1]!.status, 3);
});

test('a message keeps the chat it came from, and is told apart by author', () => {
  const lid = '900000001@lid';
  const [joined, plain, own] = read(
    { id: 'a', jid: lid },
    { id: 'a', jid: undefined },
    { id: 'a', fromMe: true },
  );
  assert.equal(joined!.jid, lid);
  assert.equal(plain!.jid, chat);
  assert.equal(new Set([joined!.key, plain!.key, own!.key]).size, 3);
});

test('who received a message is unknown without receipts, and not nobody', () => {
  const receipts = { delivered: 3, read: 0 };
  assert.deepEqual(
    read({ id: 'a' }, { id: 'b', receipts }).map((message) => message.receipts),
    [null, receipts],
  );
});

test('only an answer with messages is accepted', () => {
  assert.throws(() => readMessages({}, chat));
  assert.throws(() => readMessages([1], chat));
  const [odd] = read({ id: 5, text: {}, reactions: 'x', media: [], quote: 1 });
  assert.deepEqual(
    [odd!.id, odd!.text, odd!.reactions, odd!.media, odd!.quote],
    [null, null, [], null, null],
  );
});

test('forwarded and edited are told only when the runtime says so', () => {
  const marks = read(
    { id: 'a' },
    { id: 'b', forwarded: true, edited: true },
    { id: 'c', forwarded: 'true', edited: 1 },
    { id: 'd', editOf: { id: 'x' } },
    { id: 'e', edited: true, deletion: { source: 'revoke' } },
  ).map(({ forwarded, edited }) => [forwarded, edited]);
  assert.deepEqual(marks, [
    [false, false],
    [true, true],
    [false, false],
    [false, true],
    [false, false],
  ]);
});

test('a deleted message has no ticks', () => {
  const ticks = read(
    { id: 'a', fromMe: true, status: 3 },
    { id: 'b', fromMe: true, status: 3, deletion: { source: 'revoke' } },
  ).map(({ status }) => status);
  assert.deepEqual(ticks, [3, null]);
});

test('a message is normal, waiting for its content, of the system or hidden', () => {
  const kinds = read(
    { id: 'a' },
    { id: 'b', contentType: null },
    { id: 'c', stubType: 2 },
    { id: 'd', stubType: 39 },
    { id: 'e', contentType: 'reactionMessage' },
    { id: 'f', contentType: null, deletion: { source: 'revoke' } },
    { id: 'g', contentType: null, deletion: { source: 'messages.delete' } },
    { id: 'h', contentType: null, viewOnce: true },
  ).map(kindOf);
  assert.deepEqual(kinds, [
    'normal',
    'waiting',
    'waiting',
    'system',
    'hidden',
    'normal',
    'hidden',
    'normal',
  ]);
});

test('one to be seen once is known only by what the runtime says, and its caption is not shown', () => {
  const once = read(
    { id: 'a', contentType: null, viewOnce: true },
    { id: 'b', text: 'Legenda', media: { viewOnce: true } },
    { id: 'c', contentType: null },
    { id: 'd', contentType: null, stubType: 2 },
    { id: 'e', media: { viewOnce: true }, deletion: { source: 'revoke' } },
  );
  assert.deepEqual(
    once.map(({ viewOnce }) => viewOnce),
    [true, true, false, false, false],
  );
  assert.equal(once[1]!.text, null);
});

test('a disappearing message says how long it lasts only when that is known', () => {
  const [week, unknown, none] = read(
    { id: 'a', disappearing: { seconds: 604_800 } },
    { id: 'b', disappearing: { seconds: null } },
    { id: 'c' },
  ).map(({ disappearing }) => disappearing);
  assert.deepEqual(
    [week, unknown, none],
    [{ seconds: 604_800 }, { seconds: null }, null],
  );
  const notices = [604_800, 86_400, 7_776_000, 3600, 129_600, null].map(
    disappearingNotice,
  );
  assert.deepEqual(notices, [
    'Mensagem temporária · 7 dias',
    'Mensagem temporária · 24 horas',
    'Mensagem temporária · 90 dias',
    'Mensagem temporária · 1 hora',
    'Mensagem temporária · 36 horas',
    'Mensagem temporária',
  ]);
});

test('rows have day separators, groups, and one line for system events in a row', () => {
  const day = 86400;
  const at = new Date(2026, 0, 5, 12).getTime() / 1000;
  const items = itemsOf(
    read(
      { id: 'g', timestamp: at, stubType: 39 },
      { id: 'f', timestamp: at, contentType: 'reactionMessage' },
      { id: 'e', timestamp: at, stubType: 39 },
      { id: 'd', timestamp: at },
      { id: 'c', timestamp: at },
      { id: 'b', timestamp: at - day, fromMe: true },
      { id: 'a', timestamp: at - day },
    ),
    ({ fromMe }) => (fromMe ? 'own' : 'other'),
    new Date(at * 1000),
  );
  assert.deepEqual(
    items.map(({ key, day, joined, message }) => [
      key.at(-1),
      day,
      joined,
      message !== null,
    ]),
    [
      ['a', 'Ontem, 4 de janeiro', false, true],
      ['b', null, false, true],
      ['c', 'Hoje', false, true],
      ['d', null, true, true],
      ['g', null, false, false],
    ],
  );
});

test('a pin of a message is a notice that says whose it is, and an unpin leaves none', () => {
  const pin = { contentType: 'pinInChatMessage', pin: { value: true } };
  const own = { ...pin, fromMe: true };
  const messages = read(
    { id: 'i', stubType: 39 },
    // From a runtime that does not say whether it pins or unpins.
    { id: 'h', contentType: pin.contentType },
    { id: 'g', ...own, status: 1 },
    { id: 'f', ...own, status: 0 },
    { id: 'e', ...pin, pin: { value: false } },
    { id: 'd', ...own, status: 2 },
    { id: 'c', ...pin },
    { id: 'b', stubType: 39 },
    { id: 'a' },
  );
  const items = itemsOf(messages, () => 'other', new Date());
  assert.deepEqual(
    items.map(({ key, message, pin }) => [
      key.at(-1),
      message !== null,
      pin?.id ?? null,
    ]),
    [
      ['a', true, null],
      ['b', false, null],
      ['c', false, 'c'],
      ['d', false, 'd'],
      ['i', false, null],
    ],
  );
});

test('days, sizes and invisible characters', () => {
  const now = new Date(2026, 0, 12, 0, 5);
  const label = (day: number) => dayLabel(new Date(2026, 0, day, 23, 59), now);
  assert.equal(label(11), 'Ontem');
  assert.equal(label(7), 'Quarta-feira');
  assert.equal(label(5), '05/01/2026');
  assert.equal(size(5_200_000), '5,2 MB');
  assert.equal(size(0), '1 kB');
  assert.equal(size(null), '');
  assert.equal(safeText('a\u202eb\u0007\r\nc 👩\u200d🚀'), 'ab\nc 👩\u200d🚀');
});

test('the day over its messages has a name, and the year only when it is another', () => {
  const title = (now: Date, ...day: [number, number, number]) =>
    dayTitle(new Date(...day, 23, 59), now);
  const now = new Date(2026, 11, 31, 0, 5);
  assert.equal(title(now, 2026, 11, 31), 'Hoje');
  assert.equal(title(now, 2026, 11, 30), 'Ontem, 30 de dezembro');
  assert.equal(title(now, 2026, 11, 26), 'Sábado, 26 de dezembro');
  assert.equal(title(now, 2026, 11, 18), 'Sexta, 18 de dezembro');
  assert.equal(title(now, 2025, 11, 24), 'Quarta, 24 de dezembro de 2025');
  const later = new Date(2027, 0, 1, 0, 5);
  assert.equal(title(later, 2026, 11, 31), 'Ontem, 31 de dezembro de 2026');
  assert.equal(title(later, 2027, 0, 1), 'Hoje');
});

test('a mention keeps its address, also from a runtime that does not tell them', () => {
  const text =
    'Oi @12345678901234/@12345678901236 e @12025550101 https://a.invalid/@12345678901235/b';
  const [told, untold] = read(
    {
      id: 'a',
      text,
      mentions: ['1@lid'],
      quote: { text, mentions: ['2@lid'] },
    },
    { id: 'b', text, quote: { text } },
  );
  assert.deepEqual(told!.mentions, ['1@lid']);
  assert.deepEqual(told!.quote!.mentions, ['2@lid']);
  // Only what no telephone can be: a number that fits one stays as written.
  assert.deepEqual(untold!.mentions, [
    '12345678901234@lid',
    '12345678901236@lid',
  ]);
  assert.deepEqual(untold!.quote!.mentions, [
    '12345678901234@lid',
    '12345678901236@lid',
  ]);
});

test('the times of a direct chat and the counts of a group are told apart', () => {
  const [direct, group, none] = readMessages(
    [
      { id: 'a', receipts: { readAt: 1_800_000_060_000 } },
      { id: 'b', receipts: { delivered: 3, read: 1 } },
      { id: 'c' },
    ],
    '1@g.us',
  );
  const unknown = { delivered: null, read: null, played: null };
  assert.equal(direct!.receipts, null);
  assert.deepEqual(direct!.times, { ...unknown, read: 1_800_000_060_000 });
  assert.deepEqual(group!.receipts, { delivered: 3, read: 1 });
  assert.deepEqual(group!.times, unknown);
  assert.deepEqual([none!.receipts, none!.times], [null, unknown]);
  const now = new Date(2026, 11, 29, 12);
  const at = (day: number) => new Date(2026, 11, day, 1, 39).getTime();
  assert.equal(whenLabel(at(29), now), 'Hoje às 01:39');
  assert.equal(whenLabel(at(28), now), 'Ontem às 01:39');
  assert.equal(whenLabel(at(9), now), '09/12/2026 às 01:39');
});

test('each reaction says whose it is, and the bubble only how many of each', () => {
  const [message] = read({
    reactions: [
      { emoji: '👍', fromMe: false, sender: '1@lid' },
      { emoji: '❤️', fromMe: true, sender: null },
      { emoji: '👍', fromMe: null, sender: '' },
      // Of a community's announcements, which the runtime cannot read.
      { emoji: null, fromMe: false, sender: '2@lid' },
    ],
  });
  assert.deepEqual(message!.reactions, [
    { emoji: '👍', fromMe: false, sender: '1@lid' },
    { emoji: '❤️', fromMe: true, sender: null },
    { emoji: '👍', fromMe: null, sender: null },
  ]);
  assert.deepEqual(countsOf(message!.reactions), [
    ['👍', 2],
    ['❤️', 1],
  ]);
});
