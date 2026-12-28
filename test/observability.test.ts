import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  configureObservability,
  OBS_LIMITS,
  Observability,
  obsAction,
  obsCode,
  queryObservability,
} from '../src/observability.js';
import { observeProcess } from '../src/observability-runtime.js';
import { runCli, tempDir } from './helpers.js';

process.umask(0o077);

async function cli(directory: string, ...args: string[]) {
  return (await runCli(directory, args)).result;
}

test('disabled observability does not create files or write records', (t) => {
  const dir = tempDir(t);
  const obs = new Observability(dir, 'cli');
  assert.equal(obs.enabled, false);
  obs.record('command', { action: 'status', ok: true, code: 'OK' });
  assert.equal(existsSync(join(dir, 'observability')), false);
  assert.equal(obs.status().configured, null);
  assert.equal(obs.status().degraded, false);
  assert.equal(obs.status().enabled, false);
});

test('configureObservability enables/disables privately and preserves session across toggles', (t) => {
  const dir = tempDir(t);
  configureObservability(dir, true);
  const cfgPath = join(dir, 'observability.json');
  assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
  const obs = new Observability(dir, 'runtime');
  assert.equal(obs.enabled, true);
  const firstSession = obs.status().session;
  assert.equal(typeof firstSession, 'string');
  assert.equal(obs.status().generation, 1);

  configureObservability(dir, false);
  obs.refresh();
  assert.equal(obs.enabled, false);
  assert.equal(obs.status().session, firstSession);
  assert.equal(obs.status().generation, 2);
});

test('record sanitizes fields, hashes opaque values, and queryObservability filters and paginates', (t) => {
  const dir = tempDir(t);
  configureObservability(dir, true);
  const obs = new Observability(dir, 'runtime');
  const tokenA = obs.opaque('resource', '12025550101@s.whatsapp.net');
  const tokenB = obs.opaque('resource', '12025550101@s.whatsapp.net');
  assert.equal(tokenA, tokenB);
  assert.ok(tokenA && !tokenA.includes('12025550101'));

  obs.record('execution', {
    action: 'send',
    ok: true,
    code: 'OK',
    resource: tokenA,
    attempt: 'sdk-returned',
    quoted: true,
    durationMs: 12.5,
    // Disallowed arbitrary field must be dropped.
    secretBody: 'PRIVATE_MESSAGE_BODY_NEVER_LOGGED',
  } as Record<string, string | number | boolean>);
  obs.record(
    'command',
    {
      action: 'status',
      ok: false,
      code: 'NOT_RUNNING',
      correlation: 'corr-1',
      parent: 'parent-1',
    },
    'cli',
  );

  const all = queryObservability(dir, {});
  assert.equal(all.records.length, 2);
  assert.equal(all.records[0]?.attempt, 'sdk-returned');
  assert.equal(all.records[0]?.quoted, true);
  assert.equal(all.records[1]?.parent, 'parent-1');
  assert.equal(all.matched, 2);
  assert.equal(all.truncated, false);
  assert.equal(all.nextCursor, null);
  assert.doesNotMatch(JSON.stringify(all), /PRIVATE_MESSAGE_BODY_NEVER_LOGGED/);

  const page1 = queryObservability(dir, { limit: 1 });
  assert.equal(page1.records.length, 1);
  assert.equal(page1.truncated, true);
  assert.equal(page1.nextCursor, '1');

  const page2 = queryObservability(dir, {
    limit: 1,
    cursor: page1.nextCursor!,
  });
  assert.equal(page2.records.length, 1);
  assert.equal(page2.truncated, false);

  // Each filter alone selects only the second record.
  for (const filter of [
    { origin: 'cli' },
    { action: 'status' },
    { code: 'NOT_RUNNING' },
    { correlation: 'corr-1' },
  ])
    assert.deepEqual(
      queryObservability(dir, filter).records.map((record) => record.origin),
      ['cli'],
      JSON.stringify(filter),
    );
});

test('maintain prunes expired segments older than retention window', (t) => {
  const dir = tempDir(t);
  configureObservability(dir, true);
  const obs = new Observability(dir, 'runtime');
  obs.record('lifecycle', { label: 'startup' });
  const oldFile = join(dir, 'observability', '2020-01-01-00.jsonl');
  writeFileSync(oldFile, '{"schema":1,"at":"2020-01-01T00:00:00.000Z"}\n', {
    mode: 0o600,
  });
  assert.equal(existsSync(oldFile), true);
  obs.maintain();
  assert.equal(existsSync(oldFile), false);
});

test('observeProcess starts/stops sampler on toggle and stays stopped after stop()', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dir = tempDir(t);
  const proc = observeProcess(new Observability(dir, 'runtime'));
  t.after(() => proc.stop());
  const samples = () => {
    t.mock.timers.tick(OBS_LIMITS.sampleMs);
    return queryObservability(dir, {}).matched;
  };
  assert.equal(samples(), 0);
  // status() reconciles on its own, so until a sample appears only the watcher can start it.
  // On macOS a new watcher misses changes for a moment, so the change is repeated.
  const deadline = Date.now() + 10_000;
  do {
    assert.ok(Date.now() < deadline, 'the watcher never started the sampler');
    configureObservability(dir, true);
    await delay(50);
  } while (samples() === 0);
  assert.equal(proc.status().samplerActive, true);
  configureObservability(dir, false);
  assert.equal(proc.status().samplerActive, false);

  configureObservability(dir, true);
  assert.equal(proc.status().samplerActive, true);
  const before = samples();
  proc.stop();
  assert.equal(samples(), before);
  assert.equal(proc.status().samplerActive, false);
});

test('obsAction and obsCode constrain arbitrary values to fixed allowlists', () => {
  assert.equal(obsAction('send'), 'send');
  assert.equal(obsAction('arbitrary-user-input'), 'unknown');
  assert.equal(obsCode('PRECONDITION_FAILED'), 'PRECONDITION_FAILED');
  assert.equal(obsCode('ECONNRESET'), 'UNKNOWN');
});

test('CLI observability enable, status, query and disable work end-to-end', async (t) => {
  const dir = tempDir(t);
  const enabled = await cli(dir, 'observability', 'enable');
  assert.equal(enabled.ok, true);
  assert.equal((enabled.data as Record<string, unknown>).enabled, true);

  const status = await cli(dir, 'status');
  assert.equal(status.ok, true);

  const queried = await cli(dir, 'observability', 'query', '--origin', 'cli');
  assert.equal(queried.ok, true);
  const records = (queried.data as { records: Record<string, unknown>[] })
    .records;
  assert.ok(records.some((r) => r.action === 'status'));

  const disabled = await cli(dir, 'observability', 'disable');
  assert.equal(disabled.ok, true);
  assert.equal((disabled.data as Record<string, unknown>).enabled, false);
});

test('an empty --from or --to is refused, never treated as no time filter', async (t) => {
  const dir = tempDir(t);
  for (const field of ['from', 'to'])
    assert.deepEqual(await cli(dir, 'observability', 'query', `--${field}=`), {
      ok: false,
      error: `Invalid --${field} ISO timestamp`,
      code: 'INVALID_ARGUMENT',
    });
});

test('segments keep rotating after number 99, with the newest rows queryable and pruned last', (t) => {
  t.mock.timers.enable({
    apis: ['Date'],
    now: Date.parse('2026-01-02T12:00:00Z'),
  });
  const dir = tempDir(t);
  configureObservability(dir, true);
  const obs = new Observability(dir, 'runtime');
  obs.record('lifecycle', { label: 'first' });
  const segments = join(dir, 'observability');
  const segment = (index: number) =>
    join(segments, `2026-01-02-${index}.jsonl`);
  // Fictional full segments, as a busy day leaves them.
  for (let index = 70; index <= 99; index++)
    writeFileSync(segment(index), '\n'.repeat(OBS_LIMITS.segment), {
      mode: 0o600,
    });
  const busy = new Observability(dir, 'runtime');
  const row = {
    ...Object.fromEntries(
      ['operation', 'correlation', 'parent', 'key', 'query', 'resource'].map(
        (field) => [field, 'x'.repeat(160)],
      ),
    ),
    code: 'TIMEOUT',
  };
  for (let count = 0; count < 300; count++) busy.record('execution', row);
  busy.record('lifecycle', { label: 'newest' });
  busy.maintain();
  assert.equal(busy.status().dropped, 0);
  for (const index of [100, 101])
    assert.ok(
      statSync(segment(index)).size <= OBS_LIMITS.segment,
      `segment ${index}`,
    );
  assert.equal(existsSync(segment(70)), false);
  assert.equal(queryObservability(dir, { code: 'TIMEOUT' }).matched, 300);
  const all = queryObservability(dir, { limit: 500 });
  assert.equal(all.records.at(-1)?.label, 'newest');
  assert.equal(all.records.length, 301);
});

test('an unsafe or malformed configuration is reported and never replaced', (t) => {
  const dir = tempDir(t);
  configureObservability(dir, true);
  const path = join(dir, 'observability.json');
  const original = readFileSync(path, 'utf8');
  const obs = new Observability(dir, 'runtime');
  const digest = obs.opaque('key', 'fictional');
  const refused = (expected: string) => {
    const status = obs.status();
    assert.equal(status.configured, null);
    assert.equal(status.enabled, false);
    assert.equal(status.degraded, true);
    assert.equal(status.captureCompleteness, 'partial');
    for (const enabled of [true, false])
      assert.throws(() => configureObservability(dir, enabled), {
        code: 'LOCAL_STATE',
        message: /was not replaced/,
      });
    assert.equal(readFileSync(path, 'utf8'), expected);
  };
  chmodSync(path, 0o644);
  refused(original);
  chmodSync(path, 0o600);
  for (const malformed of ['{"enabled":tr', '{"enabled":true}', 'null']) {
    writeFileSync(path, malformed);
    refused(malformed);
  }
  // Restoring the file restores capture with the same digests.
  writeFileSync(path, original);
  assert.equal(obs.status().degraded, false);
  assert.equal(obs.enabled, true);
  assert.equal(obs.opaque('key', 'fictional'), digest);
});
