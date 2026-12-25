import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { runCli, spawnDaemon } from './helpers.js';

process.umask(0o077);

test(
  'CLI stop waits for delayed SDK cleanup and writer release before reporting stopped',
  { timeout: 10000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'whatscli-stop-'));
    const { child, exited, diagnostics } = spawnDaemon(directory, 'daemon');
    const cli = async (...args: string[]) => {
      const { code, result } = await runCli(directory, args);
      assert.equal(code, 0);
      return result;
    };
    let stop: Promise<Record<string, unknown>> | undefined;
    let released = false;
    const release = () => {
      if (!released && child.connected) {
        child.send('release-cleanup');
        released = true;
      }
    };
    try {
      assert.deepEqual(
        await once(child, 'message', { signal: AbortSignal.timeout(5000) }),
        ['ready', undefined],
      );
      const initial = await cli('status');
      const cleaning = once(child, 'message', {
        signal: AbortSignal.timeout(5000),
      });
      let stopped = false;
      stop = cli('stop').then((result) => {
        stopped = true;
        return result;
      });
      assert.deepEqual(await cleaning, ['cleanup-started', undefined]);
      const status = await cli('status');
      assert.equal(
        status.running,
        true,
        'the control endpoint remains available during cleanup',
      );
      assert.equal(status.pid, initial.pid);
      assert.deepEqual(
        (status.recovery as { state: string }).state,
        'stopping',
      );
      assert.equal(stopped, false);
      const lock = new DatabaseSync(join(directory, 'writer-lock.sqlite'));
      try {
        assert.throws(() => lock.exec('BEGIN EXCLUSIVE'), /locked/);
      } finally {
        lock.close();
      }
      release();
      assert.equal((await stop).running, false);
      assert.equal(existsSync(join(directory, 'control.sock')), false);
      const reopened = new Store(directory);
      reopened.close();
      assert.equal((await cli('status')).running, false);
    } finally {
      release();
      if (!stop && child.connected) stop = cli('stop');
      await stop;
      const [code, signal] = await exited;
      assert.equal(code, 0, diagnostics());
      assert.equal(signal, null);
    }
  },
);
