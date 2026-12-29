import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Accounts, allInWords, nameIn } from './accounts.ts';
import type { AccountView } from './accounts.ts';
import type { AccountState } from './bridge.ts';

const state = (
  account: string,
  status: AccountState['status'] = 'connected',
): AccountState => ({
  account,
  name: account,
  host: null,
  status,
  online: status === 'connected' ? true : null,
  reason: null,
  command: null,
  next: null,
  keepRunning: false,
  outside: false,
  addedHere: false,
});
const chats = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    jid: `${index}@lid`,
    lastMessage: { id: 'x' },
  }));

/** Answers in the order the test says. */
function setup() {
  const asked: { account: string; answer: (data: unknown) => void }[] = [];
  const status: { data: unknown } = { data: {} };
  const accounts = new Accounts((account, { command }) =>
    command === 'status'
      ? status.data instanceof Error
        ? Promise.reject(status.data)
        : Promise.resolve(status.data)
      : new Promise((answer) => {
          asked.push({ account, answer });
        }),
  );
  const counts = () =>
    accounts.snapshot().map(({ unread }) => unread?.count ?? null);
  return { asked, accounts, counts, status };
}

test('each account is read when connected and when it changes, and only it', async () => {
  const { asked, accounts, counts } = setup();
  accounts.receive({
    type: 'accounts',
    muted: [],
    snoozed: [],
    accounts: [state('1'), state('2', 'connecting')],
  });
  assert.deepEqual(
    asked.map(({ account }) => account),
    ['1'],
  );
  asked[0]!.answer(chats(3));
  await settle();
  assert.deepEqual(counts(), [3, null]);
  accounts.receive({ type: 'state', ...state('2') });
  asked[1]!.answer(chats(5));
  await settle();
  accounts.receive({ type: 'changed', account: '1' });
  assert.equal(asked.length, 3);
  asked[2]!.answer(chats(4));
  await settle();
  assert.deepEqual(counts(), [4, 5]);
});

test('the read receipts of an account follow its changes, and unknown is not off', async () => {
  const { asked, accounts, status } = setup();
  const told = async (data: unknown) => {
    status.data = data;
    accounts.receive({ type: 'changed', account: '1' });
    asked.at(-1)!.answer(chats(1));
    await settle();
    return accounts.snapshot()[0]!.readReceipts;
  };
  accounts.receive({
    type: 'accounts',
    accounts: [state('1')],
    muted: [],
    snoozed: [],
  });
  asked[0]!.answer(chats(1));
  await settle();
  assert.equal(await told({ readReceipts: false }), false);
  assert.equal(await told(new Error('no answer')), false);
  accounts.receive({ type: 'state', ...state('1', 'offline') });
  assert.equal(accounts.snapshot()[0]!.readReceipts, false);
  accounts.receive({ type: 'state', ...state('1') });
  asked.at(-1)!.answer(chats(1));
  await settle();
  assert.equal(await told({ readReceipts: true }), true);
  // An older runtime does not say it.
  assert.equal(await told({}), null);
});

test('the count of unread chats does not wait for the status', async () => {
  const { asked, accounts, counts, status } = setup();
  status.data = new Promise(() => {});
  accounts.receive({
    type: 'accounts',
    accounts: [state('1')],
    muted: [],
    snoozed: [],
  });
  asked[0]!.answer(chats(3));
  await settle();
  assert.deepEqual(counts(), [3]);
});

test('changes during a read cause one more read', async () => {
  const { asked, accounts, counts } = setup();
  accounts.receive({
    type: 'accounts',
    accounts: [state('1')],
    muted: [],
    snoozed: [],
  });
  for (let index = 0; index < 5; index++)
    accounts.receive({ type: 'changed', account: '1' });
  assert.equal(asked.length, 1);
  asked[0]!.answer(chats(1));
  await settle();
  assert.equal(asked.length, 2);
  asked[1]!.answer(chats(2));
  await settle();
  assert.deepEqual(counts(), [2]);
  assert.equal(asked.length, 2);
});

test('a lost account shows no count, even from a late answer', async () => {
  const { asked, accounts, counts } = setup();
  accounts.receive({
    type: 'accounts',
    accounts: [state('1')],
    muted: [],
    snoozed: [],
  });
  accounts.receive({ type: 'state', ...state('1', 'wrong-account') });
  asked[0]!.answer(chats(9));
  await settle();
  assert.deepEqual(counts(), [null]);
});

test('an account is added and removed, and the others stay as they were', async () => {
  const { accounts, asked, counts } = setup();
  accounts.receive({
    type: 'accounts',
    accounts: [state('1')],
    muted: [],
    snoozed: [],
  });
  asked[0]!.answer(chats(2));
  await settle();
  accounts.receive({ type: 'state', ...state('2', 'connecting') });
  assert.deepEqual(counts(), [2, null]);
  accounts.receive({ type: 'state', ...state('2') });
  asked[1]!.answer(chats(1));
  await settle();
  assert.deepEqual(counts(), [2, 1]);
  accounts.receive({ type: 'state', ...state('1', 'inactive') });
  assert.deepEqual(counts(), [null, 1]);
  accounts.remove('1');
  assert.deepEqual(
    accounts.snapshot().map(({ account }) => account),
    ['2'],
  );
});

test('all accounts say which is not counted, which can be late, and which of two names', () => {
  const view = (
    account: string,
    name: string,
    online: boolean | null,
    count: number | null,
  ): AccountView => ({
    account,
    name,
    host: null,
    status: online === null ? 'offline' : 'connected',
    online,
    reason: null,
    command: null,
    next: null,
    keepRunning: false,
    outside: false,
    addedHere: false,
    unread: count === null ? null : { count, more: false },
    readReceipts: null,
  });
  const [shop, other] = [
    view('12025550100', 'Loja', true, 2),
    view('12025550150', 'Oficina', false, 5),
  ];
  // Without WhatsApp, its runtime still says what it has.
  assert.equal(
    allInWords([shop, other]),
    'Todas as contas, 7 conversas não lidas, talvez faltem novas de Oficina',
  );
  const twin = view('12025550199', 'Loja', null, null);
  assert.equal(nameIn([shop, other], shop), 'Loja');
  assert.equal(
    allInWords([shop, twin]),
    'Todas as contas, 2+ conversas não lidas, sem contar Loja (+1 202 555-0199)',
  );
  assert.equal(
    allInWords([view('1', 'Loja', true, 0), view('2', 'Oficina', true, 0)]),
    'Todas as contas',
  );
});
