import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { AccountState, Call } from '../bridge.ts';
import { Everyone } from '../conversation/people.ts';
import type { AllChats } from './all.ts';
import { Lists } from './lists.ts';

const [one, two] = ['12025550100', '12025550150'];
type Chat = {
  jid: string;
  at: number;
  name: string;
  archived?: boolean;
  joined?: string[];
};

const many = (count: number, whose = 'Pessoa'): Chat[] =>
  Array.from({ length: count }, (_, index) => ({
    jid: `${index}@g.us`,
    at: 10_000 - index,
    name: `${whose} ${index}.`,
  }));

/** Runtimes with these chats. `asked` has every page of all the chats that was read. */
function setup(chats: Record<string, Chat[]>) {
  const asked: string[] = [];
  /** While it is not null, what is asked for waits there, and answers what was true by then. */
  const state = { held: null as (() => void)[] | null, down: false };
  const call: Call = async (account, command) => {
    if (command.command === 'starred')
      return [{ id: 's', jid: '250@g.us', timestamp: 1, text: 'Guardada' }];
    if (command.command !== 'chats') return [];
    const { unread, pinned, archived, offset, limit } = command;
    if (unread || pinned) return [];
    if (state.down)
      throw Object.assign(new Error('Esta conta não está conectada.'), {
        code: 'NOT_CONNECTED',
      });
    const answer = chats[account]!.toSorted((a, b) => b.at - a.at)
      .slice(offset, offset + limit)
      .map(({ jid, at, name, archived = false, joined }) => ({
        jid,
        name,
        archived,
        ...(joined && { joined: { jid, jids: joined } }),
        contact: null,
        unread: false,
        pending: {},
        activity: { timestamp: at },
        lastMessage: { id: 'last', fromMe: false, contentType: 'x' },
      }));
    // The list behind asks for those that are not archived.
    if (archived !== undefined) return answer;
    asked.push(`${account === one ? 1 : 2} ${offset}`);
    const { held } = state;
    if (held) await new Promise<void>((go) => held.push(go));
    return answer;
  };
  const lists = new Lists(call, new Everyone(call));
  const change = (account = one) => lists.receive({ type: 'changed', account });
  const turn = (account: string, status: AccountState['status']) =>
    lists.receive({ type: 'state', account, status } as Parameters<
      Lists['receive']
    >[0]);
  /** Answers what waits, one page after another, or only the next ones. */
  const answer = async (pages = Infinity) => {
    for (; pages > 0 && state.held?.length; pages--) {
      state.held.shift()!();
      await rest();
    }
  };
  return {
    lists,
    chats,
    state,
    change,
    turn,
    answer,
    take: () => asked.splice(0),
  };
}
const rest = async () => {
  for (let turn = 0; turn < 60; turn++) await settle();
};

/** A search in the window of Ctrl+K, as it is opened and typed in. Returns what closes it. */
function search(finder: AllChats, text: string): () => void {
  const hide = finder.show();
  finder.search(text);
  return hide;
}
const titles = (finder: AllChats) =>
  finder.items.flatMap((item) =>
    item.type === 'chat' ? [item.chat.title] : [],
  );
/** The word about the chats, when none was found. */
const note = (finder: AllChats) =>
  finder.items.flatMap((item) =>
    item.key === 'note:chats' && 'text' in item ? [item.text] : [],
  )[0];
const none = 'Nenhuma conversa com esse nome ou número.';
const looking = 'Procurando…';

/** No test here waits for the search in the messages. */
const still = (t: TestContext) =>
  t.mock.timers.enable({ apis: ['setTimeout'] });

test('a second search shows the chats at once, and reads only the first page when nothing changed', async (t) => {
  still(t);
  const { lists, take } = setup({ [one]: many(350) });
  const finder = lists.finder([one]);
  const close = search(finder, 'pessoa 320.');
  assert.deepEqual([titles(finder), note(finder)], [[], looking]);
  await rest();
  assert.deepEqual(titles(finder), ['Pessoa 320.']);
  // The one after the last was asked for before the last one said that it is.
  assert.deepEqual(take(), ['1 0', '1 100', '1 200', '1 300', '1 400']);
  close();
  await rest();
  assert.deepEqual(take(), []);

  search(finder, 'pessoa 320.');
  assert.deepEqual(titles(finder), ['Pessoa 320.']);
  finder.search('nada assim');
  assert.equal(note(finder), none);
  await rest();
  assert.deepEqual(take(), ['1 0']);
});

test('after a change, every page is read once more behind what already shows', async (t) => {
  still(t);
  const { lists, take, change } = setup({ [one]: many(350) });
  const finder = lists.finder([one]);
  const close = search(finder, 'pessoa 320.');
  await rest();
  close();
  take();
  for (let count = 0; count < 5; count++) change();
  await rest();
  // Closed, it only remembers that.
  assert.deepEqual(take(), []);
  search(finder, 'pessoa 320.');
  assert.deepEqual(titles(finder), ['Pessoa 320.']);
  await rest();
  assert.deepEqual(take(), ['1 0', '1 100', '1 200', '1 300']);
  // A change while it is open reads what it did before.
  change();
  await rest();
  assert.deepEqual(take(), ['1 0']);
});

test('what changed since the last search is right as soon as it is read, and no chat is said not to exist before', async (t) => {
  still(t);
  const { lists, chats, change, state, answer } = setup({ [one]: many(350) });
  const finder = lists.finder([one]);
  const close = search(finder, 'pessoa');
  await rest();
  close();
  const old = chats[one]!;
  old[320]!.name = 'Capitão Farol';
  old[321]!.archived = true;
  // Two chats of one person are one now, and another is gone.
  old[322]!.joined = ['322@g.us', '323@g.us'];
  chats[one] = [
    ...old.filter(({ jid }) => jid !== '323@g.us' && jid !== '324@g.us'),
    { jid: 'new@g.us', at: 20_000, name: 'Farol novo' },
  ];
  change();
  state.held = [];
  search(finder, 'capitao');
  assert.deepEqual([titles(finder), note(finder)], [[], looking]);
  finder.search('farol');
  await answer(1);
  assert.deepEqual(titles(finder), ['Farol novo']);
  await answer();
  assert.deepEqual(titles(finder), ['Farol novo', 'Capitão Farol']);
  finder.search('pessoa 320.');
  assert.deepEqual([titles(finder), note(finder)], [[], none]);
  finder.search('pessoa 32');
  const rows = finder.items.flatMap((item) =>
    item.type === 'chat' ? [item.chat] : [],
  );
  assert.deepEqual(
    rows.map(({ jid, archived }) => [jid, archived]),
    [
      ['32@g.us', false],
      ['321@g.us', true],
      ['322@g.us', false],
      ['325@g.us', false],
      ['326@g.us', false],
      ['327@g.us', false],
      ['328@g.us', false],
      ['329@g.us', false],
    ],
  );
  assert.deepEqual(rows[2]!.jids, ['322@g.us', '323@g.us']);
});

test('a page asked for before a change is read again by the search after it', async (t) => {
  still(t);
  const { lists, chats, change, state, answer } = setup({ [one]: many(350) });
  const finder = lists.finder([one]);
  state.held = [];
  // Once as it is read for the first time, and once as it is read again.
  for (const name of ['Capitão Farol', 'Dona Marmota']) {
    const close = search(finder, 'pessoa');
    await answer(3);
    close();
    chats[one]![320]!.name = name;
    change();
    const closeAgain = search(finder, name);
    await answer();
    assert.deepEqual([titles(finder), note(finder)], [[name], undefined]);
    closeAgain();
    change();
  }
});

test('no chat is lost or shown twice when the order changes between two reads or two searches', async (t) => {
  still(t);
  const { lists, chats, change, state, answer } = setup({ [one]: many(350) });
  const finder = lists.finder([one]);
  let close = search(finder, 'pessoa');
  await rest();
  close();
  const right = (when: string) =>
    assert.deepEqual(
      titles(finder),
      chats[one]!.toSorted((a, b) => b.at - a.at).map(({ name }) => name),
      when,
    );
  // From one page to another, up and down, and out of the first one.
  const go = (index: number, at: number) => {
    chats[one]!.find(({ jid }) => jid === `${index}@g.us`)!.at = at;
    change();
  };
  go(250, 20_000);
  go(10, 9_800.5);
  chats[one] = chats[one]!.filter(({ jid }) => jid !== '20@g.us');
  change();
  close = search(finder, 'pessoa');
  await rest();
  right('changed while it was closed');

  // Closed with two pages read again, and opened after another change.
  close();
  change();
  state.held = [];
  close = search(finder, 'pessoa');
  await answer(2);
  close();
  go(340, 20_001);
  chats[one] = chats[one]!.filter(({ jid }) => jid !== '30@g.us');
  change();
  close = search(finder, 'pessoa');
  await answer();
  right('changed with a page on its way');

  // One gone from a page that was just read again takes one of the next page away with it. The
  // next search has it, as when each one read everything.
  close();
  change();
  close = search(finder, 'pessoa');
  await answer(2);
  chats[one] = chats[one]!.filter(({ jid }) => jid !== '40@g.us');
  change();
  await answer();
  assert.equal(new Set(titles(finder)).size, titles(finder).length);
  close();
  search(finder, 'pessoa');
  await answer();
  right('gone in the middle of the search before');
});

test('a chat from before opens by its address, in its own account', async (t) => {
  still(t);
  const { lists, chats, change, state } = setup({
    [one]: many(150, 'Farol'),
    [two]: many(150, 'Balcão'),
  });
  const finder = lists.finder([one, two]);
  const close = search(finder, '120.');
  await rest();
  close();
  // Another person has the name now, and the place in the list.
  chats[two]![120]!.name = 'Outro 1.';
  chats[two]![121]!.name = 'Balcão 120.';
  change(two);
  state.held = [];
  search(finder, 'balcao 120.');
  const [chat] = finder.items.filter(({ type }) => type === 'chat');
  finder.pick(chat!.key);
  assert.deepEqual(
    [finder.opened?.account, finder.opened?.jid],
    [two, '120@g.us'],
  );
  assert.equal(finder.of(one)!.opened, null);
});

test('nothing is done to a chat by what its row said before', async (t) => {
  still(t);
  const { lists, chats, change, state, answer } = setup({ [one]: many(150) });
  const finder = lists.finder([one]);
  const own = finder.of(one)!;
  const close = search(finder, 'pessoa');
  await rest();
  assert.equal(own.rowOf('120@g.us')?.archived, false);
  close();
  chats[one]![120]!.archived = true;
  change();
  state.held = [];
  search(finder, 'pessoa');
  assert.equal(titles(finder).length, 150);
  assert.deepEqual([own.rowOf('120@g.us'), own.seeking], [undefined, true]);
  await answer();
  assert.deepEqual(
    [own.rowOf('120@g.us')?.archived, own.seeking],
    [true, false],
  );
});

test('the lists of an account share its chats, and never those of another', async (t) => {
  still(t);
  const { lists, take, change } = setup({
    [one]: many(150, 'Farol'),
    [two]: many(150, 'Balcão'),
  });
  let close = search(lists.finder([one]), '120.');
  await rest();
  assert.deepEqual(titles(lists.finder([one])), ['Farol 120.']);
  close();
  take();

  // The other list of the same account has them already.
  const both = lists.finder([one, two]);
  close = search(both, '120.');
  assert.deepEqual(titles(both), ['Farol 120.']);
  await rest();
  assert.deepEqual(titles(both).toSorted(), ['Balcão 120.', 'Farol 120.']);
  assert.deepEqual(take().toSorted(), ['1 0', '2 0', '2 100', '2 200']);
  close();

  // A change of one account reads nothing more of the other.
  change(two);
  close = search(both, '120.');
  await rest();
  assert.deepEqual(take().toSorted(), ['1 0', '2 0', '2 100']);
  close();

  // The window can be open over the starred messages, and closing it leaves them their names.
  const list = lists.of(one);
  list.show();
  list.showStarred();
  close = search(lists.finder([one]), '120.');
  await rest();
  close();
  take();
  change();
  await rest();
  assert.deepEqual(take(), ['1 0']);
  list.search('');
  change();
  await rest();
  assert.deepEqual(take(), []);
});

test('a page on its way stays in its account when the person goes on to another one', async (t) => {
  still(t);
  const { lists, state, change, take, answer } = setup({
    [one]: many(250, 'Farol'),
    [two]: many(250, 'Balcão'),
  });
  const [first, second] = [lists.finder([one]), lists.finder([two])];
  for (const finder of [first, second]) {
    const close = search(finder, '120.');
    await rest();
    close();
    change(finder === first ? one : two);
  }
  take();
  state.held = [];
  let close = search(first, '120.');
  close();
  close = search(second, '120.');
  await answer();
  assert.deepEqual(titles(second), ['Balcão 120.']);
  // Of the one that was left, only the page that was asked for already.
  assert.deepEqual(take(), ['1 0', '2 0', '2 100', '2 200']);
  close();
  search(first, '120.');
  assert.deepEqual(titles(first), ['Farol 120.']);
  await answer();
  assert.deepEqual(titles(first), ['Farol 120.']);
  // That one is read again, being the first, and the others for the first time since the change.
  assert.deepEqual(take(), ['1 0', '1 100', '1 200']);
});

test('an account that is turned off leaves nothing for the next search, also with a page on its way', async (t) => {
  still(t);
  const { lists, chats, state, change, turn, take, answer } = setup({
    [one]: many(150, 'Farol'),
    [two]: many(150, 'Balcão'),
  });
  const finder = lists.finder([one, two]);
  let close = search(finder, '120.');
  await rest();
  close();
  take();
  change(one);
  state.held = [];
  close = search(finder, '120.');
  // It is removed the same way: turned off, and then gone.
  turn(one, 'inactive');
  await answer();
  // The window is still open. The page that was asked for is not kept, and no other one is read.
  assert.deepEqual(take().toSorted(), ['1 0', '2 0']);
  close();
  chats[one] = many(150, 'Outra');
  turn(one, 'connected');
  search(finder, '120.');
  assert.deepEqual(titles(finder), ['Balcão 120.']);
  await answer();
  assert.deepEqual(titles(finder).toSorted(), ['Balcão 120.', 'Outra 120.']);
});

test('without its connection, an account shows the chats from before, and says why they can be old', async (t) => {
  still(t);
  const { lists, state, turn } = setup({ [one]: many(150) });
  const finder = lists.finder([one]);
  let close = search(finder, '120.');
  await rest();
  close();
  state.down = true;
  turn(one, 'offline');
  close = search(finder, '120.');
  await rest();
  assert.deepEqual(titles(finder), ['Pessoa 120.']);
  assert.match(finder.of(one)!.problem!, /não está conectada/);
  close();
  state.down = false;
  // What changed meanwhile was not heard.
  turn(one, 'connected');
  search(finder, 'nada assim');
  assert.equal(note(finder), looking);
  await rest();
  assert.deepEqual([note(finder), finder.of(one)!.problem], [none, null]);
});
