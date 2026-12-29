import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from '../list/model.ts';
import type { ChatRow } from '../list/rows.ts';
import {
  besides,
  chosenIn,
  findingOf,
  mostChats,
  mostMessages,
} from './finding.ts';
import type { Group } from './finding.ts';

const chat = (key: string, timestamp: number, pinned?: true): Item => ({
  type: 'chat',
  key,
  chat: { jid: key, title: key, timestamp } as ChatRow,
  ...(pinned && { pinned }),
});
const found = (key: string): Item => ({
  type: 'found',
  key,
  found: {
    jid: 'a@g.us',
    text: key,
    query: 'x',
    brief: { id: key } as never,
  },
});
const note = (key: string, waiting: boolean): Item => ({
  type: 'note',
  key: `note:${key}`,
  text: waiting ? 'Procurando…' : 'Nada.',
  waiting,
});
const heading: Item = { type: 'heading', key: 'heading:x', text: 'x' };
const many = (count: number, item: (key: string) => Item) =>
  Array.from({ length: count }, (_, index) => item(`${index}`));

const groups: Group[] = [
  {
    key: 'chat',
    name: 'Ações em Baronesa Abacate',
    chat: 'Baronesa Abacate',
    actions: [
      { icon: 'archive', label: 'Arquivar', run: () => {} },
      { icon: 'opened', label: 'Marcar como não lida', run: () => {} },
    ],
  },
  {
    key: 'places',
    name: 'Ir para',
    actions: [{ icon: 'chat', label: 'Oficina', run: () => {} }],
  },
];
const keys = (finding: ReturnType<typeof findingOf>) =>
  finding.sections.map(({ key, rows }) => [key, ...rows.map(({ key }) => key)]);

test('without a text, the chats of late come first, also before an old pinned one', () => {
  const finding = findingOf(
    [chat('old', 1, true), chat('new', 9), chat('middle', 5)],
    ' ',
    groups,
  );
  assert.deepEqual(keys(finding), [
    ['chats', 'new', 'middle', 'old'],
    ['chat', 'chat:Arquivar', 'chat:Marcar como não lida'],
    ['places', 'places:Oficina'],
  ]);
  assert.equal(chosenIn(finding, null)?.key, 'new');
  assert.equal(finding.more, false);
});

test('actions are found without accents, and those of the open chat by its name', () => {
  const actions = (query: string) =>
    keys(findingOf([], query, groups)).flatMap(([, ...rows]) => rows);
  assert.deepEqual(actions('NAO LIDA'), ['chat:Marcar como não lida']);
  assert.deepEqual(actions('baron'), [
    'chat:Arquivar',
    'chat:Marcar como não lida',
  ]);
  assert.deepEqual(actions('xyz'), []);
});

test('what does not fit is known, and the names read are only of the messages shown', () => {
  const items = [
    heading,
    ...many(mostChats, (key) => chat(`c${key}`, 1)),
    heading,
    ...many(mostMessages + 1, found),
    note('found', true),
  ];
  const finding = findingOf(items, 'x', []);
  assert.deepEqual(
    finding.sections.map(({ rows, note }) => [rows.length, note]),
    [
      [mostChats, null],
      [mostMessages, null],
    ],
  );
  assert.equal(finding.more, true);
  const [first, end] = finding.messages;
  assert.deepEqual(
    items.slice(first, end).map(({ type }) => type),
    Array.from({ length: mostMessages }, () => 'found'),
  );
});

test('what is still missing is said in a word or two, and nothing found takes no room', () => {
  const notes = (query: string, waiting: boolean) =>
    findingOf(
      [note('chats', waiting), note('found', waiting)],
      query,
      [],
    ).sections.map(({ note }) => note);
  assert.deepEqual(notes('ab', true), ['Procurando…', 'Procurando…']);
  assert.deepEqual(notes('a', true), ['Procurando…', '2 letras ou mais']);
  assert.deepEqual(notes('ab', false), []);
});

test('a fast Enter does nothing to a chat while an answer can still come', () => {
  const early = findingOf([note('chats', true)], 'arquivar', groups);
  assert.equal(chosenIn(early, null), undefined);
  // Where the arrows went, it is no surprise.
  assert.equal(
    chosenIn(early, besides(early, undefined, 1))?.key,
    'chat:Arquivar',
  );
  const late = findingOf([note('chats', false)], 'arquivar', groups);
  assert.equal(chosenIn(late, null)?.key, 'chat:Arquivar');
  // The name of a chat is for opening it, also when the chats could not be read.
  for (const query of ['baronesa', ''])
    assert.equal(chosenIn(findingOf([], query, groups), null), undefined);
  const better = findingOf(
    [found('m'), note('chats', true)],
    'arquivar',
    groups,
  );
  assert.equal(chosenIn(better, null)?.key, 'm');
});

test('the arrows go around, and what is gone leaves them at the start', () => {
  const finding = findingOf([chat('a', 2), chat('b', 1)], '', []);
  const at = (key: string) => chosenIn(finding, key);
  assert.equal(besides(finding, at('a'), 1), 'b');
  assert.equal(besides(finding, at('b'), 1), 'a');
  assert.equal(besides(finding, at('a'), -1), 'b');
  assert.equal(besides(finding, undefined, -1), 'b');
  assert.equal(at('gone')?.key, 'a');
  assert.equal(besides(findingOf([], '', []), undefined, 1), null);
});
