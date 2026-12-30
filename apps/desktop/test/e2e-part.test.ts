import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inPart } from '../e2e/support/part.ts';

test('each scenario runs on exactly one machine, and without a part all of them run', () => {
  for (const machines of [1, 2, 8])
    for (let file = 0; file < 40; file++)
      for (let scenario = 0; scenario < 12; scenario++) {
        const on = Array.from({ length: machines }, (_, at) =>
          inPart(`${at + 1}/${machines}`, file, scenario),
        );
        assert.equal(on.filter(Boolean).length, 1);
        assert.equal(inPart(undefined, file, scenario), true);
      }
});

test('a part that does not exist fails, and does not leave every scenario out', () => {
  for (const part of ['0/8', '9/8', '8', 'x/8', '1/0'])
    assert.throws(() => inPart(part, 0, 0), /is not a part/);
  assert.throws(() => inPart('1/8', -1, 0), /is not a part/);
});
