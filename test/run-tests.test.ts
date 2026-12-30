import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { tempDir } from './helpers.js';

/** Start the real test script on one fictional test file that leaves a directory behind. */
function start(
  t: TestContext,
  ending: string,
  limitMs?: number,
  chosen = true,
) {
  const root = tempDir(t);
  const temporary = join(root, 'tmp');
  mkdirSync(join(temporary, 'neighbor'), { recursive: true });
  const file = join(root, 'fictional.test.js');
  writeFileSync(
    file,
    `import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
test('fictional', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'leak-'));
  writeFileSync(join(directory, 'data'), 'fictional');
  console.log('created ' + directory);
  ${ending}
});
`,
  );
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: temporary };
  if (!chosen) delete env.TMPDIR;
  if (limitMs) env.TEST_RUN_LIMIT_MS = String(limitMs);
  // Otherwise Node skips a test runner started inside a test.
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(
    process.execPath,
    [resolve('dist/scripts/run-tests.js'), file],
    { env, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += String(chunk)));
  return {
    child,
    temporary,
    closed: once(child, 'close', { signal: AbortSignal.timeout(14000) }),
    left: () => readdirSync(temporary),
    output: () => output,
  };
}

// On macOS the private directory is always in /tmp, not in TMPDIR.
const skip = process.platform === 'darwin';

test(
  'the test script removes what tests leave behind, and only that, and keeps the exit code',
  { skip },
  async (t) => {
    for (const [ending, expected] of [
      ['', 0],
      ["throw new Error('fictional failure');", 1],
    ] as const) {
      const run = start(t, ending);
      const [code] = await run.closed;
      assert.match(run.output(), /created .*\/wt-\w+\/leak-/);
      assert.equal(code, expected);
      assert.deepEqual(run.left(), ['neighbor']);
    }
  },
);

test(
  'an interrupted test script still cleans up and fails',
  { skip },
  async (t) => {
    const run = start(
      t,
      'await new Promise((done) => setTimeout(done, 10000));',
    );
    const started = () =>
      readdirSync(run.temporary, { recursive: true }).some((path) =>
        String(path).endsWith('data'),
      );
    for (let attempt = 0; attempt < 200 && !started(); attempt++)
      await delay(30);
    assert.ok(started());
    run.child.kill('SIGTERM');
    const [code] = await run.closed;
    assert.notEqual(code, 0);
    assert.deepEqual(run.left(), ['neighbor']);
  },
);

test('a test run that never ends is stopped and fails', async (t) => {
  const run = start(
    t,
    'await new Promise((done) => setTimeout(done, 60000));',
    1500,
  );
  const [code] = await run.closed;
  assert.notEqual(code, 0);
});

test(
  'what a killed run left on the memory disk is removed, and nothing else',
  { skip: !existsSync('/dev/shm') },
  async (t) => {
    const [old, live, open, other] = ['wtest-', 'wtest-', 'wtest-', 'wt-'].map(
      (name) => {
        const directory = mkdtempSync(join('/dev/shm', name));
        t.after(() => rmSync(directory, { recursive: true, force: true }));
        writeFileSync(join(directory, 'data'), 'fictional');
        return directory;
      },
    ) as [string, string, string, string];
    chmodSync(open, 0o755);
    const before = Date.now() / 1000 - 2 * 3600;
    for (const directory of [old, open, other])
      utimesSync(directory, before, before);
    const [code] = await start(t, '', 60_000, false).closed;
    assert.equal(code, 0);
    assert.deepEqual([old, live, open, other].map(existsSync), [
      false,
      true,
      true,
      true,
    ]);
  },
);
