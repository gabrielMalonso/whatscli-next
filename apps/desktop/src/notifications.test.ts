import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Accounts } from './accounts.ts';
import type { AccountState } from './bridge.ts';
import { Everyone } from './conversation/people.ts';
import { Lists } from './list/lists.ts';
import { Choices, everyAccount, watcher } from './notifications.ts';

const [one, two] = ['12025550100', '12025550150'];
const jid = '12025550101@s.whatsapp.net';

function setup() {
  const call = async () => [];
  const accounts = new Accounts(call);
  const lists = new Lists(call, new Everyone(call));
  accounts.receive({
    type: 'accounts',
    muted: [],
    snoozed: [],
    accounts: [one, two].map((account): AccountState => ({
      account,
      name: account,
      host: null,
      status: 'offline',
      online: null,
      reason: null,
      command: null,
      next: null,
      keepRunning: false,
      outside: false,
      addedHere: false,
    })),
  });
  return { accounts, lists, choices: new Choices(accounts, lists) };
}

test('a click opens its account and chat, also one the list did not read', () => {
  const { lists, choices } = setup();
  choices.choose(one);
  choices.showSettings(true);
  choices.open(two, jid);
  assert.deepEqual(choices.snapshot(), {
    account: two,
    clicks: 1,
    clicked: true,
    settings: false,
    section: null,
    agents: null,
  });
  assert.equal(lists.of(two).opened?.jid, jid);
  assert.equal(lists.of(two).opened?.messageId, null);
  assert.equal(lists.of(one).opened, null);
  // Each click shows the chat again, and choosing an account shows its list.
  choices.open(two, jid);
  assert.equal(choices.snapshot().clicks, 2);
  choices.choose(one);
  assert.equal(choices.snapshot().clicked, false);
});

test('with every account on screen, a click opens the chat there, in its account', () => {
  const { lists, choices } = setup();
  choices.choose(everyAccount);
  choices.open(two, jid);
  assert.equal(choices.snapshot().account, everyAccount);
  assert.equal(choices.snapshot().clicked, true);
  const { opened } = lists.all([one, two]);
  assert.deepEqual([opened?.account, opened?.jid], [two, jid]);
});

test('with one account turned off, the list of all of them is the one of the others', () => {
  const { accounts, lists, choices } = setup();
  const [off] = accounts.snapshot();
  accounts.receive({ type: 'state', ...off!, status: 'inactive' });
  choices.choose(everyAccount);
  choices.open(two, jid);
  assert.equal(lists.all([two]).opened?.jid, jid);
  const before = choices.snapshot();
  choices.open(one, jid);
  assert.equal(choices.snapshot(), before);
});

test('a click for an account that is no longer there changes nothing', () => {
  const { choices } = setup();
  const before = choices.snapshot();
  choices.open('12025550199', jid);
  assert.equal(choices.snapshot(), before);
});

test('only the last chat of a moment is told', async () => {
  const told: unknown[] = [];
  const watch = watcher((open) => told.push(open));
  const leave = watch(one, jid);
  await settle();
  leave();
  const leaveSecond = watch(two, jid);
  await settle();
  // Leaving late does not close what came after.
  leave();
  await settle();
  leaveSecond();
  await settle();
  assert.deepEqual(told, [[one, jid], [two, jid], null]);
});

test('a conversation opened from the page of the agents leads back to it, until the person goes elsewhere', () => {
  const { lists, choices } = setup();
  choices.showAgents(true);
  choices.openFromAgents(two, jid, 'A1', 'Dona Marmota');
  assert.equal(lists.of(two).opened?.messageId, 'A1');
  assert.equal(choices.snapshot().agents, 'chat');
  // The settings over it do not lose the way back.
  choices.showSettings(true);
  choices.showSettings(false);
  assert.equal(choices.snapshot().agents, 'chat');
  choices.open(one, jid);
  assert.equal(choices.snapshot().agents, null);
});

test('another order of the accounts keeps the one on screen, and the list of all as it was', () => {
  const { accounts, lists, choices } = setup();
  const all = lists.all([one, two]);
  const finder = lists.finder([one, two]);
  choices.showSettings(true);
  const before = choices.snapshot();
  choices.stay(one);
  accounts.arrange([two, one]);
  assert.deepEqual(
    accounts.snapshot().map(({ account }) => account),
    [two, one],
  );
  assert.deepEqual(choices.snapshot(), { ...before, account: one });
  assert.equal(lists.all([two, one]), all);
  assert.equal(lists.finder([two, one]), finder);
  // One that came meanwhile stays the last.
  accounts.arrange([one]);
  assert.deepEqual(
    accounts.snapshot().map(({ account }) => account),
    [one, two],
  );
  assert.notEqual(lists.all([one]), all);
});
