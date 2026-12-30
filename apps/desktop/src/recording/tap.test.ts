import assert from 'node:assert/strict';
import { test } from 'node:test';

type Worklet = {
  port: { said: unknown[]; onmessage: (event: { data: unknown }) => void };
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
};

/** The worklet, outside a browser. */
async function make(name = 'hold'): Promise<Worklet> {
  const known = new Map<string, new () => Worklet>();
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
    registerProcessor: (name: string, one: new () => Worklet) =>
      known.set(name, one),
  });
  await import(`./tap.js?${Math.random()}`);
  return new (known.get(name)!)();
}
/** Gives it one block of a sound, and what comes out. Without one, nothing is connected. */
const through = (hold: Worklet, sound?: number): number => {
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
  hold.port.onmessage({ data: 'go' });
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
  hold.port.onmessage({ data: 'go' });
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

test('the end of the sound is handed over too, also when it fills no block, and no silence after it', async () => {
  const tap = await make('tap');
  const at = (time: number) => Object.assign(globalThis, { currentTime: time });
  at(1);
  for (let count = 0; count < 5; count++) through(tap, 1);
  tap.port.onmessage({ data: 2 });
  // A silence before then is one of the voice, and what is still on its way after it counts.
  through(tap, 0);
  at(2);
  for (let count = 0; count < 5; count++) through(tap, 1);
  assert.equal(tap.port.said.length, 1);
  for (let count = 0; count < 20; count++) through(tap, 0);
  const [first, second, end, ...more] = tap.port.said as Float32Array[];
  assert.deepEqual(
    [first, second].map((block) => block!.reduce((sum, one) => sum + one, 0)),
    [832, 448],
  );
  assert.deepEqual([second!.length, end, more], [960, null, []]);
  // Silence in the middle of the voice stays, and so does that of a muted microphone.
  const paused = await make('tap');
  for (const sound of [1, 0, 1])
    for (let count = 0; count < 15; count++) through(paused, sound);
  assert.equal(paused.port.said.length, 6);
  const muted = await make('tap');
  for (let count = 0; count < 15 * 20; count++) through(muted, 0);
  assert.ok(muted.port.said.length > 30);
  // A filter that is never silent does not hold it.
  const noisy = await make('tap');
  noisy.port.onmessage({ data: 2 });
  through(noisy, 1);
  at(2.2);
  through(noisy, 1);
  assert.equal(noisy.port.said.at(-1), null);
});
