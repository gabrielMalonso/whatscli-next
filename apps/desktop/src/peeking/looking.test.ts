import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AccountView } from '../accounts.ts';
import type { Call, ReadCommand } from '../bridge.ts';
import { People } from '../conversation/people.ts';
import type { ChatRow } from '../list/rows.ts';
import { few, Glances } from './glances.ts';
import { drawnOf, Looking } from './looking.ts';
import { openMs } from './peek.ts';

const [one, two] = ['12025550100', '12025550150'];
const club = '120363000000000001@g.us';
const ana = '12025550171@s.whatsapp.net';
type Row = Record<string, unknown>;

/** Two accounts with the same group. The rows of the list are called `1` and `2`. */
function setup(t: TestContext, unread: Partial<ChatRow> = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked: [string, ReadCommand][] = [];
  const say = (id: string, more: Row = {}): Row => ({
    jid: club,
    id,
    fromMe: false,
    participant: ana,
    timestamp: 1_700_000_000,
    contentType: 'conversation',
    text: id,
    ...more,
  });
  /** Newest first. */
  const stored: Record<string, Row[]> = { [one]: [], [two]: [] };
  const call: Call = async (account, command) => {
    asked.push([account, command]);
    if (command.command !== 'messages') return {};
    return structuredClone(stored[account]!.slice(0, command.limit));
  };
  const chat = { jid: club, unread: null, unreadMessages: null, ...unread };
  const status = { [one]: 'connected', [two]: 'connected' };
  const people = { [one]: new People(call, one), [two]: new People(call, two) };
  const glances = new Glances(call);
  const looking = new Looking(glances, () => true);
  looking.hear();
  const at = (key: string) => {
    const account = { '1': one, '2': two }[key];
    return account
      ? {
          item: { chat: chat as ChatRow },
          part: {
            account: { account, status: status[account] } as AccountView,
            model: { people: people[account]! },
          },
        }
      : null;
  };
  looking.look(at);
  const settle = async () => {
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
  };
  return {
    asked,
    say,
    stored,
    status,
    glances,
    looking,
    settle,
    rest: async (key: string) => {
      looking.peek.stop();
      looking.peek.over(key, { x: 0, y: 0 });
      t.mock.timers.tick(openMs / 2);
      await settle();
      t.mock.timers.tick(openMs / 2);
    },
    chat,
    shown: () =>
      drawnOf(looking.peek.snapshot(), at)?.glance.map(({ id }) => id) ?? null,
  };
}
const waiting = (count: number): Partial<ChatRow> => ({
  unread: true,
  unreadMessages: { count, more: false },
});

test('to look at a chat only reads what the runtime has stored, in its own account', async (t) => {
  const { asked, say, stored, rest, shown } = setup(t, waiting(2));
  stored[one] = [say('do primeiro')];
  stored[two] = [
    say('c', { contentType: 'audioMessage', media: { voice: true } }),
    say('b', { contentType: 'imageMessage', media: {} }),
    say('a'),
  ];
  await rest('2');
  assert.deepEqual(shown(), ['c', 'b']);
  // The names of who wrote come from the runtime's own contacts. Nothing else leaves: no mark, no
  // file, no picture of a person.
  assert.deepEqual(
    asked.map(([account, { command }]) => [account, command]),
    [
      [two, 'messages'],
      [two, 'contact'],
    ],
  );
});

test('it shows the ones that wait and what was sent between them, or else the last few', async (t) => {
  const waits = setup(t, waiting(2));
  waits.stored[one] = [
    waits.say('4', { contentType: 'reactionMessage' }),
    waits.say('3'),
    waits.say('minha', { fromMe: true }),
    waits.say('2'),
    waits.say('1'),
  ];
  await waits.rest('1');
  assert.deepEqual(waits.shown(), ['3', 'minha', '2']);
  t.mock.timers.reset();

  // One marked by hand has no number.
  for (const chat of [{}, { unread: true }]) {
    const read = setup(t, chat);
    read.stored[one] = Array.from({ length: few + 3 }, (_, index) =>
      read.say(`${index}`),
    );
    await read.rest('1');
    assert.equal(read.shown()?.length, few);
    t.mock.timers.reset();
  }

  const none = setup(t);
  none.stored[one] = [none.say('x', { contentType: 'protocolMessage' })];
  await none.rest('1');
  assert.equal(none.shown(), null);
});

test('what was read is kept until its account changes, and without a connection nothing is asked', async (t) => {
  const { asked, say, stored, status, glances, rest, shown, settle } = setup(t);
  const reads = () =>
    asked.filter(([, { command }]) => command === 'messages').length;
  stored[one] = [say('a')];
  await rest('1');
  await rest('1');
  assert.equal(reads(), 1);
  glances.receive({ type: 'changed', account: two });
  await settle();
  assert.equal(reads(), 1);

  // Also while it is open.
  stored[one] = [say('b'), say('a')];
  glances.receive({ type: 'changed', account: one });
  await settle();
  assert.deepEqual(shown(), ['b', 'a']);
  assert.equal(reads(), 2);

  status[one] = status[two] = 'offline';
  glances.receive({ type: 'changed', account: one });
  await settle();
  const before = reads();
  await rest('1');
  assert.deepEqual(shown(), ['b', 'a']);
  await rest('2');
  assert.equal(shown(), null);
  assert.equal(reads(), before);
  glances.forget(one);
  await rest('1');
  assert.equal(shown(), null);
});

test('it goes when its chat leaves the list or is opened', async (t) => {
  const { looking, say, stored, rest, shown } = setup(t);
  stored[one] = [say('a')];
  await rest('1');
  assert.deepEqual(shown(), ['a']);
  looking.look(() => null);
  assert.equal(shown(), null);
});

test('a message that comes while it is open takes none of the others out of it', async (t) => {
  const { chat, say, stored, glances, rest, shown, settle } = setup(
    t,
    waiting(1),
  );
  stored[one] = [say('primeira'), say('antiga')];
  await rest('1');
  stored[one].unshift(say('segunda'));
  glances.receive({ type: 'changed', account: one });
  await settle();
  // The list counts it a moment later.
  Object.assign(chat, waiting(2));
  assert.deepEqual(shown(), ['segunda', 'primeira']);
});
