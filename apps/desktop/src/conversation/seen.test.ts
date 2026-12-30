import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Pending } from '../list/pending.ts';
import type { ChatRow } from '../list/rows.ts';
import { restMs, Seen } from './seen.ts';

/** An open chat, whose newest message is `m1`, unread, and all that is asked for it. */
function setup(t: TestContext, change: Partial<typeof start> = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const now = { ...start, ...change };
  const asked: (string | null | undefined)[] = [];
  const seen = new Seen();
  const open = () =>
    seen.look({
      chat: () =>
        now.listed
          ? ({
              unread: now.unread,
              latestIncoming: now.newest,
              incomingIsOld: now.isOld,
            } as ChatRow)
          : undefined,
      inUse: () => now.inUse,
      has: (id) => now.loaded && (id === null || now.messages.includes(id)),
      atEnd: () => now.atEnd,
      mark: ({ latestIncoming }) => {
        asked.push(latestIncoming);
        // It is on screen at once.
        now.unread = false;
        seen.check();
      },
    });
  open();
  return {
    now,
    asked,
    leave: seen.leave,
    open,
    /** Something changed, and the person stays there. */
    then: (change: Partial<typeof start> = {}, ms = restMs) => {
      Object.assign(now, change);
      seen.check();
      t.mock.timers.tick(ms);
    },
    arrives: (id: string) => {
      now.newest = id;
      now.unread = true;
      now.messages = [id, ...now.messages];
      seen.check();
      t.mock.timers.tick(restMs);
    },
  };
}
const start = {
  listed: true,
  unread: true as boolean | null,
  newest: 'm1' as string | null | undefined,
  isOld: false,
  messages: ['m1'] as string[],
  loaded: true,
  inUse: true,
  atEnd: true,
};

test('an unread chat is read once, after a moment on it', (t) => {
  const { asked, then } = setup(t);
  then({}, restMs - 1);
  assert.deepEqual(asked, []);
  then({}, 1);
  assert.deepEqual(asked, ['m1']);
  for (let count = 0; count < 5; count++) then();
  assert.deepEqual(asked, ['m1']);
});

test('one that is left before that moment stays unread, and the next has a moment of its own', (t) => {
  const { asked, then, leave, open } = setup(t);
  then({}, restMs - 1);
  leave();
  open();
  t.mock.timers.tick(1);
  assert.deepEqual(asked, []);
  t.mock.timers.tick(restMs);
  assert.deepEqual(asked, ['m1']);
});

for (const [name, waits, comes] of [
  ['the window is behind another', { inUse: false }, { inUse: true }],
  ['its messages are read', { loaded: false }, { loaded: true }],
  [
    'its newest message is not there yet',
    { newest: 'm2' },
    { messages: ['m2', 'm1'] },
  ],
  ['the list does not have it', { listed: false }, { listed: true }],
] as const)
  test(`it waits while ${name}`, (t) => {
    const { asked, then, now } = setup(t, waits as Partial<typeof start>);
    then();
    assert.deepEqual(asked, []);
    then(comes as Partial<typeof start>);
    assert.deepEqual(asked, [now.newest]);
  });

test('nothing is asked of one that is read, or of which nobody knows', (t) => {
  const { asked, then } = setup(t, { unread: false });
  then();
  then({ unread: null });
  then({ unread: true, newest: undefined });
  assert.deepEqual(asked, []);
});

test('an old message reads it as it is opened, and a new one only at the end', (t) => {
  const { asked, then, arrives } = setup(t, { atEnd: false });
  then();
  assert.deepEqual(asked, ['m1']);
  arrives('m2');
  assert.deepEqual(asked, ['m1']);
  then({ atEnd: true });
  assert.deepEqual(asked, ['m1', 'm2']);
  arrives('m3');
  assert.deepEqual(asked, ['m1', 'm2', 'm3']);
});

test('what comes while the window is behind another waits for it, and for the end', (t) => {
  const { asked, then, arrives, now } = setup(t);
  then();
  now.inUse = false;
  arrives('m2');
  assert.deepEqual(asked, ['m1']);
  then({ inUse: true, atEnd: false });
  assert.deepEqual(asked, ['m1']);
  then({ atEnd: true });
  assert.deepEqual(asked, ['m1', 'm2']);
});

for (const read of [true, false])
  test(`one marked unread stays so until a new message, or another visit (${read ? 'read before' : 'read here'})`, (t) => {
    const { asked, then, arrives, leave, open, now } = setup(t, {
      unread: !read,
    });
    then();
    const before = read ? [] : ['m1'];
    assert.deepEqual(asked, before);
    then({ unread: true });
    // Going to another window and back is not another visit.
    then({ inUse: false });
    then({ inUse: true });
    assert.deepEqual(asked, before);
    arrives('m2');
    assert.deepEqual(asked, [...before, 'm2']);
    then({ unread: true });
    leave();
    open();
    then();
    assert.deepEqual(asked, [...before, 'm2', 'm2']);
    assert.equal(now.unread, false);
  });

test('one that failed is asked again only when the person comes back', (t) => {
  const { asked, then, leave, open } = setup(t);
  then();
  for (let count = 0; count < 5; count++) then({ unread: true });
  assert.deepEqual(asked, ['m1']);
  leave();
  open();
  then();
  assert.deepEqual(asked, ['m1', 'm1']);
});

test('one whose last stored message is an old one, not on screen, is read too', (t) => {
  const { asked, then } = setup(t, {
    newest: 'old',
    isOld: true,
    loaded: false,
  });
  then();
  assert.deepEqual(asked, []);
  then({ loaded: true });
  assert.deepEqual(asked, ['old']);
});

test('one without any message of others is read too', (t) => {
  const { asked, then } = setup(t, { newest: null, messages: [] });
  then();
  assert.deepEqual(asked, [null]);
});

test('one that comes in a page asked for before the read of another is read too', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const row = (latestIncoming: string, unread: boolean) =>
    ({ jids: ['a'], latestIncoming, unread }) as unknown as ChatRow;
  const pending = new Pending();
  const asked: unknown[] = [];
  let page = { rows: [row('m1', true)], turn: 0 };
  const seen = new Seen();
  seen.look({
    chat: () =>
      pending.over([{ ...page, until: null } as never], {}, true).at(0),
    inUse: () => true,
    has: () => true,
    atEnd: () => true,
    mark: (chat) => {
      asked.push(chat.latestIncoming);
      pending.ask({ key: 'k', kind: 'unread', value: false, chat });
    },
  });
  t.mock.timers.tick(restMs);
  // It knows `m2`, and still not that `m1` was read.
  page = { rows: [row('m2', true)], turn: 0 };
  seen.check();
  pending.settle('k');
  seen.check();
  page = { rows: [row('m2', true)], turn: pending.turn };
  seen.check();
  t.mock.timers.tick(restMs);
  assert.deepEqual(asked, ['m1', 'm2']);
});
