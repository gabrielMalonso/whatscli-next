import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { Call } from '../bridge.ts';
import { Everyone } from '../conversation/people.ts';
import type { Away } from '../snoozing/snoozes.ts';
import { Lists } from './lists.ts';
import { searchDelayMs } from './model.ts';

const [one, two] = ['12025550100', '12025550150'];
const vera = '12025550190@s.whatsapp.net';
type Row = {
  jid: string;
  at: number;
  unread?: boolean;
  archived?: boolean;
  name?: string;
  pinnedAt?: number;
};

/** Two runtimes with these chats, and what each was asked. */
function setup(chats: Record<string, Row[]>, away?: Away) {
  const asked: string[] = [];
  const down = new Set<string>();
  const call: Call = async (account, command) => {
    if (down.has(account))
      throw Object.assign(new Error('Esta conta não está conectada.'), {
        code: 'NOT_CONNECTED',
      });
    if (command.command === 'chats') {
      if (!command.pinned && !command.unread)
        asked.push(`${account} ${command.offset}`);
      return chats[account]!.filter(
        (row) =>
          (command.unread !== true || row.unread) &&
          (!command.pinned || row.pinnedAt) &&
          (command.archived === undefined ||
            !!row.archived === (command.archived === true)),
      )
        .toSorted((a, b) =>
          command.pinned ? b.pinnedAt! - a.pinnedAt! : b.at - a.at,
        )
        .slice(command.offset, command.offset + command.limit)
        .map(
          ({ jid, at, name, pinnedAt, unread = false, archived = false }) => ({
            jid,
            ...(pinnedAt && { pinnedAt }),
            name: name ?? null,
            contact: null,
            unread,
            archived,
            pending: {},
            activity: { timestamp: at },
            lastMessage: { id: 'last', fromMe: false, contentType: 'x' },
          }),
        );
    }
    if (
      (command.command === 'search' || command.command === 'starred') &&
      command.offset === 0
    )
      return chats[account]!.map(({ jid, at }) => ({
        id: `${account} ${at}`,
        jid,
        fromMe: false,
        timestamp: at,
        text: `vera ${account}`,
        contentType: 'conversation',
      }));
    return [];
  };
  const lists = new Lists(call, new Everyone(call), away && { of: () => away });
  return { lists, list: lists.all([one, two]), asked, down };
}

const headings = (list: ReturnType<typeof setup>['list']) =>
  list.items.flatMap((item) => (item.type === 'heading' ? [item.text] : []));

/** Whose each row is, and when it was, in the order on screen, under one heading of time. */
const shown = (list: ReturnType<typeof setup>['list']) =>
  list.items
    .filter(({ key }) => key !== old)
    .map((item) =>
      item.type === 'chat'
        ? `${item.account === one ? 1 : 2} ${item.chat.timestamp}`
        : item.type === 'found'
          ? `${item.account === one ? 1 : 2} found ${item.found.brief.timestamp}`
          : 'text' in item
            ? item.text
            : item.key,
    );

/** Every time here is of long ago. */
const old = 'heading:Mais antigas';

const many = (account: string, count: number, from: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    jid: `${account.slice(-3)}${index}@g.us`,
    at: from - index * 10,
  }));

test('chats of every account stand by time, and one person in two stays two chats', async () => {
  const { list } = setup({
    [one]: [
      { jid: vera, at: 50, name: 'Vera' },
      { jid: '1@g.us', at: 30 },
    ],
    [two]: [
      { jid: '2@g.us', at: 40 },
      { jid: vera, at: 20, name: 'Vera' },
    ],
  });
  const hide = list.show();
  await settle();
  assert.deepEqual(shown(list), ['1 50', '2 40', '1 30', '2 20']);
  const keys = list.items.map(({ key }) => key);
  assert.equal(new Set(keys).size, 5);

  // Opening one opens only that one, in its account.
  list.pick(keys[4]!);
  assert.deepEqual(
    [list.opened?.account, list.opened?.jid, list.active],
    [two, vera, 4],
  );
  const opened = list.openedSnapshot();
  list.pick(keys[4]!);
  assert.equal(list.openedSnapshot(), opened);
  list.pick(keys[1]!);
  assert.deepEqual([list.opened?.account, list.active], [one, 1]);
  assert.equal(list.move(1), 2);
  hide();
});

test('the pinned chats of every account stand first, the last one pinned at the top', async () => {
  const { list } = setup({
    [one]: [
      { jid: '1@g.us', at: 90 },
      { jid: '2@g.us', at: 10, pinnedAt: 3 },
      { jid: '3@g.us', at: 20, pinnedAt: 1 },
    ],
    [two]: [
      { jid: '1@g.us', at: 95 },
      { jid: '2@g.us', at: 30, pinnedAt: 2 },
    ],
  });
  const hide = list.show();
  await settle();
  assert.deepEqual(shown(list), [
    'Fixadas',
    '1 10',
    '2 30',
    '1 20',
    '2 95',
    '1 90',
  ]);
  assert.deepEqual(headings(list), ['Fixadas', 'Mais antigas']);
  hide();
});

test('each account is read as far as the screen needs, and no further', async () => {
  const { list, asked } = setup({
    [one]: many(one, 250, 10_000),
    // All of them older than the first hundred of the other account.
    [two]: many(two, 250, 8_500),
  });
  const hide = list.show();
  await settle();
  list.look(0, 10);
  await settle();
  assert.deepEqual(asked, [`${one} 0`, `${two} 0`]);
  // The end of what is read of the first account, where chats of both alternate.
  list.look(90, 100);
  await settle();
  assert.deepEqual(asked.slice(2), [`${one} 100`]);
  for (let turn = 0; turn < 12; turn++) {
    list.look(list.items.length - 10, list.items.length);
    await settle();
  }
  const times = list.items.flatMap((item) =>
    item.type === 'chat' ? [item.chat.timestamp!] : [],
  );
  assert.equal(times.length, 500);
  assert.deepEqual(
    times,
    times.toSorted((a, b) => b - a),
  );
  hide();
});

test('an account that is down hides nothing of the others, and comes back', async () => {
  const { lists, list, down } = setup({
    [one]: [{ jid: '1@g.us', at: 30 }],
    [two]: [{ jid: '2@g.us', at: 40 }],
  });
  down.add(two);
  const hide = list.show();
  await settle();
  assert.deepEqual(shown(list), ['1 30']);
  assert.equal(list.of(one)!.problem, null);
  assert.match(list.of(two)!.problem!, /não está conectada/);
  down.clear();
  lists.receive({ type: 'changed', account: two });
  await settle();
  assert.deepEqual(shown(list), ['2 40', '1 30']);
  // What was read stays when it goes away.
  down.add(two);
  lists.receive({ type: 'changed', account: two });
  await settle();
  assert.deepEqual(shown(list), ['2 40', '1 30']);
  hide();
});

test('filters are of every account, and leave the list of each one alone', async () => {
  const { lists, list } = setup({
    [one]: [
      { jid: '1@g.us', at: 30, unread: true },
      { jid: '3@g.us', at: 10, archived: true },
    ],
    [two]: [{ jid: '2@g.us', at: 40 }],
  });
  const hide = list.show();
  list.choose('unread');
  await settle();
  // The other account has none, which is not said while there is one here.
  assert.deepEqual(shown(list), ['1 30']);
  list.choose('archived');
  await settle();
  assert.deepEqual(shown(list), ['1 10']);
  assert.equal(lists.of(one).filter, 'all');
  assert.equal(lists.of(two).filter, 'all');
  hide();
});

test('a chat that was opened and read leaves the unread ones with the next, also of another account', async () => {
  const chats = {
    [one]: [{ jid: vera, at: 50, unread: true }],
    [two]: [{ jid: vera, at: 40, unread: true }],
  };
  const { lists, list } = setup(chats);
  list.show();
  list.choose('unread');
  const ready = async () => {
    await settle();
    list.look(0, 10);
    await settle();
  };
  await ready();
  assert.deepEqual(shown(list), ['1 50', '2 40']);
  list.openChat(one, vera);
  assert.deepEqual(shown(list), ['1 50', '2 40']);
  chats[one]![0]!.unread = false;
  lists.receive({ type: 'changed', account: one });
  await ready();
  assert.deepEqual(shown(list), ['1 50', '2 40']);
  list.openChat(two, vera);
  assert.deepEqual(shown(list), ['2 40']);
  // The first is opened again as any other.
  list.openChat(one, vera);
  assert.deepEqual([list.opened?.account, list.opened?.jid], [one, vera]);
});

test('a search finds chats and messages of every account', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { lists, list } = setup({
    [one]: [
      { jid: vera, at: 50, name: 'Vera' },
      { jid: '1@g.us', at: 30 },
    ],
    [two]: [{ jid: vera, at: 40, name: 'Vera' }],
  });
  const hide = list.show();
  await settle();
  list.scrolled(70);
  list.search('vera');
  assert.equal(list.scroll, 0);
  t.mock.timers.tick(searchDelayMs);
  await settle();
  assert.deepEqual(shown(list), [
    'Conversas',
    '1 50',
    '2 40',
    'Mensagens',
    '1 found 50',
    '2 found 40',
    '1 found 30',
  ]);
  list.pick(list.items[5]!.key);
  assert.deepEqual(
    [list.opened?.account, list.opened?.messageId],
    [two, `${two} 40`],
  );
  assert.equal(lists.of(two).opened, null);
  list.search('');
  assert.equal(list.scroll, 70);
  assert.deepEqual(shown(list), ['1 50', '2 40', '1 30']);
  hide();
});

test('the starred messages of every account stand by time', async () => {
  const { list, down } = setup({
    [one]: [
      { jid: vera, at: 50 },
      { jid: '1@g.us', at: 30 },
    ],
    [two]: [{ jid: vera, at: 40 }],
  });
  const hide = list.show();
  await settle();
  list.scrolled(70);
  list.showStarred();
  await settle();
  assert.deepEqual(shown(list), ['1 found 50', '2 found 40', '1 found 30']);
  list.pick(list.items[1]!.key);
  assert.deepEqual(
    [list.opened?.account, list.opened?.messageId],
    [two, `${two} 40`],
  );
  list.search('');
  assert.deepEqual([list.starred, list.scroll], [false, 70]);
  assert.deepEqual(shown(list), ['1 50', '2 40', '1 30']);

  // One account that is down does not take those of the others.
  down.add(one);
  list.showStarred();
  await settle();
  assert.deepEqual(shown(list), ['2 found 40']);
  assert.match(list.of(one)!.problem!, /não está conectada/);
  hide();
  assert.equal(list.starred, false);
});

test('the same chat opened by two lists is asked for twice', async () => {
  const { lists, list } = setup({
    [one]: [{ jid: vera, at: 50 }],
    [two]: [],
  });
  // The conversation goes to a message once for each turn.
  lists.of(one).openChat(vera);
  list.openChat(one, vera);
  assert.notEqual(list.opened?.turn, lists.of(one).opened?.turn);
});

test('the search window searches the same accounts, and leaves the list behind it alone', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { lists } = setup({
    [one]: [{ jid: vera, at: 50, name: 'Vera' }],
    [two]: [{ jid: vera, at: 40, name: 'Vera' }],
  });
  const list = lists.of(one);
  const finder = lists.finder([one]);
  assert.equal(lists.finder([one]), finder);
  const hides = [list.show(), finder.show()];
  await settle();
  finder.search('vera');
  t.mock.timers.tick(searchDelayMs);
  await settle();
  assert.deepEqual(shown(finder), [
    'Conversas',
    '1 50',
    'Mensagens',
    '1 found 50',
  ]);
  assert.deepEqual([list.query, list.opened], ['', null]);
  // What it finds opens in the list, at the message.
  list.openChat(vera, 'one', 'Vera');
  assert.deepEqual(
    [list.opened?.jid, list.opened?.messageId, list.opened?.title],
    [vera, 'one', 'Vera'],
  );
  for (const hide of hides) hide();
  assert.equal(finder.query, '');
});

test('the search window has none of the chats that are away among those of late, also when the list shows them', async () => {
  const { lists } = setup(
    { [one]: [{ jid: vera, at: 50 }] },
    {
      until: () => 5,
      back: () => null,
      open: () => {},
      oldest: () => 0,
      unfolded: () => true,
      subscribe: () => () => {},
    },
  );
  const [list, finder] = [lists.of(one), lists.finder([one])];
  list.show();
  finder.show();
  await settle();
  const chats = (items: readonly { type: string }[]) =>
    items.filter(({ type }) => type === 'chat').length;
  assert.deepEqual([chats(list.items), chats(finder.items)], [1, 0]);
});

test('the search window finds the open chat also when it is archived or old', async () => {
  const { lists, asked } = setup({
    [one]: [
      ...many(one, 150, 10_000),
      { jid: vera, at: 5000, name: 'Vera', archived: true },
    ],
  });
  const finder = lists.finder([one]);
  const own = finder.of(one)!;
  const hide = finder.show();
  await settle();
  const before = asked.length;
  own.seek(
    finder.items.flatMap((item) =>
      item.type === 'chat' ? [item.chat.jid] : [],
    )[0]!,
  );
  assert.equal(asked.length, before);
  own.seek(vera);
  assert.deepEqual([own.rowOf(vera), own.seeking], [undefined, true]);
  await settle();
  assert.deepEqual([own.rowOf(vera)?.archived, own.seeking], [true, false]);
  // It is not among the chats of late.
  assert.ok(
    !finder.items.some(
      (item) => item.type === 'chat' && item.chat.jid === vera,
    ),
  );
  hide();
  assert.equal(own.rowOf(vera), undefined);
});
