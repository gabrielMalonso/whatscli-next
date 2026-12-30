import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Doing } from '../actions/doing.ts';
import type { PreferenceValues, Snooze } from '../bridge.ts';
import { Snoozes } from './snoozes.ts';
import { problemsOf, undoOf, wordOf } from '../toasts/heard.ts';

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
  snoozes.of('1').open([lid]);
  assert.equal(snoozes.of('1').oldest(), Infinity);
});

test('one that came back, also while the app was closed, is seen as such until it is opened', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5 * minute });
  const { snoozes, asked, state } = setup([
    snooze(4 * minute),
    snooze(6 * minute, { jids: ['8@lid'] }),
    snooze(4 * minute, { account: '2' }),
  ]);
  const other = { ...chat, jids: ['8@lid'] };
  const all = snoozes.of('1');
  assert.deepEqual([all.until(chat), all.back(chat)], [null, 4 * minute]);
  assert.deepEqual([all.until(other), all.back(other)], [6 * minute, null]);
  // How far down the list to look, also for this one.
  assert.equal(all.oldest(), 500);
  // Someone wrote, so it is as any other, and an archived one is not in the list.
  assert.equal(all.back({ ...chat, latestIncoming: 'B' }), null);
  assert.equal(all.back({ ...chat, archived: true }), null);

  // Opening one that is away does not bring it, nor touches the same chat of another account.
  all.open(['8@lid']);
  assert.deepEqual(asked, []);
  state.fails = true;
  all.open([chat.jids[1]!, lid]);
  assert.equal(all.back(chat), null);
  assert.equal(all.until(other), 6 * minute);
  assert.equal(snoozes.of('2').back(chat), 4 * minute);
  await Promise.resolve();
  assert.deepEqual(asked, [null]);
});

test('undoing another time puts one that came back where it was', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5 * minute });
  const { snoozes } = setup([snooze(4 * minute)]);
  const doing = new Doing(() => Promise.reject(new Error()), '1');
  await snoozes.set('1', chat, 65 * minute, doing);
  assert.equal(snoozes.back('1', chat), null);
  undoOf(doing)!();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(snoozes.back('1', chat), 4 * minute);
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
  assert.equal(wordOf(doing), 'Adiada: amanhã, 9:00');
  assert.equal(snoozes.until('1', chat), at);
  await snoozes.set('1', chat, null, doing);
  assert.equal(wordOf(doing), 'Conversa de volta');
  undoOf(doing)!();
  await Promise.resolve();
  assert.deepEqual(asked, [at, null, at]);
  await Promise.resolve();
  assert.equal(snoozes.until('1', chat), at);
  state.fails = true;
  await snoozes.set('1', chat, null, doing);
  assert.equal(snoozes.until('1', chat), at);
  assert.deepEqual(problemsOf(doing), [
    'Não deu para trazer de volta: Sem espaço.',
  ]);
});

test('they show as the person left them, in the list of every account', () => {
  const { snoozes } = setup([snooze(Date.now() + minute)]);
  const kept: unknown[] = [];
  const all = snoozes.of('1');
  assert.equal(all.unfolded(), false);
  snoozes.remember({
    snapshot: () => ({ awayOpen: true }) as PreferenceValues,
    set: async (change) => void kept.push(change),
  });
  assert.deepEqual([all.unfolded(), snoozes.of('2').unfolded()], [true, true]);
  let told = 0;
  all.subscribe(() => told++);
  snoozes.unfold(false);
  assert.deepEqual(
    [told, all.unfolded(), kept],
    [1, false, [{ awayOpen: false }]],
  );
  // Nothing is left to wait for.
  snoozes.receive({ type: 'accounts', accounts: [], muted: [], snoozed: [] });
});
