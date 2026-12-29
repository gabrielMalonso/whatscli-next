import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocksOf, inBlocks } from './blocks.ts';
import type { Item } from './model.ts';

type Chat = Extract<Item, { type: 'chat' }>;
const now = new Date(2026, 11, 29, 9, 0);
const chat = (
  key: string,
  day: number | null,
  place?: 'pinned' | 'back' | 'waiting',
): Chat =>
  ({
    type: 'chat',
    key,
    chat: {
      timestamp:
        day === null ? null : new Date(2026, 11, day, 22, 0).getTime() / 1000,
    },
    ...(place && { [place]: true }),
  }) as Chat;
const said = (...chats: Chat[]) =>
  inBlocks(chats, (chat) => chat, now).map((item) =>
    item.type === 'heading' ? item.text : item.key,
  );

test('chats stand under the heading of their day, after the pinned ones and those that wait', () => {
  assert.deepEqual(
    said(
      chat('pinned', 1, 'pinned'),
      chat('back', 1, 'back'),
      chat('waiting', 24, 'waiting'),
      // The clock of another computer can be ahead.
      chat('tomorrow', 30),
      chat('today', 29),
      chat('yesterday', 28),
      chat('two days', 27),
      chat('six days', 23),
      chat('a week', 22),
      chat('no date', null),
    ),
    [
      'Fixadas',
      'pinned',
      'De volta',
      'back',
      'Esperando você',
      'waiting',
      'Hoje',
      'tomorrow',
      'today',
      'Ontem',
      'yesterday',
      'Últimos 7 dias',
      'two days',
      'six days',
      'Mais antigas',
      'a week',
      'Sem data',
      'no date',
    ],
  );
  assert.deepEqual(said(), []);
});

test('a chat out of place brings no heading a second time', () => {
  assert.deepEqual(
    said(chat('one', 28), chat('newer', 29), chat('other', 28)),
    ['Ontem', 'one', 'newer', 'other'],
  );
});

test('each block has its name, its rows and how many come before', () => {
  const items = inBlocks(
    [chat('one', 29), chat('two', 29), chat('three', 28)],
    (chat) => chat,
    now,
  );
  const note: Item = { type: 'note', key: 'n', text: '', waiting: false };
  assert.deepEqual(blocksOf([...items, note]), [
    { key: 'block:heading:Hoje', name: 'Hoje', from: 1, end: 3, before: 0 },
    { key: 'block:heading:Ontem', name: 'Ontem', from: 4, end: 5, before: 2 },
  ]);
  // Starred messages have no heading.
  assert.deepEqual(blocksOf([chat('one', 29)]), [
    { key: 'block', name: null, from: 0, end: 1, before: 0 },
  ]);
});
