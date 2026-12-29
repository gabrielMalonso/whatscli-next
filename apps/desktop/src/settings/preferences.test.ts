import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccountView } from '../accounts.ts';
import type { PreferenceValues } from '../bridge.ts';
import { colorOf, Preferences } from './preferences.ts';

const usual: PreferenceValues = {
  color: 'green',
  theme: 'dark',
  background: 'black',
  colors: {},
  pattern: true,
  compact: false,
  pace: 'natural',
  zoom: 100,
  notify: true,
  text: true,
  sound: true,
  groups: true,
  soundSent: false,
  quiet: false,
  quietFrom: 20,
  quietTo: 7,
  microphone: '',
  reduceNoise: false,
  speakers: false,
  voiceRate: '1',
  enterSends: true,
  spelling: true,
  smileys: true,
  photoQuality: 'standard',
  emojiUsed: [],
  emojiReacted: [],
  emojiOwn: [],
  emojiTones: {},
  agentsSeen: {},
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

test('an account has its own color, or that of the app without a choice or without others', () => {
  const [first, second] = ['12025550100', '12025550150'].map(
    (account): AccountView => ({
      account,
      name: 'Exemplo',
      host: null,
      next: null,
      keepRunning: false,
      outside: false,
      addedHere: false,
      status: 'connected',
      online: true,
      reason: null,
      command: null,
      unread: null,
      readReceipts: null,
    }),
  );
  const values: PreferenceValues = {
    ...usual,
    colors: { '12025550100': 'orange', '12025550199': 'pink' },
  };
  assert.equal(colorOf(values, [first!, second!], first!), 'orange');
  assert.equal(colorOf(values, [first!, second!], second!), 'green');
  assert.equal(colorOf(values, [first!], first!), 'green');
});
