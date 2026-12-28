import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from './helpers.js';

/** Runs the real script with a fictional home, whose queue says what it was given. */
function start(home: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const { stdout, status } = spawnSync(
    process.execPath,
    ['scripts/queue.ts', ...args],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, ...env } },
  );
  return { lines: stdout.trim().split('\n'), status };
}

test('a heavy command waits for its turn once, and never in CI, without a queue or for one test file', (t) => {
  const home = tempDir(t);
  const echo = 'echo ran';
  assert.deepEqual(start(home, ['verify', echo]).lines, ['ran']);

  const directory = join(home, '.config/whatscli-dev');
  mkdirSync(directory, { recursive: true });
  const queue = join(directory, 'queue');
  writeFileSync(queue, '#!/bin/sh\necho "turn $1"\nshift\nexec "$@"\n');
  assert.deepEqual(
    start(home, ['verify', echo]).lines,
    ['ran'],
    'not a program',
  );
  chmodSync(queue, 0o700);

  assert.deepEqual(start(home, ['verify', echo, 'two words']).lines, [
    'turn verify',
    'ran two words',
  ]);
  assert.deepEqual(start(home, ['e2e', echo]).lines, ['turn e2e', 'ran']);
  assert.deepEqual(start(home, ['verify', echo], { CI: 'true' }).lines, [
    'ran',
  ]);
  const file = 'dist/test/cli.test.js';
  assert.deepEqual(start(home, ['verify', '--suite', echo, file]).lines, [
    `ran ${file}`,
  ]);
  assert.deepEqual(start(home, ['verify', '--suite', echo]).lines, [
    'turn verify',
    'ran',
  ]);
  const nested = `${process.execPath} scripts/queue.ts e2e "${echo}"`;
  assert.deepEqual(start(home, ['verify', nested]).lines, [
    'turn verify',
    'ran',
  ]);
  assert.equal(start(home, ['verify', 'exit 3 #']).status, 3);
});
