import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refusals } from './refusals.ts';

test('no refusal names the runtime to the person', () => {
  assert.deepEqual(
    Object.values(refusals).filter((words) => /runtime/i.test(words)),
    [],
  );
});
