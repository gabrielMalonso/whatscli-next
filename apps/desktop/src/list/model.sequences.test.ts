import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import * as fc from 'fast-check';
import type { ReadCommand } from '../bridge.ts';
import { People } from '../conversation/people.ts';
import { EveryChat } from './every.ts';
import { ListModel, searchDelayMs, searchMinimum } from './model.ts';
import type { Filter } from './model.ts';
import { Pending } from './pending.ts';

/**
 * Random orders of chats that change, filters, searches, scrolling, leaving the screen and
 * slow or failed reads. The seed is fixed, so a run repeats; a failure prints the shortest
 * sequence that breaks a rule. Try others with
 *
 *   SEQUENCE_SEED=7 SEQUENCE_RUNS=5000 node --test src/list/model.sequences.test.ts
 */
const options = {
  seed: Number(process.env.SEQUENCE_SEED ?? 20261228),
  numRuns: Number(process.env.SEQUENCE_RUNS ?? 200),
};

const step = fc.oneof(
  // A message in a chat, which takes it to the top.
  {
    weight: 5,
    arbitrary: fc.record({ do: fc.constant('receive' as const), at: fc.nat() }),
  },
  // The owner or an agent writes there, which also takes it to the top.
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constant('write' as const),
      at: fc.nat(),
      by: fc.constantFrom('owner' as const, 'agent' as const),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant('archive' as const),
      at: fc.nat(),
      count: fc.constantFrom(1, 1, 60),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant('read' as const), at: fc.nat() }),
  },
  // The runtime learns that two chats are one person, or no longer.
  {
    weight: 1,
    arbitrary: fc.record({ do: fc.constant('join' as const), at: fc.nat() }),
  },
  { weight: 5, arbitrary: fc.record({ do: fc.constant('change' as const) }) },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant('filter' as const),
      filter: fc.constantFrom<Filter>('all', 'unread', 'agent', 'archived'),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant('search' as const),
      text: fc.constantFrom('', 'p', 'pessoa', 'pessoa 1', 'nada'),
    }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('starred' as const) }) },
  // The star of a message goes, or comes, and the account says so.
  {
    weight: 3,
    arbitrary: fc.record({ do: fc.constant('star' as const), at: fc.nat() }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('rest' as const) }) },
  {
    weight: 4,
    arbitrary: fc.record({ do: fc.constant('look' as const), at: fc.nat(320) }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('hide' as const) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('show' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('retry' as const) }) },
  // The runtime gives this many of the answers it owes, or refuses one.
  {
    weight: 8,
    arbitrary: fc.record({
      do: fc.constant('answer' as const),
      count: fc.integer({ min: 1, max: 8 }),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('fail' as const) }) },
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

/** An own message has an ID that no other chat has, because the journal goes by it. */
const idOf = ({ name, by }: Pick<Chat, 'name' | 'by'>, index: number) =>
  by[index] === 'person' ? `m${index}` : `${by[index]} ${name} ${index}`;

type Chat = {
  jids: string[];
  name: string;
  at: number;
  message: number;
  /** Who wrote each message, the first one first. */
  by: ('person' | 'owner' | 'agent')[];
  archived: boolean;
  unread: boolean;
};
const turn = async () => {
  for (let count = 0; count < 20; count++) await Promise.resolve();
};

async function play(
  t: TestContext,
  steps: readonly Step[],
  size: number,
  fails: boolean,
) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 1000;
  const address = (index: number) => `1202555${1000 + index}@s.whatsapp.net`;
  let chats: Chat[] = Array.from({ length: size }, (_, index) => ({
    jids: [address(index)],
    name: `Pessoa ${index}`,
    at: ++clock,
    message: 0,
    by: [index % 4 ? 'person' : 'agent'],
    archived: index % 5 === 0,
    unread: index % 3 === 0,
  }));
  /** What agents and the owner sent from here. */
  const journal = chats
    .filter(({ by }) => by[0] === 'agent')
    .map((chat) => ({
      jid: chat.jids[0]!,
      key: 'agente',
      messageId: idOf(chat, 0),
    }));
  /** Every message, newest first. A search reads these, and they stay. */
  let history = chats
    .map(({ jids, name, at }) => ({ jid: jids[0]!, id: 'm0', name, at }))
    .toReversed();
  let searched: string[] = [];
  /** Enough of the first messages for more than one page. */
  const stars = new Set(
    history.filter((_, index) => index % 5 < 3).map(({ jid }) => jid),
  );
  const starred = () =>
    history.filter(({ jid, id }) => id === 'm0' && stars.has(jid));
  const found = (query: string) =>
    history.filter(({ name }) => name.toLowerCase().includes(query));
  const listed = (filter: Filter | null) =>
    chats
      .filter(
        ({ archived, unread }) =>
          filter === null ||
          (archived === (filter === 'archived') &&
            (filter !== 'unread' || unread)),
      )
      .toSorted((a, b) => b.at - a.at);
  const waits = ({ by, unread }: Chat) => unread && by.at(-1) === 'person';
  /** What the list shows with a filter, in its order. */
  const expectedIn = (filter: Filter) => {
    const rows = listed(filter);
    if (filter === 'agent')
      return rows.filter(
        ({ by }) => by.findLast((who) => who !== 'person') === 'agent',
      );
    return filter === 'all'
      ? [...rows.filter(waits), ...rows.filter((chat) => !waits(chat))]
      : rows;
  };
  const matching = (query: string, rows: Chat[]) =>
    rows.filter(({ name }) => name.toLowerCase().includes(query));
  const textOf = ({ name, message }: Chat) => `${name} disse ${message}`;

  const answerTo = (command: ReadCommand): unknown => {
    // Without pins here: model.test.ts has them.
    if (command.command === 'chats' && command.pinned) return [];
    if (command.command === 'chats')
      return listed(
        command.archived === undefined
          ? null
          : command.archived === true
            ? 'archived'
            : command.unread === true
              ? 'unread'
              : 'all',
      )
        .slice(command.offset, command.offset + command.limit)
        .map(({ jids, name, at, message, by, archived, unread }) => ({
          jid: jids[0],
          name,
          ...(jids.length > 1 && { joined: { jid: jids[0], jids } }),
          contact: null,
          unread,
          archived,
          pending: {},
          activity: { timestamp: at },
          lastMessage: {
            id: idOf({ name, by }, message),
            fromMe: by.at(-1) !== 'person',
            contentType: 'conversation',
          },
        }));
    if (command.command === 'messages')
      return chats
        .filter(({ jids }) => jids.includes(command.jid))
        .flatMap((chat) =>
          chat.by.map((who, message) => ({
            jid: chat.jids[0],
            id: idOf(chat, message),
            fromMe: who !== 'person',
            participant: null,
            timestamp: chat.at,
            status: null,
            text: textOf({ ...chat, message }),
            contentType: 'conversation',
          })),
        )
        .toReversed()
        .slice(command.offset, command.offset + command.limit);
    if (command.command === 'search' || command.command === 'starred')
      return (command.command === 'search' ? found(command.query) : starred())
        .slice(command.offset, command.offset + command.limit)
        .map(({ jid, id, name, at }) => ({
          jid,
          id,
          fromMe: false,
          participant: null,
          timestamp: at,
          text: `${name} disse algo`,
          contentType: 'conversation',
        }));
    if (command.command === 'events')
      return journal
        .map((data, index) => ({ sequence: index + 1, data }))
        .filter(({ sequence }) => sequence > command.after)
        .slice(command.tail ? -command.tail : 0)
        .slice(0, 100);
    return null;
  };
  const owed: { reply: () => void; fail: () => void }[] = [];
  let shown = false;
  const call = (command: ReadCommand): Promise<unknown> => {
    // The answer is what the runtime had when it was asked.
    const answer = answerTo(command);
    return new Promise((reply, fail) =>
      owed.push({
        reply: () => reply(answer),
        fail: () => fail({ code: 'TIMEOUT', message: 'Demorou.' }),
      }),
    );
  };
  const people = new People((_account, command) => call(command), '1');
  const pending = new Pending();
  const every = new EveryChat(call, pending);
  const now = () => 5_000_000;
  const model = new ListModel(call, people, now, undefined, pending, every);
  const change = () => {
    people.change();
    every.touch();
    model.change();
  };
  const answer = async (count: number) => {
    for (let index = 0; index < count && owed.length; index++) {
      owed.shift()!.reply();
      await turn();
    }
  };

  const check = () => {
    const { items } = model;
    const keys = items.map(({ key }) => key);
    assert.equal(new Set(keys).size, keys.length, 'something shows twice');
    const people = items.flatMap((item) =>
      item.type === 'chat' ? item.chat.jids : [],
    );
    assert.equal(new Set(people).size, people.length, 'a person shows twice');
    const query = model.searchText;
    for (const item of items)
      if (item.type === 'found')
        assert.ok(
          model.starred
            ? item.found.query === ''
            : query && item.found.query === query,
          'a result of another search',
        );
      else if (item.type === 'chat' && model.starred)
        assert.fail('a chat among the starred messages');
      else if (item.type === 'chat' && query)
        assert.ok(item.chat.title.toLowerCase().includes(query));
  };

  let hide = model.show();
  shown = true;
  const show = () => {
    if (!shown) hide = model.show();
    shown = true;
  };
  for (const action of steps) {
    const at = 'at' in action ? action.at % Math.max(1, chats.length) : 0;
    const chat = chats[at];
    if (action.do === 'receive' || action.do === 'write') {
      if (chat) {
        const by = action.do === 'write' ? action.by : 'person';
        chats = chats.with(at, {
          ...chat,
          at: ++clock,
          message: chat.message + 1,
          by: [...chat.by, by],
          unread: true,
        });
        if (by === 'agent')
          journal.push({
            jid: chat.jids[0]!,
            key: 'agente',
            messageId: idOf(chats[at]!, chat.message + 1),
          });
        history = [
          {
            jid: chat.jids[0]!,
            id: idOf(chats[at]!, chat.message + 1),
            name: chat.name,
            at: clock,
          },
          ...history,
        ];
      }
    } else if (action.do === 'archive') {
      chats = chats.map((item, index) =>
        index >= at && index < at + action.count
          ? { ...item, archived: !item.archived }
          : item,
      );
    } else if (action.do === 'read') {
      if (chat) chats = chats.with(at, { ...chat, unread: !chat.unread });
    } else if (action.do === 'join') {
      const other = chats[at + 1];
      if (chat && chat.jids.length > 1)
        chats = [
          ...chats.with(at, { ...chat, jids: [chat.jids[0]!] }),
          {
            ...chat,
            jids: [chat.jids[1]!],
            at: ++clock,
            by: chat.by.map(() => 'person'),
          },
        ];
      else if (chat && other?.jids.length === 1)
        chats = chats
          .with(at, { ...chat, jids: [...chat.jids, ...other.jids] })
          .toSpliced(at + 1, 1);
    } else if (action.do === 'starred') {
      if (shown) model.showStarred();
    } else if (action.do === 'star') {
      const { jid } = history.at(-1 - (action.at % 200)) ?? {};
      if (jid && !stars.delete(jid)) stars.add(jid);
      change();
    } else if (action.do === 'change') change();
    else if (action.do === 'filter') model.choose(action.filter);
    else if (action.do === 'search') {
      if (action.text !== model.searchText)
        searched = found(action.text).map(({ jid, id }) => `${jid} ${id}`);
      model.search(action.text);
    } else if (action.do === 'rest') t.mock.timers.tick(searchDelayMs);
    else if (action.do === 'look') {
      if (shown) model.look(action.at, action.at + 15);
    } else if (action.do === 'hide') {
      if (shown) hide();
      shown = false;
    } else if (action.do === 'show') show();
    else if (action.do === 'retry') model.retry();
    else if (action.do === 'fail') owed.shift()?.fail();
    else await answer(action.count);
    await turn();
    check();
  }

  /** As on screen: what is there is looked at again when the rows change. */
  let place: [first: number, end: number] = [0, 0];
  let seen = model.items;
  const look = (...to: typeof place) => {
    place = to;
    seen = model.items;
    model.look(...to);
  };
  const quiet = async () => {
    await turn();
    for (let count = 0; owed.length || model.items !== seen; count++) {
      assert.ok(count < 4000, 'it never stops reading');
      if (model.items !== seen) look(...place);
      await answer(1);
    }
    check();
  };
  /** The list, and what a search found, are what the runtime has. */
  const compare = (when: string) => {
    assert.equal(model.problem, null);
    const query = model.searchText;
    if (model.starred) {
      assert.deepEqual(
        model.items.flatMap((item) =>
          item.type === 'found' ? [item.found.jid] : [],
        ),
        starred().map(({ jid }) => jid),
        when,
      );
      return;
    }
    const expected = query
      ? matching(query, listed(null))
      : expectedIn(model.filter);
    assert.deepEqual(
      model.items.flatMap((item) =>
        item.type === 'chat'
          ? [`${item.chat.jid} ${item.chat.archived} ${item.chat.last.id}`]
          : [],
      ),
      expected.map(
        (chat) =>
          `${chat.jids[0]} ${chat.archived} ${idOf(chat, chat.message)}`,
      ),
      when,
    );
    for (const { chat } of model.items
      .slice(0, screen)
      .flatMap((item) => (item.type === 'chat' ? [item] : [])))
      assert.ok(
        JSON.stringify(model.previewOf(chat)).includes(
          textOf(chats.find(({ jids }) => jids.includes(chat.jid))!),
        ),
        'an old preview',
      );
  };

  // The runtime answers everything, and the person scrolls from end to end. Twice, since
  // what is further down can still move while the list is read.
  const screen = 40;
  show();
  model.retry();
  change();
  t.mock.timers.tick(searchDelayMs);
  for (let pass = 0; pass < 2; pass++)
    for (let first = 0; first <= model.items.length; first += screen) {
      look(first, first + screen);
      await quiet();
    }
  look(0, screen);
  await quiet();
  compare('after reading everything');
  if (model.searchText.length >= searchMinimum) {
    const results = new Set(
      model.items.flatMap((item) =>
        item.type === 'found'
          ? [`${item.found.jid} ${item.found.brief.id}`]
          : [],
      ),
    );
    // One that came after the search began does not have to be there.
    assert.deepEqual(
      searched.filter((message) => !results.has(message)),
      [],
      'messages with the text that were not found',
    );
  }

  // The oldest chat comes to the top while the person is at the end of the list.
  const atEnd = async () => {
    look(Math.max(0, model.items.length - screen), model.items.length);
    await quiet();
  };
  await atEnd();
  const oldest = (
    model.searchText ? listed(null) : expectedIn(model.filter)
  ).at(-1);
  if (oldest) {
    chats = chats.with(chats.indexOf(oldest), {
      ...oldest,
      at: ++clock,
      message: oldest.message + 1,
      by: [...oldest.by, 'person'],
    });
    change();
    await turn();
    if (fails) {
      for (const item of owed.splice(0)) item.fail();
      await turn();
      model.retry();
    }
    await quiet();
    await atEnd();
    look(0, screen);
    await quiet();
    compare('after a chat came to the top');
    if (model.searchText) {
      model.search('');
      for (let first = 0; first <= model.items.length; first += screen) {
        look(first, first + screen);
        await quiet();
      }
      look(0, screen);
      await quiet();
      compare('after a search');
    }
  }
  // What changed since the last search is found without scrolling to it.
  model.search('pessoa');
  await quiet();
  model.search('');
  chats = chats
    .map((chat, index) =>
      index % 90 === 7 ? { ...chat, archived: !chat.archived } : chat,
    )
    .filter((_, index) => index % 110 !== 30);
  change();
  model.search('pessoa');
  t.mock.timers.tick(searchDelayMs);
  look(0, screen);
  await quiet();
  compare('after what changed between two searches');
  hide();
}

test('no order of events repeats, loses or leaves behind a chat of the list', async (t) => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(step, { maxLength: 30, size: 'max' }),
      // 125 and 251 leave exactly one and two pages in the main list.
      fc.constantFrom(0, 1, 40, 125, 126, 251, 260),
      fc.boolean(),
      (steps, size, fails) => play(t, steps, size, fails),
    ),
    options,
  );
});
