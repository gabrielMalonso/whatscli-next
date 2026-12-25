import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { stampBuild } from '../scripts/stamp-build.js';
import { tempDir } from './helpers.js';

const runFile = promisify(execFile);
process.umask(0o077);
mkdirSync('.tmp', { recursive: true });
const fixture = () => mkdtempSync(resolve('.tmp/build-'));

test('build fingerprint covers emitted JS deterministically without maps, timestamps or Git metadata', () => {
  const directory = fixture();
  const runtime = 'const fingerprint = /* @build-fingerprint */ null;\n';
  writeFileSync(join(directory, 'runtime.js'), runtime);
  writeFileSync(join(directory, 'other.js'), 'export const example = 1;\n');
  const first = stampBuild(directory);
  assert.match(first, /^sha256:[a-f0-9]{64}$/);
  assert.equal(
    stampBuild(directory),
    first,
    'restamping normalizes the embedded fingerprint',
  );
  writeFileSync(join(directory, 'runtime.js.map'), 'fictional source map');
  writeFileSync(join(directory, '.git'), 'fictional unrelated metadata');
  assert.equal(stampBuild(directory), first);
  appendFileSync(join(directory, 'other.js'), '// Changed emitted code\n');
  assert.notEqual(stampBuild(directory), first);
  writeFileSync(join(directory, 'runtime.js'), 'no build marker');
  assert.throws(
    () => stampBuild(directory),
    /one runtime build fingerprint marker/,
  );
});

test('build scripts started through a symlinked path still run instead of exiting 0', (t) => {
  // A copy, so that stamping cannot touch the build under test.
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync('dist/scripts', join(root, 'dist/scripts'), { recursive: true });
  cpSync('dist/src', join(root, 'dist/src'), { recursive: true });
  const link = join(tempDir(t), 'link');
  symlinkSync(root, link);
  const run = (script: string, ...args: string[]) =>
    spawnSync(process.execPath, [join(link, 'dist/scripts', script), ...args], {
      encoding: 'utf8',
      timeout: 15000,
    });
  assert.match(run('stamp-build.js').stdout, /^Build fingerprint: sha256:/);
  const verify = run('verify-build.js', root);
  assert.match(verify.stderr, /Cannot read tsconfig\.json/);
  assert.equal(verify.status, 1);
  const baileys = run('baileys.js', 'fictional-command');
  assert.match(baileys.stderr, /^Expected verify, update/);
  assert.equal(baileys.status, 1);
});

test(
  'offline daemon retains build A across source/build/client B and reports B only after normal restart',
  { timeout: 30000 },
  async (t) => {
    // A source archive: no .git, no preexisting dist or sidecar, only public source/config.
    const root = fixture();
    cpSync('src', join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        extends: resolve('tsconfig.json'),
        include: ['src/**/*.ts'],
        compilerOptions: { outDir: 'dist' },
      }),
    );
    const compile = () =>
      runFile(process.execPath, [
        resolve('node_modules/typescript/bin/tsc'),
        '-p',
        join(root, 'tsconfig.json'),
      ]);
    await compile();
    const output = join(root, 'dist');
    const cliPath = join(output, 'cli.js');
    const directory = mkdtempSync(join(tmpdir(), 'whatscli-build-'));
    const cli = async (...args: string[]): Promise<Record<string, unknown>> => {
      const { stdout } = await runFile(
        process.execPath,
        [cliPath, '--data-dir', directory, ...args],
        { timeout: 12000 },
      );
      return JSON.parse(stdout) as Record<string, unknown>;
    };
    const build = (status: Record<string, unknown>): unknown => {
      assert.ok(
        status.data &&
          typeof status.data === 'object' &&
          'build' in status.data,
      );
      return status.data.build;
    };
    const launch = async () => {
      const child = spawn(
        process.execPath,
        [join(output, 'daemon.js'), '--offline', '--data-dir', directory],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let diagnostics = '';
      child.stderr.on('data', (chunk) => {
        diagnostics += String(chunk);
      });
      const exited = once(child, 'exit');
      const stop = async () => {
        await cli('stop');
        const [code, signal] = await exited;
        assert.equal(code, 0, diagnostics);
        assert.equal(signal, null);
      };
      t.after(stop);
      for (let attempt = 0; attempt < 100; attempt++) {
        const status = await cli('status');
        if (status.running === true) {
          assert.equal(
            status.pid,
            child.pid,
            'only our own offline child may answer',
          );
          return { status, stop };
        }
        assert.equal(child.exitCode, null, diagnostics);
        await delay(30);
      }
      throw new Error('Fictional daemon did not become ready');
    };

    const absent = await cli('status');
    assert.equal(absent.running, false);
    assert.doesNotMatch(JSON.stringify(absent), /"build":/);
    const unstamped = await launch();
    assert.deepEqual(
      build(unstamped.status),
      { fingerprint: null },
      'plain tsc never reuses a stale stamp',
    );
    await unstamped.stop();

    const fingerprintA = stampBuild(output);
    const a = await launch();
    assert.deepEqual(build(a.status), { fingerprint: fingerprintA });
    appendFileSync(
      join(root, 'src/runtime.ts'),
      '\n// Fictional modified source B\n',
    );
    await compile();
    const fingerprintB = stampBuild(output);
    assert.notEqual(fingerprintB, fingerprintA);
    const status = await cli('status');
    assert.equal(status.pid, a.status.pid);
    assert.deepEqual(build(status), { fingerprint: fingerprintA });
    assert.equal('recovery' in status, false);
    assert.deepEqual(status.receiveContinuity, a.status.receiveContinuity);
    const existing = await cli('start', '--offline');
    assert.equal(existing.alreadyRunning, true);
    assert.equal(existing.pid, a.status.pid);
    assert.deepEqual(build(existing), { fingerprint: fingerprintA });
    assert.equal(
      JSON.stringify(await cli('chats')).includes(fingerprintA),
      false,
    );
    await a.stop();
    const b = await launch();
    assert.notEqual(b.status.pid, a.status.pid);
    assert.deepEqual(build(b.status), { fingerprint: fingerprintB });
    await b.stop();
    assert.equal((await cli('status')).running, false);

    const probe = spawnSync(
      process.execPath,
      [
        join(output, 'probe.js'),
        '--data-dir',
        mkdtempSync(join(tmpdir(), 'whatscli-build-probe-')),
      ],
      {
        // Probe defaults offline and closes normally at EOF; it never receives --connect.
        input: '{"id":"fictional-build","command":"status"}\n',
        encoding: 'utf8',
        timeout: 10000,
      },
    );
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(
      build(JSON.parse(probe.stdout) as Record<string, unknown>),
      { fingerprint: fingerprintB },
    );
  },
);
