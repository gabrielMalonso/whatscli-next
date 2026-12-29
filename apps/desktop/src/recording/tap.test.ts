import assert from 'node:assert/strict';
import { test } from 'node:test';

type Hold = {
  port: { said: unknown[]; onmessage: () => void };
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
};

/** The worklet, outside a browser. */
async function make(): Promise<Hold> {
  const known = new Map<string, new () => Hold>();
  Object.assign(globalThis, {
    sampleRate: 48_000,
    AudioWorkletProcessor: class {
      port = {
        said: [] as unknown[],
        postMessage(text: unknown) {
          this.said.push(text);
        },
      };
    },
    registerProcessor: (name: string, one: new () => Hold) =>
      known.set(name, one),
  });
  await import(`./tap.js?${Math.random()}`);
  return new (known.get('hold')!)();
}
/** Gives it one block of a sound, and what comes out. Without one, nothing is connected. */
const through = (hold: Hold, sound?: number): number => {
  const out = new Float32Array(128);
  hold.process([sound === undefined ? [] : [out.slice().fill(sound)]], [[out]]);
  return out[0]!;
};

test('the sound waits for somewhere to go, and then comes whole and in order', async () => {
  const hold = await make();
  assert.deepEqual(
    [1, 2, 3].map((sound) => through(hold, sound)),
    [0, 0, 0],
  );
  hold.port.onmessage();
  assert.deepEqual(hold.port.said, ['sound', (3 * 128) / 48_000]);
  // Silence in the middle of it counts, and the end comes after the microphone went.
  assert.deepEqual(
    [4, 0, 5, undefined, undefined, undefined, undefined].map((sound) =>
      through(hold, sound),
    ),
    [1, 2, 3, 4, 0, 5, 0],
  );
});

test('the zeros of a microphone that does not listen yet are no sound, but those of a muted one are', async () => {
  const hold = await make();
  hold.port.onmessage();
  for (let at = 0; at < 100; at++) through(hold, 0);
  assert.deepEqual(hold.port.said, [0]);
  assert.equal(through(hold, 1), 1);
  assert.deepEqual(hold.port.said, [0, 'sound']);
  const muted = await make();
  for (let at = 0; at < (3 * 48_000) / 128; at++) through(muted, 0);
  assert.deepEqual(muted.port.said, []);
  through(muted, 0);
  assert.deepEqual(muted.port.said, ['sound']);
});
