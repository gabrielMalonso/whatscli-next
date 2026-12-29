import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PreferenceValues } from '../bridge.ts';
import { withUsed } from './used.ts';

const values = {
  emojiUsed: ['😂', '🎉'],
  emojiReacted: ['👍'],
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
