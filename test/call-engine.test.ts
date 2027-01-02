import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createCallEngine } from '../src/call-engine.js';
import { errorResponse } from '../src/errors.js';
import { callPair, callSocket, hear, speak } from './call-loopback.js';

/** Nothing finds a module whose name ends so, as in a computer that it was not made for. */
function without(t: TestContext, end: string): void {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.endsWith(end)) throw new Error(`No ${end}`);
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
}

for (const [what, file] of [
  ['native file', 'node-datachannel'],
  ['WebAssembly', 'baileys_voip.js'],
] as const)
  test(`without its ${what}, calls are refused for a reason that a client reads`, async (t) => {
    without(t, file);
    const { sock, hasHandler } = callSocket('0101');
    await assert.rejects(
      createCallEngine(sock, { beforeOffer: () => {} }),
      (error) => {
        assert.deepEqual(errorResponse(error), {
          ok: false,
          error: 'Calls are unavailable here: their engine did not load',
          code: 'PRECONDITION_FAILED',
          details: { reason: 'calls-unavailable' },
        });
        return true;
      },
    );
    // The SDK confirms the calls by itself, as before.
    assert.equal(hasHandler(), false);
  });

test('two engines call each other, and each hears the tone of the other', async (t) => {
  const pair = await callPair(createCallEngine);
  t.after(() => pair.close());
  const [out, back] = await pair.connect();
  t.after(speak(out, 440));
  t.after(speak(back, 1000));
  assert.deepEqual(await Promise.all([hear(back), hear(out)]), [440, 1000]);
  assert.deepEqual(pair.errors, []);
});
