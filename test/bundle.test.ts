import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  bundle,
  insideOf,
  licenseNotices,
  unlicensedCrates,
} from '../scripts/bundle.js';
import type * as engine from '../src/call-engine.js';
import { callPair, callSocket, hear, speak } from './call-loopback.js';
import { stored, tempDir, temporary } from './helpers.js';

const runFile = promisify(execFile);
type Json = Record<string, unknown>;

/** From a copy of the bundle, and not from `dist`. */
async function engineOf(directory: string) {
  const file = pathToFileURL(join(directory, 'call-engine.js')).href;
  return ((await import(file)) as typeof engine).createCallEngine;
}

test('a copy of the bundle alone starts, answers and stops, offline', async (t) => {
  const built = tempDir(t);
  const packages = await bundle(built);
  const names = readdirSync(built, { recursive: true, encoding: 'utf8' });
  assert.deepEqual(names.sort(), [
    'THIRD_PARTY_LICENSES.txt',
    'call-engine.js',
    'calls',
    'calls.js',
    'calls/baileys_voip_bg.wasm',
    'calls/node_datachannel.node',
    'cli.js',
    'daemon.js',
    'diagnostics.js',
    'package.json',
    'rolldown-runtime.js',
    'sdk.js',
    'wasm',
    'wasm/nosimd.wasm',
    'wasm/simd.wasm',
  ]);
  // One character out of ASCII would double what V8 keeps of the source, in every runtime.
  const scripts = names.filter((name) => name.endsWith('.js'));
  for (const name of scripts)
    assert.doesNotMatch(
      readFileSync(join(built, name), 'utf8'),
      /[^\0-\x7f]/,
      name,
    );
  const notices = readFileSync(join(built, 'THIRD_PARTY_LICENSES.txt'), 'utf8');
  for (const { name, version } of packages)
    assert.ok(notices.includes(`\n${name} ${version} (`), name);
  // The SDK, the crates of its WebAssembly, what Rust adds to them, and one package that only the CLI's own code uses.
  for (const name of [
    'baileys 7',
    'baileys-core',
    'wacore-libsignal',
    'dlmalloc 0',
    'qrcode',
    // The engine of calls, a crate of its own, and what is compiled into its native file.
    'baileys-voip 0',
    'opus1 0',
    'https://github.com/murat-dogan/node-datachannel/tree/',
    'usrsctp',
  ])
    assert.ok(notices.includes(name), name);

  // Nothing of calls comes before it is asked for: who runs the daemon pays nothing for it.
  for (const name of ['cli.js', 'daemon.js', 'diagnostics.js', 'sdk.js'])
    assert.doesNotMatch(
      readFileSync(join(built, name), 'utf8'),
      /"\.\/calls\.js"|node_datachannel/,
      name,
    );

  const home = temporary();
  const copy = join(home, 'app');
  cpSync(built, copy, { recursive: true });
  // Without its native file, all but calls is as always.
  rmSync(join(copy, 'calls/node_datachannel.node'));
  const broken = await engineOf(copy);
  await assert.rejects(
    broken(callSocket('0101').sock, { beforeOffer: () => {} }),
    {
      code: 'PRECONDITION_FAILED',
      details: { reason: 'calls-unavailable' },
    },
  );
  for (let above = copy; above !== dirname(above); above = dirname(above))
    assert.equal(existsSync(join(above, 'node_modules')), false, above);
  for (const name of scripts)
    assert.equal(
      readFileSync(join(copy, name), 'utf8').includes(process.cwd()),
      false,
      `${name} knows where it was built`,
    );

  const data = temporary();
  stored(data, (store) =>
    store.observeChat({
      id: '12025550101@s.whatsapp.net',
      name: 'Example contact',
      unreadCount: 0,
    }),
  );
  const cli = async (...args: string[]): Promise<Json> => {
    const { stdout } = await runFile(
      process.execPath,
      [join(copy, 'cli.js'), '--data-dir', data, ...args],
      // Nothing of this shell, such as NODE_PATH, helps it find a module.
      { cwd: copy, env: { HOME: home }, timeout: 20_000 },
    );
    return JSON.parse(stdout) as Json;
  };
  t.after(() => cli('stop'));
  const started = await cli('start', '--offline');
  assert.equal(started.running, true);
  const status = await cli('status');
  assert.equal(status.pid, started.pid);
  const [stamp] = /"sha256:[a-f0-9]{64}"/.exec(
    readFileSync('dist/src/runtime.js', 'utf8'),
  )!;
  assert.deepEqual((status.data as Json).build, {
    fingerprint: JSON.parse(stamp),
  });
  const chats = await cli('chats');
  assert.match(JSON.stringify(chats), /Example contact/);
  assert.equal((await cli('stop')).ok, true);
  assert.equal((await cli('status')).running, false);
  assert.match(
    readFileSync(join(data, 'daemon.log'), 'utf8'),
    /"event":"shutdown-complete","reason":"stop-command"/,
  );
});

test('the engine of calls in the bundle alone carries sound, and dials with its native file', async (t) => {
  const built = tempDir(t);
  await bundle(built);
  const create = await engineOf(built);
  const pair = await callPair(create);
  t.after(() => pair.close());
  const [out, back] = await pair.connect();
  t.after(speak(out, 440));
  assert.equal(await hear(back), 440);

  const fixture = 'dist/test/fixtures/call-dial.js';
  const { stdout } = await runFile(process.execPath, [fixture, built]);
  assert.equal(stdout, 'asked\n');
});

test('notices of another version of a package stop the bundle', () => {
  const file = 'node-datachannel-licenses.txt';
  const { version } = JSON.parse(
    readFileSync('node_modules/node-datachannel/package.json', 'utf8'),
  ) as { version: string };
  const name = 'node-datachannel';
  assert.match(insideOf(name, file, [{ name, version }]), /OpenSSL/);
  assert.throws(
    () => insideOf(name, file, [{ name, version: '99.0.0' }]),
    /is not of node-datachannel 99\.0\.0/,
  );
});

test('a bundled package without a license stops the bundle', (t) => {
  const directory = tempDir(t);
  const example = { directory, name: 'example', version: '1.0.0' };
  const manifest = (more: Json) =>
    writeFileSync(
      join(directory, 'package.json'),
      JSON.stringify({ name: 'example', version: '1.0.0', ...more }),
    );
  manifest({ license: 'MIT' });
  assert.throws(
    () => licenseNotices([example]),
    /example 1\.0\.0 has no license/,
  );
  writeFileSync(join(directory, 'LICENSE'), 'Fictional license');
  writeFileSync(join(directory, 'NOTICE'), 'Fictional notice');
  assert.match(
    licenseNotices([example]),
    /example 1\.0\.0 \(MIT\)\n=+\n\nFictional license\n\nFictional notice\n$/,
  );
  manifest({});
  assert.throws(
    () => licenseNotices([example]),
    /example 1\.0\.0 has no license/,
  );
});

test('a crate that the WebAssembly names and the notices do not is found', () => {
  const wasm = Buffer.from(
    '\0/src/example-1.0.0/src/lib.rs\0/deps/other-crate-0.2.1/src/a.rs\0',
  );
  const notices = '| example | 1.0.0 | MIT |\n\n## example 1.0.0\n';
  assert.deepEqual(unlicensedCrates(wasm, notices), ['other-crate']);
  assert.deepEqual(
    unlicensedCrates(wasm, `${notices}\n## another 1.0.0, other-crate 0.2.1`),
    [],
  );
});
