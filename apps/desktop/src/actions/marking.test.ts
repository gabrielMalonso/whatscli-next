import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as fc from 'fast-check';
import { Accounts } from '../accounts.ts';
import type { Act, ActionCommand, Call } from '../bridge.ts';
import { Everyone } from '../conversation/people.ts';
import { Lists } from '../list/lists.ts';
import type { Item, ListModel } from '../list/model.ts';
import { Pendings } from '../list/pending.ts';
import type { ChatRow } from '../list/rows.ts';
import { Doings } from './doing.ts';
import { Markings } from './marking.ts';
import { problemsOf, undoOf, wordOf } from '../toasts/heard.ts';

const account = '12025550100';
type Kind = 'archive' | 'mark-read' | 'pin';
type Command = Extract<ActionCommand, { command: Kind }>;
type Chat = {
  jid: string;
  jids?: string[];
  at: number;
  archived: boolean;
  unread: boolean;
  pinnedAt: number | null;
  incoming: string;
};
type Queue = { status: string; reason?: string; supersededBy?: string };
type Saved = { command: Command; queue: Queue | null };

const jidOf = (index: number) => `1202555010${index}@s.whatsapp.net`;
const chatOf = (index: number, change: Partial<Chat> = {}): Chat => ({
  jid: jidOf(index),
  at: 1000 - index,
  archived: false,
  unread: false,
  pinnedAt: null,
  incoming: `m${index}`,
  ...change,
});

/**
 * The app over a runtime with these chats and its queue. `hold` keeps the answers of the actions
 * and `holdReads` those of the lists; `confirm` and `stop` end the first change that waits.
 */
function setup(chats: Chat[], { older = false } = {}) {
  const saved = new Map<string, Saved>();
  const asked: Command[] = [];
  const held: (() => void)[] = [];
  const reads: (() => void)[] = [];
  const state = {
    hold: false,
    holdReads: false,
    fails: null as object | null,
    /** What the next look at a request waits for, and then it has no answer. */
    breaks: null as Promise<void> | null,
    looks: 0,
    clock: 0,
  };
  const of = (jid: string) =>
    chats.find((chat) => chat.jid === jid || chat.jids?.includes(jid))!;
  const waits = (chat: Chat, kind: Kind) =>
    [...saved.values()].findLast(
      ({ command, queue }) =>
        queue?.status === 'queued' &&
        command.command === kind &&
        of(command.jid) === chat,
    )?.command.value;
  const apply = ({ jid, command, value }: Command) => {
    const chat = of(jid);
    if (command === 'mark-read') chat.unread = !value;
    else if (command === 'pin') chat.pinnedAt = value ? ++state.clock : null;
    else {
      chat.archived = value;
      if (value) chat.pinnedAt = null;
    }
  };
  const act: Act = async (_account, action) => {
    const command = action as Command;
    asked.push(command);
    const { fails } = state;
    if (state.hold) await new Promise<void>((done) => held.push(done));
    if (fails) throw fails;
    const same = [...saved.values()].find(
      (one) =>
        one.queue?.status === 'queued' &&
        one.command.command === command.command &&
        of(one.command.jid) === of(command.jid),
    );
    if (same) same.queue = { status: 'superseded', supersededBy: command.key };
    saved.set(command.key, {
      command,
      queue: older ? null : { status: 'queued' },
    });
    if (older) apply(command);
    const request = recordOf(command.key);
    return command.command === 'pin' ? request : { request, feedback: {} };
  };
  const recordOf = (key: string) => {
    const one = saved.get(key);
    if (!one) return null;
    return one.queue
      ? { key, attempt: 'uncertain', queue: { attempts: 0, ...one.queue } }
      : { key, appStateResponse: { status: 'version-matched' } };
  };
  const call: Call = async (_account, command) => {
    if (command.command === 'request') {
      state.looks++;
      const { breaks } = state;
      state.breaks = null;
      if (!breaks) return recordOf(command.key);
      await breaks;
      throw { code: 'LOCAL_STATE', message: 'x' };
    }
    if (command.command !== 'chats') return [];
    const rows = chats
      .map((chat) => {
        const [archived, read] = [
          waits(chat, 'archive'),
          waits(chat, 'mark-read'),
        ];
        return { chat, archived, unread: read === undefined ? read : !read };
      })
      .filter(
        ({ chat, archived = chat.archived, unread = chat.unread }) =>
          (command.archived === undefined ||
            archived === (command.archived === true)) &&
          (command.unread !== true || unread) &&
          (!command.pinned || chat.pinnedAt !== null),
      )
      .toSorted(({ chat: one }, { chat: other }) =>
        command.pinned ? other.pinnedAt! - one.pinnedAt! : other.at - one.at,
      )
      .slice(command.offset, command.offset + command.limit)
      .map(({ chat, archived, unread }) => ({
        jid: chat.jid,
        ...(chat.jids && { joined: { jid: chat.jid, jids: chat.jids } }),
        name: `Pessoa ${chat.jid.slice(-16, -15)}`,
        archived: archived === undefined ? chat.archived : null,
        unread: unread === undefined ? chat.unread : null,
        pending: {
          ...(archived !== undefined && { archived: { value: archived } }),
          ...(unread !== undefined && { unread: { value: unread } }),
        },
        ...(chat.pinnedAt && { pinnedAt: chat.pinnedAt }),
        latestIncoming: { id: chat.incoming },
        activity: { timestamp: chat.at },
        lastMessage: { id: chat.incoming, fromMe: true, contentType: 'x' },
      }));
    if (state.holdReads) await new Promise<void>((done) => reads.push(done));
    return rows;
  };
  const pendings = new Pendings();
  const accounts = new Accounts(call, undefined, pendings);
  const lists = new Lists(call, new Everyone(call), undefined, pendings);
  const doings = new Doings(act);
  const doing = doings.of(account);
  const changed = () => {
    const event = { type: 'changed', account } as const;
    accounts.receive(event);
    lists.receive(event);
  };
  const waiting: boolean[] = [];
  const markings = new Markings(
    { act, call, doings, pendings, reread: changed },
    (value) => waiting.push(value),
  );
  accounts.receive({
    type: 'accounts',
    muted: [],
    snoozed: [],
    accounts: [
      {
        account,
        name: 'Livraria',
        host: null,
        status: 'connected',
        online: true,
        reason: null,
        command: null,
        next: null,
        keepRunning: false,
        outside: false,
        addedHere: false,
      },
    ],
  });
  const main = lists.of(account);
  const all = lists.all([account]);
  main.show();
  all.show();
  const look = () => {
    for (const list of [main, all]) list.look(0, list.items.length);
  };
  const event = async () => {
    changed();
    markings.receive({ type: 'changed', account });
    await settle();
  };
  const next = () =>
    [...saved.values()].find(({ queue }) => queue?.status === 'queued');
  return {
    marking: markings.of(account),
    main,
    all,
    doing,
    asked,
    state,
    chats,
    waiting,
    next,
    event,
    changed,
    markings,
    pendings,
    accounts,
    apply,
    ready: async () => {
      await settle();
      look();
      await settle();
    },
    count: () => accounts.snapshot()[0]!.unread?.count,
    release: async (which: 'acts' | 'reads') => {
      for (const done of (which === 'acts' ? held : reads).splice(0)) done();
      await settle();
    },
    confirm: () => {
      const one = next()!;
      one.queue = null;
      apply(one.command);
    },
    stop: (reason: string, status = 'stopped') => {
      next()!.queue = { status, reason };
    },
  };
}
type World = ReturnType<typeof setup>;
const same = () => undefined;

const show = (items: readonly Item[]) =>
  items.flatMap((item) =>
    item.type === 'chat'
      ? [
          `${item.chat.jid.slice(-16, -15)}${item.pinned ? '*' : ''}${item.chat.unread ? '!' : ''}`,
        ]
      : [],
  );
/** The rows of the list of the account, and the same of the list of all. */
function rows({ main, all }: World): string {
  const own = show(main.items).join(' ');
  assert.equal(show(all.items).join(' '), own);
  return own;
}
const rowOf = (list: ListModel, index: number): ChatRow =>
  list.rowOf(jidOf(index))!;

for (const older of [false, true])
  test(`a change is on screen at once, and stays over an answer and a list from before it (${older ? 'older' : 'queue'})`, async () => {
    const world = setup(
      [chatOf(0), chatOf(1, { unread: true }), chatOf(2), chatOf(3)],
      { older },
    );
    const { marking, main, state } = world;
    await world.ready();
    assert.equal(rows(world), '0 1! 2 3');
    assert.equal(world.count(), 1);
    state.hold = state.holdReads = true;
    // A reading that does not know the change is on its way already.
    await world.event();
    marking.mark(rowOf(main, 1), 'archive', true, true, same);
    assert.equal(rows(world), '0 2 3');
    assert.equal(world.count(), 0);
    assert.equal(wordOf(world.doing), 'Conversa arquivada');
    marking.pin(rowOf(main, 3), true, true);
    marking.mark(rowOf(main, 2), 'mark-read', false, true, same);
    assert.equal(rows(world), '3* 0 2!');
    assert.equal(world.count(), 1);
    const seen = new Set<string>();
    main.subscribe(() => seen.add(rows(world)));
    state.hold = false;
    await world.release('acts');
    await world.release('reads');
    state.holdReads = false;
    while (world.next()) {
      world.confirm();
      await world.event();
    }
    await world.release('reads');
    await world.event();
    assert.deepEqual([...seen], ['3* 0 2!']);
    assert.equal(world.count(), 1);
    assert.deepEqual(problemsOf(world.doing), []);
    assert.deepEqual(
      world.chats.map(({ archived }) => archived),
      [false, true, false, false],
    );
    assert.ok(world.asked.every(({ queued }) => queued));
  });

test('the other lists and the search have it at once too', async () => {
  const world = setup([chatOf(0), chatOf(1), chatOf(2, { archived: true })]);
  const { main, marking } = world;
  await world.ready();
  main.choose('archived');
  await world.ready();
  assert.deepEqual(show(main.items), ['2']);
  // Asked for from another list of the account, where the chat is.
  world.state.hold = true;
  marking.mark(
    world.all.of(account)!.rowOf(jidOf(1))!,
    'archive',
    true,
    true,
    same,
  );
  assert.deepEqual(show(main.items), ['1', '2']);
  main.choose('unread');
  await world.ready();
  marking.mark(
    world.all.of(account)!.rowOf(jidOf(0))!,
    'mark-read',
    false,
    true,
    same,
  );
  assert.deepEqual(show(main.items), ['0!']);
  main.search('pessoa');
  await world.ready();
  assert.equal(rowOf(main, 1).archived, true);
  assert.equal(rowOf(main, 0).unread, true);
});

test('what did not happen goes back, and why is said once', async () => {
  const cases: [(world: World) => void, RegExp][] = [
    [({ stop }) => stop('refused'), /^Não deu para arquivar “.+”: o WhatsApp/],
    [({ stop }) => stop('state-changed'), /outro aparelho/],
    [({ stop }) => stop('expired'), /não confirmou em 24 horas/],
    [({ stop }) => stop('', 'superseded'), /outra mudança veio depois/],
    [
      // The queue is gone, and nothing proves that WhatsApp has it.
      ({ next }) => (next()!.queue = { status: '' }),
      /^Não deu para arquivar/,
    ],
  ];
  for (const [end, why] of cases) {
    const world = setup([chatOf(0), chatOf(1)]);
    await world.ready();
    world.marking.mark(rowOf(world.main, 0), 'archive', true, true, same);
    await world.event();
    assert.equal(rows(world), '1');
    end(world);
    await world.event();
    await world.event();
    assert.equal(rows(world), '0 1');
    assert.equal(wordOf(world.doing), null);
    assert.equal(problemsOf(world.doing).length, 1);
    assert.match(problemsOf(world.doing)[0]!, why);
  }
});

test('one that was refused at once, or has no known end, is no success', async () => {
  const cases = [
    [
      { sent: 'no', code: 'PRECONDITION_FAILED', reason: 'newer-incoming' },
      /^Não deu para arquivar “.+”: chegou mensagem nova/,
    ],
    [{ sent: 'unknown' }, /^Sem confirmação ao arquivar “.+”/],
  ] as const;
  for (const [fails, why] of cases) {
    const world = setup([chatOf(0), chatOf(1)]);
    await world.ready();
    world.state.fails = fails;
    world.marking.mark(rowOf(world.main, 0), 'archive', true, true, same);
    assert.equal(rows(world), '1');
    await settle();
    assert.equal(rows(world), '0 1');
    assert.equal(world.asked.length, 1);
    assert.match(problemsOf(world.doing)[0]!, why);
  }
  const world = setup([chatOf(0)]);
  await world.ready();
  world.marking.mark(rowOf(world.main, 0), 'archive', true, false, same);
  assert.equal(rows(world), '0');
  assert.deepEqual(world.asked, []);
  assert.match(problemsOf(world.doing)[0]!, /sem conexão/);
});

test('a chat with a new message comes back while its change still waits, and it is said once', async () => {
  for (const [command, before, after] of [
    ['archive', '1', '0! 1'],
    ['mark-read', '0 1', '0! 1'],
  ] as const) {
    const world = setup([chatOf(0, { unread: true }), chatOf(1)]);
    await world.ready();
    world.marking.mark(rowOf(world.main, 0), command, true, true, same);
    await world.event();
    assert.equal(rows(world), before);
    // The runtime may try again only much later, and until then lists what was asked for.
    Object.assign(world.chats[0]!, { incoming: 'new', unread: true, at: 2000 });
    await world.event();
    assert.equal(rows(world), after);
    assert.equal(undoOf(world.doing), null);
    const seen = new Set<string>();
    world.main.subscribe(() => seen.add(rows(world)));
    world.stop('newer-incoming');
    await world.event();
    await world.event();
    assert.deepEqual([...seen], [after]);
    assert.equal(problemsOf(world.doing).length, 1);
    assert.match(problemsOf(world.doing)[0]!, /: chegou mensagem nova\.$/);
  }
});

test('a message that comes with the confirmation is in the lists, whichever is read first', async () => {
  for (const command of ['archive', 'mark-read'] as const) {
    const world = setup([chatOf(0), chatOf(1)]);
    await world.ready();
    world.marking.mark(rowOf(world.main, 0), command, true, true, same);
    await settle();
    world.confirm();
    Object.assign(world.chats[0]!, {
      incoming: 'new',
      archived: false,
      unread: true,
      at: 2000,
    });
    // One event for both, and the end of the change is known before the lists are.
    world.state.holdReads = true;
    world.changed();
    world.markings.receive({ type: 'changed', account });
    await settle();
    world.state.holdReads = false;
    await world.release('reads');
    await settle();
    assert.equal(rows(world), '0! 1');
    assert.equal(world.count(), 1);
  }
});

test('a chat that was seen is read at once and once, and nothing is ever said of it', async () => {
  const said = ({ doing, marking }: World) => [
    wordOf(doing),
    undoOf(doing),
    problemsOf(doing),
    marking.waiting,
  ];
  const nothing = [null, null, [], false];
  const world = setup([chatOf(0, { unread: true }), chatOf(1)]);
  const { main, marking, state } = world;
  await world.ready();
  marking.saw(rowOf(main, 0));
  assert.equal(rows(world), '0 1');
  assert.equal(world.count(), 0);
  await settle();
  assert.deepEqual(
    world.asked.map(({ key: _, ...command }) => command),
    [
      {
        command: 'mark-read',
        jid: jidOf(0),
        value: true,
        ifLatestIncoming: 'm0',
        allowUnavailable: true,
        queued: true,
      },
    ],
  );
  assert.deepEqual(said(world), nothing);
  // A message meanwhile, and then the runtime gives up.
  Object.assign(world.chats[0]!, { incoming: 'new', unread: true });
  await world.event();
  assert.equal(rows(world), '0! 1');
  world.stop('newer-incoming');
  await world.event();
  assert.deepEqual(said(world), nothing);

  for (const fails of [
    { sent: 'no', code: 'PRECONDITION_FAILED', reason: 'newer-incoming' },
    { code: 'TIMEOUT' },
  ]) {
    state.fails = fails;
    marking.saw(rowOf(main, 0));
    assert.equal(rows(world), '0 1');
    await settle();
    assert.equal(rows(world), '0! 1');
    assert.deepEqual(said(world), nothing);
  }
  assert.equal(world.asked.length, 3);
});

test('the word of another chat stays, with its undo, when one is seen', async () => {
  const world = setup([chatOf(0, { unread: true }), chatOf(1)]);
  const { main, marking, doing } = world;
  await world.ready();
  marking.mark(rowOf(main, 1), 'archive', true, true, same);
  marking.saw(rowOf(main, 0));
  assert.equal(wordOf(doing), 'Conversa arquivada');
  undoOf(doing)!();
  assert.equal(rows(world), '0 1');
});

test('"Desfazer" goes when it is no longer worth anything, and that of another chat stays', async () => {
  const world = setup([
    chatOf(0),
    chatOf(1, { pinnedAt: 5 }),
    chatOf(2),
    chatOf(3),
  ]);
  const { main, marking, doing, chats } = world;
  await world.ready();
  const offered = () =>
    doing.toasts
      .snapshot()
      .filter(({ undo }) => undo)
      .map(({ text, name }) => `${name}: ${text}`);
  const unread = 'Pessoa 0: Marcada como não lida';
  const unpinned = 'Pessoa 1: Conversa desafixada';
  const other = 'Pessoa 3: Marcada como não lida';
  const confirm = async () => {
    while (world.next()) {
      world.confirm();
      await world.event();
    }
  };
  marking.mark(rowOf(main, 3), 'mark-read', false, true, same);
  marking.mark(rowOf(main, 0), 'mark-read', false, true, same);
  marking.pin(rowOf(main, 1), false, true);
  await settle();
  await confirm();
  assert.deepEqual(offered(), [other, unread, unpinned]);
  // Opening the chat read it.
  marking.saw(rowOf(main, 0));
  assert.deepEqual(offered(), [other, unpinned]);
  // Archived, it takes no pin.
  marking.mark(rowOf(main, 1), 'archive', true, true, same);
  assert.deepEqual(offered(), [other, 'Pessoa 1: Conversa arquivada']);
  marking.mark(rowOf(main, 2), 'mark-read', false, true, same);
  await settle();
  await confirm();
  assert.equal(offered().length, 3);
  // The runtime would refuse it now.
  chats[2]!.incoming = 'new';
  await world.event();
  assert.deepEqual(offered(), [other, 'Pessoa 1: Conversa arquivada']);
  // The account was turned off.
  marking.forget();
  assert.deepEqual(offered(), []);
  assert.deepEqual(problemsOf(doing), []);
});

test('the open chat stays among the unread ones until another is opened', async () => {
  const world = setup([
    chatOf(0, { unread: true }),
    chatOf(1, { unread: true }),
    chatOf(2, { unread: true, pinnedAt: 5 }),
    chatOf(3),
  ]);
  const { main, all, marking } = world;
  const open = (index: number) => {
    main.openChat(jidOf(index));
    all.openChat(account, jidOf(index));
    // Drawn, as on the screen.
    return rows(world);
  };
  const read = async () => {
    marking.saw(main.rowOf(main.opened!.jid)!);
    while (world.next()) {
      world.confirm();
      await world.event();
    }
    await world.ready();
  };
  const settled = async () => {
    await world.event();
    await world.ready();
  };
  main.choose('unread');
  all.choose('unread');
  await world.ready();
  assert.equal(rows(world), '2*! 0! 1!');
  assert.equal(open(1), '2*! 0! 1!');
  marking.saw(rowOf(main, 1));
  assert.equal(rows(world), '2*! 0! 1');
  await settle();
  world.confirm();
  await settled();
  assert.equal(rows(world), '2*! 0! 1');
  // What is said there now takes it up, as everywhere.
  Object.assign(world.chats[1]!, { at: 2000 });
  await settled();
  assert.equal(rows(world), '2*! 1 0!');
  assert.equal(open(2), '2*! 0!');
  await read();
  assert.equal(rows(world), '2* 0!');
  // Read on the phone.
  open(0);
  world.chats[0]!.unread = false;
  await settled();
  assert.equal(rows(world), '0');
  // Archived, it is not there any more.
  marking.mark(rowOf(main, 0), 'archive', true, true, same);
  assert.equal(rows(world), '');
  // One that was read already as it was opened does not come.
  open(3);
  await settled();
  assert.equal(rows(world), '');
  for (const list of [main, all]) list.choose('all');
  await world.ready();
  for (const list of [main, all]) list.choose('unread');
  await world.ready();
  assert.equal(rows(world), '');
});

test('nothing waits of an account that was turned off or taken out', async () => {
  for (const off of [true, false]) {
    const world = setup([chatOf(0), chatOf(1)]);
    const { main, marking, state } = world;
    await world.ready();
    state.hold = true;
    marking.mark(rowOf(main, 0), 'archive', true, true, same);
    marking.mark(rowOf(main, 1), 'archive', true, true, same);
    assert.equal(rows(world), '');
    if (off) {
      const {
        unread: _,
        readReceipts: __,
        ...view
      } = world.accounts.snapshot()[0]!;
      world.markings.receive({ type: 'state', ...view, status: 'inactive' });
    } else world.markings.forget(account);
    assert.deepEqual(world.pendings.of(account).keys, []);
    assert.equal(rows(world), '0 1');
    assert.equal(wordOf(world.doing), null);
    assert.equal(marking.waiting, false);
    await world.release('acts');
    // The one that was not asked for yet never is, and nothing is said of the other.
    assert.equal(world.asked.length, 1);
    assert.deepEqual(problemsOf(world.doing), []);
  }
});

test('a look that fails as the account connects does not lose the next one', async () => {
  const world = setup([chatOf(0), chatOf(1)]);
  await world.ready();
  world.marking.pin(rowOf(world.main, 1), true, true);
  await world.event();
  assert.equal(rows(world), '1* 0');
  const { state } = world;
  let answer = () => {};
  state.breaks = new Promise((done) => (answer = done));
  await world.event();
  world.stop('refused');
  // It connects again while the old look has no answer.
  await world.event();
  answer();
  await settle();
  assert.equal(rows(world), '0 1');
  assert.match(problemsOf(world.doing)[0]!, /^Não deu para fixar/);

  // With the account down nothing asks by itself.
  world.marking.pin(rowOf(world.main, 1), true, true);
  await world.event();
  const { looks } = state;
  state.breaks = Promise.resolve();
  await world.event();
  await settle();
  assert.equal(state.looks, looks + 1);
});

test('an undo works while the first is on its way, and each has a key of its own', async () => {
  const world = setup([chatOf(0), chatOf(1, { pinnedAt: 5 })]);
  await world.ready();
  world.state.hold = true;
  world.marking.mark(rowOf(world.main, 0), 'archive', true, true, same);
  undoOf(world.doing)!();
  assert.equal(rows(world), '1* 0');
  assert.equal(wordOf(world.doing), 'Conversa desarquivada');
  assert.equal(undoOf(world.doing), null);
  // It goes only after the first, and closing the app now would lose it.
  assert.equal(world.asked.length, 1);
  assert.deepEqual(world.waiting, [true]);
  world.state.hold = false;
  await world.release('acts');
  assert.deepEqual(world.waiting, [true, false]);
  const [first, second] = world.asked as [Command, Command];
  assert.deepEqual(second, { ...first, key: second.key, value: false });
  assert.notEqual(second.key, first.key);
  world.confirm();
  await world.event();
  assert.equal(rows(world), '1* 0');

  world.marking.pin(rowOf(world.main, 1), false, true);
  assert.equal(rows(world), '0 1');
  undoOf(world.doing)!();
  assert.equal(rows(world), '1* 0');
  assert.deepEqual(problemsOf(world.doing), []);
});

test('of a chat back and forth, what waits for its turn is not asked', async () => {
  const world = setup([chatOf(0)]);
  await world.ready();
  const chat = rowOf(world.main, 0);
  world.state.hold = true;
  for (const value of [true, false, true, false, true])
    world.marking.mark(chat, 'archive', value, true, same);
  assert.equal(rows(world), '');
  world.state.hold = false;
  await world.release('acts');
  assert.deepEqual(
    world.asked.map(({ value }) => value),
    [true, true],
  );
});

test('a fourth pin is told apart, and an older runtime is named', async () => {
  const world = setup([chatOf(0)]);
  await world.ready();
  world.state.fails = {
    sent: 'no',
    code: 'PRECONDITION_FAILED',
    reason: 'too-many-pinned',
  };
  world.marking.pin(rowOf(world.main, 0), true, true);
  assert.equal(rows(world), '0*');
  await settle();
  assert.equal(rows(world), '0');
  assert.equal(world.doing.full(), true);
  assert.deepEqual(problemsOf(world.doing), []);
  world.state.fails = { sent: 'no', code: 'INVALID_ARGUMENT' };
  world.marking.pin(rowOf(world.main, 0), true, true);
  await settle();
  assert.match(problemsOf(world.doing)[0]!, /atualize o runtime/);
});

test('without the newest incoming message there is no mark, and one without any says so', async () => {
  const world = setup([chatOf(0)]);
  await world.ready();
  const chat = rowOf(world.main, 0);
  const mark = (latestIncoming: null | undefined) =>
    world.marking.mark(
      { ...chat, latestIncoming },
      'archive',
      true,
      true,
      same,
    );
  mark(undefined);
  assert.deepEqual(world.asked, []);
  mark(null);
  assert.equal(
    (world.asked as Record<string, unknown>[])[0]!.ifLatestIncoming,
    null,
  );
  // Nobody said whether it was read, so there is nothing to go back to.
  world.marking.mark({ ...chat, unread: null }, 'mark-read', true, true, same);
  assert.equal(undoOf(world.doing), null);
});

test('a menu from before a message hides nothing, not even for a moment', async () => {
  const world = setup([chatOf(0, { unread: true })]);
  await world.ready();
  const { main, marking, chats, doing } = world;
  const before = rowOf(main, 0);
  chats[0]!.incoming = 'new';
  await world.event();
  const mark = (chat: ChatRow, value: boolean) =>
    marking.mark(chat, 'mark-read', value, true, () => rowOf(main, 0));
  mark(before, true);
  assert.equal(rows(world), '0!');
  assert.deepEqual(world.asked, []);
  assert.match(problemsOf(doing)[0]!, /como lida: chegou mensagem nova/);
  mark(rowOf(main, 0), true);
  assert.equal(rows(world), '0');
});

test('the person is one under both addresses', async () => {
  const lid = '900000001@lid';
  const world = setup([
    { ...chatOf(0), jid: lid, jids: [lid, jidOf(0)] },
    chatOf(1),
  ]);
  await world.ready();
  const chat = rowOf(world.main, 0);
  // Clicked in a list that still had it under the number.
  world.marking.mark(
    { ...chat, jid: jidOf(0), jids: [jidOf(0)] },
    'archive',
    true,
    true,
    same,
  );
  assert.equal(rows(world), '1');
});

test('in any order of clicks, answers and readings, each chat is as it was last asked for', async () => {
  const step = fc.oneof(
    {
      weight: 5,
      arbitrary: fc.record({
        do: fc.constantFrom<Kind>('archive', 'mark-read', 'pin'),
        at: fc.nat(3),
      }),
    },
    {
      weight: 6,
      arbitrary: fc.record({
        do: fc.constantFrom(
          'hold' as const,
          'acts' as const,
          'reads' as const,
          'confirm' as const,
          'event' as const,
        ),
      }),
    },
  );
  await fc.assert(
    fc.asyncProperty(
      fc.array(step, { maxLength: 30 }),
      fc.boolean(),
      async (steps, older) => {
        const world = setup(
          [0, 1, 2, 3].map((index) => chatOf(index)),
          { older },
        );
        const { main, marking, state, asked } = world;
        main.search('pessoa');
        await world.ready();
        const wanted = [0, 1, 2, 3].map(() => ({
          archived: false,
          unread: false,
          /** Null when only the runtime knows: whether an archive that was undone took the pin. */
          pinned: false as boolean | null,
        }));
        const check = () =>
          assert.deepEqual(
            wanted.map(({ pinned }, index) => {
              const chat = rowOf(main, index);
              return {
                archived: chat.archived,
                unread: chat.unread,
                pinned: pinned === null ? null : chat.pinnedAt !== null,
              };
            }),
            wanted,
          );
        for (const one of steps) {
          if ('at' in one) {
            const chat = rowOf(main, one.at);
            const want = wanted[one.at]!;
            if (one.do === 'archive') {
              want.archived = !want.archived;
              if (want.pinned) want.pinned = null;
              marking.mark(chat, 'archive', want.archived, true, same);
            } else if (one.do === 'mark-read') {
              want.unread = !want.unread;
              marking.mark(chat, 'mark-read', !want.unread, true, same);
            } else if (!want.archived) {
              want.pinned = chat.pinnedAt === null;
              marking.pin(chat, want.pinned, true);
            }
          } else if (one.do === 'hold')
            state.hold = state.holdReads = !state.hold;
          else if (one.do === 'acts' || one.do === 'reads')
            await world.release(one.do);
          else if (one.do === 'event') await world.event();
          else if (world.next()) world.confirm();
          check();
        }
        state.hold = state.holdReads = false;
        for (let count = 0; count < asked.length + 3; count++) {
          await world.release('acts');
          await world.release('reads');
          while (world.next()) world.confirm();
          await world.event();
          check();
        }
        assert.deepEqual(
          world.chats.map(({ archived, unread, pinnedAt }, index) => ({
            archived,
            unread,
            pinned: wanted[index]!.pinned === null ? null : pinnedAt !== null,
          })),
          wanted,
        );
        assert.equal(new Set(asked.map(({ key }) => key)).size, asked.length);
        assert.deepEqual(problemsOf(world.doing), []);
      },
    ),
    { seed: 20261229, numRuns: 300 },
  );
});
