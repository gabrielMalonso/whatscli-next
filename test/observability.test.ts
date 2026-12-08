import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import {
  configureObservability,
  Observability,
  obsAction,
  obsCode,
  queryObservability,
} from '../src/observability.js';
import { observeProcess } from '../src/observability-runtime.js';

process.umask(0o077);
const runFile = promisify(execFile);

function tempDir(t: test.TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'whatscli-obs-'));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function cli(directory: string, ...args: string[]) {
  try {
    const { stdout } = await runFile(
      process.execPath,
      ['dist/src/cli.js', '--data-dir', directory, ...args],
      { timeout: 15000 },
    );
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch (error) {
    if (error && typeof error === 'object' && 'stdout' in error)
      return JSON.parse(String(error.stdout)) as Record<string, unknown>;
    throw error;
  }
}

test('disabled observability does not create files or write records', (t) => {
  const dir = tempDir(t);
  const obs = new Observability(dir, 'cli');
  assert.equal(obs.enabled, false);
  obs.record('command', { action: 'status', ok: true, code: 'OK' });
  assert.equal(existsSync(join(dir, 'observability')), false);
  assert.equal(obs.status().configured, null);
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
    },
    'cli',
  );

  const all = queryObservability(dir, {});
  assert.equal(all.records.length, 2);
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

  const filtered = queryObservability(dir, {
    origin: 'cli',
    action: 'status',
    code: 'NOT_RUNNING',
    correlation: 'corr-1',
  });
  assert.equal(filtered.records.length, 1);
  assert.equal(filtered.records[0]?.origin, 'cli');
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

test('observeProcess starts/stops sampler on toggle and cleans up watcher', (t) => {
  const dir = tempDir(t);
  const obs = new Observability(dir, 'runtime');
  const proc = observeProcess(obs);
  t.after(() => proc.stop());
  assert.equal(proc.status().samplerActive, false);
  configureObservability(dir, true);
  assert.equal(proc.status().samplerActive, true);
  configureObservability(dir, false);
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
