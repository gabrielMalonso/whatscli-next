import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sends } from './typing.ts';

const keys = ['', 'shift', 'alt', 'ctrl', 'meta'] as const;
const sending = (enterSends: boolean, onMac: boolean) =>
  keys.filter((held) =>
    sends(
      {
        key: 'Enter',
        shiftKey: held === 'shift',
        altKey: held === 'alt',
        ctrlKey: held === 'ctrl',
        metaKey: held === 'meta',
      },
      enterSends,
      onMac,
    ),
  );

test('one key sends: Enter, or Enter with the command key when Enter breaks the line', () => {
  assert.deepEqual(sending(true, true), ['']);
  assert.deepEqual(sending(true, false), ['']);
  assert.deepEqual(sending(false, true), ['meta']);
  assert.deepEqual(sending(false, false), ['ctrl']);
});
