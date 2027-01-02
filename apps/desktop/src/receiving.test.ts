import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Accounts } from './accounts.ts';
import { Agents } from './agents/agents.ts';
import { onChanged } from './bridge.ts';
import type { AccountState, Call } from './bridge.ts';
import { History } from './conversation/history.ts';
import { Everyone } from './conversation/people.ts';
import { Lists } from './list/lists.ts';
import { inOrder } from './receiving.ts';
import { Snoozes } from './snoozing/snoozes.ts';

const shop = '12025550100';
const home = '12025550109';
const ana = '12025550101@s.whatsapp.net';
const bia = '12025550102@s.whatsapp.net';

const state = (account: string): AccountState => ({
  account,
  name: account,
  host: null,
  status: 'connected',
  online: true,
  reason: null,
  command: null,
  next: null,
  keepRunning: false,
  outside: false,
  addedHere: false,
});

/** The app over two accounts, whose runtimes answer in turn, and only when asked to if `held`. */
async function setup(t: TestContext) {
  const asked: { account: string; command: string; jid?: string }[] = [];
  const events: { sequence: number; data: object }[] = [
    { sequence: 1, data: { key: 'agente-1', messageId: 'm0', jid: ana } },
  ];
  const messages = new Map<string, object[]>();
  const owed: (() => void)[] = [];
  const world = { held: false };
  const answerOf = (account: string, command: Parameters<Call>[1]): unknown => {
    switch (command.command) {
      case 'messages':
        return [...(messages.get(account + command.jid) ?? [])];
      case 'events':
        return events.filter(({ sequence }) => sequence > command.after);
      case 'status':
        return { accountJid: `${account}@s.whatsapp.net` };
      case 'chat':
        return {};
      default:
        return [];
    }
  };
  const call: Call = (account, command) => {
    const { command: name } = command;
    asked.push({ account, command: name, ...('jid' in command && command) });
    // What the runtime had when it was asked.
    const answer = answerOf(account, command);
    return new Promise((reply) => {
      if (world.held) owed.push(() => reply(answer));
      else reply(answer);
    });
  };
  const snoozes = new Snoozes(async () => []);
  const accounts = new Accounts(call, snoozes);
  const everyone = new Everyone(call);
  const lists = new Lists(call, everyone, snoozes);
  const receive = inOrder({
    snoozes,
    everyone,
    accounts,
    agents: new Agents(call, everyone, accounts),
    lists,
    others: [],
  });
  receive({
    type: 'accounts',
    accounts: [state(shop), state(home)],
    muted: [],
    snoozed: [],
  });
  t.after(lists.of(shop).show());
  /** As `useReading` does. */
  const open = async (account: string, jid: string) => {
    const history = new History(call, everyone.of(account), account, jid);
    void history.refresh();
    const stop = onChanged(account, () => void history.refresh());
    t.after(stop);
    await settle();
    return {
      history,
      ids: () => history.snapshot().messages.map(({ id }) => id),
      leave: () => {
        stop();
        history.setOpen(false);
      },
    };
  };
  return {
    asked,
    events,
    world,
    everyone,
    open,
    arrives: (account: string, jid: string, id: string, fromMe = false) => {
      const key = account + jid;
      const before = messages.get(key) ?? [];
      const timestamp = 1_700_000_000 + before.length;
      messages.set(key, [
        { jid, id, fromMe, timestamp, contentType: 'conversation', text: id },
        ...before,
      ]);
    },
    change: (account: string) => receive({ type: 'changed', account }),
    /** Gives what is owed, one answer after another, also what is asked for meanwhile. */
    answer: async () => {
      for (let next; (next = owed.shift());) {
        next();
        await settle();
      }
    },
  };
}

test('after a change the journal is asked first, then the open chat, then counts and lists', async (t) => {
  const { asked, open, change } = await setup(t);
  await open(shop, ana);
  asked.length = 0;
  change(shop);
  const now = asked.map(({ command }) => command);
  assert.deepEqual(now.slice(0, 6), [
    'events',
    'messages',
    'chat',
    'pinned-messages',
    'calls',
    'chats',
  ]);
  // Those of the counts and of the lists.
  assert.ok(now.filter((command) => command === 'chats').length > 1);
});

test('a message of an agent has its mark from the moment it shows', async (t) => {
  const { events, world, everyone, open, arrives, change, answer } =
    await setup(t);
  const { history, ids } = await open(shop, ana);
  const people = everyone.of(shop);
  const unmarked: unknown[] = [];
  t.after(
    history.subscribe(() => {
      unmarked.push(...ids().filter((id) => !people.journal.isAgent(id!)));
    }),
  );
  world.held = true;
  events.push({
    sequence: 2,
    data: { key: 'agente-2', messageId: 'm1', jid: ana },
  });
  arrives(shop, ana, 'm1', true);
  change(shop);
  await answer();
  assert.deepEqual(ids(), ['m1']);
  assert.deepEqual(unmarked, []);
});

test('what comes while the open chat is read is not left out', async (t) => {
  const { world, open, arrives, change, answer } = await setup(t);
  const { ids } = await open(shop, ana);
  world.held = true;
  arrives(shop, ana, 'm1');
  change(shop);
  arrives(shop, ana, 'm2');
  change(shop);
  await answer();
  assert.deepEqual(ids(), ['m2', 'm1']);
});

test('a chat left in the middle of a read shows nothing in the next one, and asks no more', async (t) => {
  const { asked, world, open, arrives, change, answer } = await setup(t);
  arrives(shop, bia, 'b1');
  const left = await open(shop, ana);
  world.held = true;
  arrives(shop, ana, 'a1');
  change(shop);
  left.leave();
  const next = await open(shop, bia);
  await answer();
  assert.deepEqual(next.ids(), ['b1']);
  asked.length = 0;
  arrives(shop, bia, 'b2');
  change(shop);
  await answer();
  assert.deepEqual(next.ids(), ['b2', 'b1']);
  assert.ok(asked.every(({ jid }) => jid !== ana));
});

test('a change in one account asks nothing for the open chat of another', async (t) => {
  const { asked, open, arrives, change } = await setup(t);
  // The same person, in both.
  arrives(shop, ana, 's1');
  arrives(home, ana, 'h1');
  const inShop = await open(shop, ana);
  const inHome = await open(home, ana);
  asked.length = 0;
  arrives(shop, ana, 's2');
  arrives(home, ana, 'h2');
  change(home);
  await settle();
  assert.deepEqual(inShop.ids(), ['s1']);
  assert.deepEqual(inHome.ids(), ['h2', 'h1']);
  assert.ok(asked.length > 0 && asked.every(({ account }) => account === home));
});
