import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PreferenceValues } from '../bridge.ts';
import { ownOf, withOwn, withUsed } from './used.ts';

const values = {
  emojiUsed: ['😂', '🎉'],
  emojiReacted: ['👍'],
  emojiOwn: ['✅', '❌'],
  emojiTones: { '👋': '2' },
} as unknown as PreferenceValues;

test('the last one used comes first, once, in its own list', () => {
  assert.deepEqual(withUsed(values, 'emojiUsed', '🎉'), {
    emojiUsed: ['🎉', '😂'],
  });
  assert.deepEqual(withUsed(values, 'emojiReacted', '🔥'), {
    emojiReacted: ['🔥', '👍'],
  });
  const many = Array.from({ length: 24 }, (_, at) => String(at));
  const { emojiUsed } = withUsed(
    { ...values, emojiUsed: many },
    'emojiUsed',
    '🔥',
  );
  assert.deepEqual(emojiUsed, ['🔥', ...many.slice(0, 23)]);
});

test('a skin is kept for its emoji alone, until the one without a skin is chosen', () => {
  const of = '👍';
  const kept = withUsed(values, 'emojiUsed', '👍🏽', { of, tones: '3' });
  assert.deepEqual(kept.emojiTones, { '👋': '2', [of]: '3' });
  assert.deepEqual(kept.emojiUsed, ['👍🏽', '😂', '🎉']);
  const { emojiTones } = withUsed({ ...values, ...kept }, 'emojiUsed', of, {
    of,
    tones: '',
  });
  assert.deepEqual(emojiTones, { '👋': '2' });
});

test('one put in the menu of a message keeps its skin, and is not one of late', () => {
  const skin = { of: '👍', tones: '3' };
  assert.deepEqual(withUsed(values, 'emojiReacted', '👍🏽', skin, false), {
    emojiTones: { '👋': '2', '👍': '3' },
  });
});

test('one is put in its place, and none is in the row twice', () => {
  const own = ['✅', '❌', '❤️'];
  assert.deepEqual(withOwn(own, 3, '⏳'), [...own, '⏳']);
  assert.deepEqual(withOwn(own, 1, '⏳'), ['✅', '⏳', '❤️']);
  assert.deepEqual(withOwn([], 0, '⏳'), ['⏳']);
  // One that is there already changes places, or stays, however it is written.
  assert.deepEqual(withOwn(own, 0, '❤'), ['❤', '❌', '✅']);
  assert.deepEqual(withOwn(own, 0, '✅'), own);
  assert.deepEqual(withOwn(own, 3, '❌'), own);
});

test('what is no emoji in the file is not drawn, and the others are', () => {
  const good = ['✅', '👍🏽', '👨‍👩‍👧', '🇧🇷', '1️⃣', 'ℹ️', '©️'];
  const emojiOwn = ['a', '5', ...good, 'feito ✅', '-', ' '];
  assert.deepEqual(ownOf({ ...values, emojiOwn }), good);
});
