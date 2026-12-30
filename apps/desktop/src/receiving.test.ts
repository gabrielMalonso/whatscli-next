import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Accounts } from './accounts.ts';
import { Agents } from './agents/agents.ts';
import { onChanged } from './bridge.ts';
import type { Call } from './bridge.ts';
import { History } from './conversation/history.ts';
import { Everyone } from './conversation/people.ts';
import { Lists } from './list/lists.ts';
import { inOrder } from './receiving.ts';
import { Snoozes } from './snoozing/snoozes.ts';

const account = '12025550100';
const jid = '12025550101@s.whatsapp.net';

test('after a change the journal is asked first, then the open chat, then counts and lists', async (t) => {
  const asked: string[] = [];
  const call: Call = async (_account, { command }) => {
    asked.push(command);
    await Promise.resolve();
    return command === 'chat' || command === 'status' ? {} : [];
  };
  const snoozes = new Snoozes(async () => []);
  const accounts = new Accounts(call, snoozes);
  const everyone = new Everyone(call);
  const agents = new Agents(call, everyone, accounts);
  const lists = new Lists(call, everyone, snoozes);
  const receive = inOrder({
    snoozes,
    everyone,
    accounts,
    agents,
    lists,
    others: [{ receive: () => asked.push('others') }],
  });
  receive({
    type: 'accounts',
    accounts: [
      {
        account,
        name: 'Loja',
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
    muted: [],
    snoozed: [],
  });
  t.after(lists.of(account).show());
  const history = new History(call, everyone.of(account), account, jid);
  await history.refresh();
  t.after(onChanged(account, () => void history.refresh()));
  await settle();

  asked.length = 0;
  receive({ type: 'changed', account });
  const now = asked.slice(0, asked.indexOf('others'));
  assert.deepEqual(now.slice(0, 5), [
    'events',
    'messages',
    'chat',
    'pinned-messages',
    'chats',
  ]);
  // Those of the counts and of the lists.
  assert.ok(now.filter((command) => command === 'chats').length > 1);
  await settle();

  // Only a change is told to the open chat, which hears of a connection by itself.
  asked.length = 0;
  receive({ type: 'changed', account: '12025550109' });
  await settle();
  assert.deepEqual(asked, ['others']);
});
