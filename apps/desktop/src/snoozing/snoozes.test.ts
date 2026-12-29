import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Doing } from '../actions/doing.ts';
import type { Snooze } from '../bridge.ts';
import { Snoozes } from './snoozes.ts';

const minute = 60_000;
const lid = '7@lid';
const chat = {
  jids: [lid, '12025550101@s.whatsapp.net'],
  latestIncoming: 'A' as string | null,
  archived: false as boolean | null,
  timestamp: 500 as number | null,
};
const snooze = (until: number, more: Partial<Snooze> = {}): Snooze => ({
  account: '1',
  jids: [lid],
  until,
  incoming: 'A',
  activity: 500,
  ...more,
});
/** With these kept from the last time. */
function setup(kept: Snooze[]) {
  const asked: unknown[] = [];
  const state = { fails: false };
  const snoozes = new Snoozes((account, jids, until) => {
    asked.push(until && until.until);
    if (state.fails)
      // As the window rejects, which is not an Error.
      return Promise.reject({ code: 'NOT_KEPT', message: 'Sem espaço.' });
    return Promise.resolve(
      until ? [{ account, jids: [...jids], ...until }] : [],
    );
  });
  snoozes.receive({ type: 'accounts', accounts: [], muted: [], snoozed: kept });
  return { snoozes, asked, state };
}

test('a chat is away in its account until its time, until someone writes, or until it is archived', (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const { snoozes } = setup([
    snooze(90 * minute),
    snooze(minute, { account: '2' }),
  ]);
  let told = 0;
  snoozes.subscribe(() => told++);
  assert.equal(snoozes.until('1', chat), 90 * minute);
  assert.equal(snoozes.until('3', chat), null);
  assert.equal(snoozes.until('1', { ...chat, latestIncoming: 'B' }), null);
  assert.equal(snoozes.until('1', { ...chat, archived: true }), null);
  assert.equal(snoozes.of('1').oldest(), 500);
  t.mock.timers.tick(minute);
  assert.deepEqual([told, snoozes.until('2', chat)], [1, null]);
  // The computer slept, or its clock was set: the time came without its timer.
  t.mock.timers.setTime(91 * minute);
  t.mock.timers.tick(minute);
  assert.deepEqual([told, snoozes.until('1', chat)], [2, null]);
  assert.equal(snoozes.of('1').oldest(), Infinity);
});

test('what came while the app was closed is over when it opens', (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5 * minute });
  const { snoozes } = setup([snooze(4 * minute)]);
  assert.equal(snoozes.until('1', chat), null);
});

test('putting off and bringing back can be undone, and a failure says why', async (t: TestContext) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: new Date(2026, 11, 29, 14, 0),
  });
  const { snoozes, asked, state } = setup([]);
  const doing = new Doing(() => Promise.reject(new Error()), '1');
  const at = new Date(2026, 11, 30, 9, 0).getTime();
  await snoozes.set('1', chat, at, doing);
  assert.equal(doing.word(), 'Adiada: amanhã, 9:00');
  assert.equal(snoozes.until('1', chat), at);
  await snoozes.set('1', chat, null, doing);
  assert.equal(doing.word(), 'Conversa de volta');
  doing.undo()!();
  await Promise.resolve();
  assert.deepEqual(asked, [at, null, at]);
  await Promise.resolve();
  assert.equal(snoozes.until('1', chat), at);
  state.fails = true;
  await snoozes.set('1', chat, null, doing);
  assert.equal(snoozes.until('1', chat), at);
  assert.deepEqual(doing.problems(), [
    'Não deu para trazer de volta: Sem espaço.',
  ]);
});
