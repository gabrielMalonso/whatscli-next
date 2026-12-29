import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PreferenceValues } from '../bridge.ts';
import { Preferences } from './preferences.ts';

const usual: PreferenceValues = {
  color: 'green',
  pattern: true,
  compact: false,
  notify: true,
  text: true,
  sound: true,
  groups: true,
  quiet: false,
  quietFrom: 20,
  quietTo: 7,
  microphone: '',
  reduceNoise: false,
  voiceRate: '1',
};

test('a choice shows at once, and is applied before anyone hears of it', async () => {
  const kept: PreferenceValues[] = [];
  const order: string[] = [];
  const preferences = new Preferences(
    usual,
    async (values) => kept.push(values),
    ({ color }) => order.push(color),
  );
  preferences.subscribe(() => order.push('heard'));
  const first = preferences.set({ color: 'pink' });
  assert.equal(preferences.snapshot().color, 'pink');
  await Promise.all([first, preferences.set({ sound: false })]);
  assert.deepEqual(order, ['green', 'pink', 'heard', 'pink', 'heard']);
  // Each one is kept whole, with what was chosen before.
  assert.deepEqual(kept, [
    { ...usual, color: 'pink' },
    { ...usual, color: 'pink', sound: false },
  ]);
});

test('what cannot be kept goes back to what was, and says so until the next choice', async () => {
  let full = false;
  const preferences = new Preferences(
    usual,
    () => (full ? Promise.reject(new Error()) : Promise.resolve()),
    () => {},
  );
  await preferences.set({ text: false });
  full = true;
  await preferences.set({ groups: false });
  assert.deepEqual(preferences.snapshot(), { ...usual, text: false });
  assert.ok(preferences.problem());
  full = false;
  await preferences.set({ groups: false });
  assert.deepEqual(preferences.snapshot(), {
    ...usual,
    text: false,
    groups: false,
  });
  assert.ok(!preferences.problem());
});
