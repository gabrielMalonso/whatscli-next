import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from '../list/items.ts';
import type { ChatRow } from '../list/rows.ts';
import { besides, chosenIn, fewest, findingOf, withMore } from './finding.ts';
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
const many = (count: number, item: (key: string) => Item) =>
  Array.from({ length: count }, (_, index) => item(`${index}`));

const groups: Group[] = [
  {
    key: 'chat',
    name: 'Ações em Baronesa Abacate',
    chat: 'Baronesa Abacate',
    actions: [
      { icon: 'archive', label: 'Arquivar', run: () => {} },
      { icon: 'unread', label: 'Marcar como não lida', run: () => {} },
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
  // Only those of late: what is not there is found by its name.
  const more = findingOf(
    many(fewest.chats + 1, (key) => chat(key, 1)),
    '',
    [],
  );
  assert.equal(more.sections[0]!.rows.length, fewest.chats);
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

test('what does not fit is a row away, and the names read are only of the messages shown', () => {
  const items = [
    ...many(fewest.chats, (key) => chat(`c${key}`, 1)),
    ...many(fewest.found + 1, (key) => found(`f${key}`)),
    note('found', true),
  ];
  const shown = (most = fewest) => {
    const finding = findingOf(items, 'xy', [], most);
    const [first, end] = finding.messages;
    assert.deepEqual([first, end], [fewest.chats, fewest.chats + most.found]);
    return finding.sections.map(({ rows, note }) => [
      rows.length,
      rows.at(-1)!.key,
      note,
    ]);
  };
  const chats = [fewest.chats, `c${fewest.chats - 1}`, null];
  assert.deepEqual(shown(), [chats, [fewest.found + 1, 'more:found', null]]);
  const last = findingOf(items, 'xy', []).sections[1]!.rows.at(-1)!;
  assert.equal('more' in last && last.next, `f${fewest.found}`);
  // All that was read, and the rest is on its way.
  assert.deepEqual(shown(withMore(fewest, 'found')), [
    chats,
    [fewest.found + 1, `f${fewest.found}`, 'Procurando…'],
  ]);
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

test('a number stands after its chats and before the messages, and Enter takes the first of them', () => {
  const dial = (account: string) => ({
    key: `dial:${account}`,
    account,
    phone: '+5511987654321',
  });
  const at = (items: Item[], several = false) =>
    findingOf(
      items,
      '11987654321',
      [],
      fewest,
      [dial('1'), dial('2')],
      several,
    );
  const finding = at([chat('a', 1), found('m')]);
  assert.deepEqual(keys(finding), [
    ['chats', 'a'],
    ['number', 'dial:1', 'dial:2'],
    ['found', 'm'],
  ]);
  assert.equal(chosenIn(finding, null)?.key, 'a');
  assert.equal(chosenIn(at([found('m')]), null)?.key, 'dial:1');
  assert.deepEqual(
    at([], true).sections.map(({ name }) => name),
    ['Conversar com +55 11 98765-4321'],
  );
  // The chat with it can still come.
  assert.deepEqual(keys(at([note('chats', true)])), [['chats']]);
});
