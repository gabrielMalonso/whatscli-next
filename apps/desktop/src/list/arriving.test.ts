import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadCommand } from '../bridge.ts';
import { History } from './arriving.ts';

const start = 1_800_000_000_000;
const minute = 60_000;
type Data = { syncType: number | null; progress: number | null };

function setup(isNew: boolean) {
  const clock = { now: start };
  const events: { at: number; data: Data }[] = [];
  const asked: ReadCommand[] = [];
  const history = new History(clock.now, isNew);
  return {
    clock,
    asked,
    history,
    comes: (syncType: number | null, progress: number | null) =>
      events.push({ at: clock.now, data: { syncType, progress } }),
    read: async () => {
      const arriving = await history.read(
        '1',
        (_, command) => {
          asked.push(command);
          return Promise.resolve(structuredClone(events));
        },
        () => clock.now,
      );
      return arriving && arriving.percent;
    },
    isShown: async () =>
      (await history.read(
        '1',
        () => Promise.resolve(structuredClone(events)),
        () => clock.now,
      )) !== null,
  };
}

test('the percentage is that of WhatsApp, never goes back, and ends whole', async () => {
  const { history, comes, read, isShown, clock } = setup(true);
  assert.equal(await read(), null);
  assert.ok(await isShown());
  // The first chats say 100 of themselves alone, and what the person asked for is not of it.
  comes(0, 100);
  comes(6, 80);
  assert.equal(await read(), null);
  assert.ok(await isShown());
  comes(3, 40);
  comes(3, 25);
  assert.equal(await read(), 40);
  clock.now += minute;
  assert.ok(history.isOpen(clock.now));
  comes(3, 100);
  // Another part can come after the last one.
  comes(3, 90);
  assert.equal(await isShown(), false);
  assert.equal(history.isOpen(clock.now), false);
});

test('a history that stops coming does not stay on the screen', async () => {
  const { history, comes, isShown, clock } = setup(true);
  comes(3, 40);
  assert.ok(await isShown());
  clock.now += 2 * minute;
  assert.equal(await isShown(), false);
  assert.equal(history.isOpen(clock.now), false);
  // The connection came back, and the rest with it.
  history.reached(clock.now);
  assert.ok(history.isOpen(clock.now));
  assert.equal(await isShown(), false);
  comes(3, 60);
  assert.ok(await isShown());
});

test('an account from before shows nothing, unless its history still comes', async () => {
  const old = setup(false);
  assert.equal(await old.isShown(), false);
  old.comes(3, 70);
  old.clock.now += 60 * minute;
  assert.equal(await old.isShown(), false);
  const cut = setup(false);
  cut.comes(3, 70);
  cut.clock.now += minute;
  assert.equal(await cut.read(), 70);
  assert.deepEqual(cut.asked, [
    { command: 'events', after: 0, tail: 20, kind: 'history-chunk' },
  ]);
});
