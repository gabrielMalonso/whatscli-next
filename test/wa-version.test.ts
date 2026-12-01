import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONNECTION_CONFIG } from 'baileys';
import {
  liveWaVersion,
  parseVersion,
  sameVersion,
  validVersion,
  versionResolver,
} from '../src/wa-version.js';
import { CommandError } from '../src/errors.js';

/** Replace the global fetch the SDK lookup uses; never reaches the network. */
async function withFetch<T>(
  stub: typeof fetch,
  run: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

const bundled = {
  version: [...DEFAULT_CONNECTION_CONFIG.version],
  source: 'bundled',
};

test('the live lookup reads the WhatsApp Web client revision', async () => {
  let url: string | undefined;
  const result = await withFetch(
    (async (input: string | URL | Request, init?: RequestInit) => {
      url = String(input);
      assert.ok(init?.signal, 'the lookup is bounded by a timeout');
      return new Response(
        'self.x={\\"client_revision\\":1056685290,\\"y\\":1}',
      );
    }) as typeof fetch,
    liveWaVersion,
  );
  assert.equal(url, 'https://web.whatsapp.com/sw.js');
  assert.deepEqual(result, { version: [2, 3000, 1056685290], source: 'live' });
});

test('network errors, HTTP errors and unparseable pages fall back to the bundled constant', async () => {
  const stubs = [
    async () => {
      throw new Error('PRIVATE_NETWORK_ERROR');
    },
    async () => new Response('blocked', { status: 403 }),
    async () => new Response('no revision here'),
  ];
  for (const stub of stubs)
    assert.deepEqual(
      await withFetch(stub as unknown as typeof fetch, liveWaVersion),
      bundled,
    );
});

test('version helpers reject malformed versions and compare exactly', () => {
  assert.ok(validVersion([2, 3000, 1]));
  for (const bad of [[2, 3000], [2, 3000, 0], [2, 3000, 1.5], '2.3000.1', null])
    assert.equal(validVersion(bad), false);
  assert.ok(sameVersion([2, 3000, 1], [2, 3000, 1]));
  assert.equal(sameVersion([2, 3000, 1], [2, 3000, 2]), false);
  assert.equal(sameVersion(undefined, [2, 3000, 1]), false);
});

test('WHATSCLI_WA_VERSION pins the announced version without any lookup', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('pinned versions must not fetch');
  }) as typeof fetch;
  try {
    const resolve = versionResolver({
      WHATSCLI_WA_VERSION: '2.3000.1054953954',
    });
    assert.deepEqual(await resolve(), {
      version: [2, 3000, 1054953954],
      source: 'pinned',
    });
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(versionResolver({}), liveWaVersion);
  assert.equal(versionResolver({ WHATSCLI_WA_VERSION: '' }), liveWaVersion);
});

test('an unparseable WHATSCLI_WA_VERSION is a configuration error', () => {
  for (const bad of [
    '2.3000',
    '2.3000.x',
    ' 2.3000.1',
    '2.3000.0',
    '2.3000.1.4',
  ])
    assert.throws(
      () => versionResolver({ WHATSCLI_WA_VERSION: bad }),
      (error) =>
        error instanceof CommandError && error.code === 'INVALID_ARGUMENT',
    );
  assert.deepEqual(parseVersion('2.3000.1056491763'), [2, 3000, 1056491763]);
});
