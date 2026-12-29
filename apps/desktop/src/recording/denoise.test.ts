import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

type Processor = {
  processor?: unknown;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
};
type Filter = new (options: object) => Processor;

const RATE = 48_000;
const BLOCK = 128;
const file = (name: string) =>
  fileURLToPath(
    import.meta.resolve(`@sapphi-red/web-noise-suppressor/${name}`),
  );

/** The pinned worklet of the package, outside a browser. */
async function filter(): Promise<(sound: Float32Array) => Float32Array> {
  let Registered: Filter | undefined;
  Object.assign(globalThis, {
    sampleRate: RATE,
    AudioWorkletProcessor: class {
      port = new EventTarget();
      constructor() {
        Object.assign(this.port, { start() {} });
      }
    },
    registerProcessor: (_name: string, processor: Filter) => {
      Registered = processor;
    },
  });
  await import(file('gtcrnWorklet.js'));
  const wasmBinary = new Uint8Array(readFileSync(file('gtcrn.wasm'))).buffer;
  const one = new Registered!({
    processorOptions: { maxChannels: 1, wasmBinary },
  });
  while (!one.processor) await new Promise((done) => setTimeout(done, 1));
  return (sound) => {
    const out = new Float32Array(sound.length);
    for (let at = 0; at + BLOCK <= sound.length; at += BLOCK)
      one.process(
        [[sound.subarray(at, at + BLOCK)]],
        [[out.subarray(at, at + BLOCK)]],
      );
    return out;
  };
}

/** The same noise in every run. */
function noise(): () => number {
  let state = 1;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return (state / 2_147_483_647) * 2 - 1;
  };
}
/** Like a vowel: a low note, with the parts near 600 Hz louder. */
const vowel = (time: number): number =>
  Array.from({ length: 19 }, (_, at) => at + 1).reduce(
    (sum, part) =>
      sum +
      ((0.15 * Math.sin(2 * Math.PI * 140 * part * time)) / part) *
        Math.exp(-(((part * 140 - 600) / 500) ** 2)),
    0,
  );
const decibels = (sound: Float32Array): number =>
  10 * Math.log10(sound.reduce((sum, one) => sum + one ** 2, 0) / sound.length);

test('the filter takes the noise away, keeps the voice, and holds back 32 ms', async () => {
  const hiss = noise();
  // In syllables: a voice is never one long note.
  const speaking = (time: number) =>
    time > 1 && time < 2.5 && time % 0.4 < 0.28;
  const sound = Float32Array.from({ length: 4 * RATE }, (_, at) => {
    const time = at / RATE;
    return 0.01 * hiss() + (speaking(time) ? vowel(time) : 0);
  });
  const out = (await filter())(sound);
  const between = (all: Float32Array, from: number, to: number) =>
    decibels(all.subarray(from * RATE, to * RATE));
  assert.ok(between(out, 0.3, 0.9) < between(sound, 0.3, 0.9) - 20, 'noise');
  const change = between(out, 1.2, 2.4) - between(sound, 1.2, 2.4);
  assert.ok(Math.abs(change) < 2, `the voice changed ${change} dB`);

  // How much later the voice comes out: where both are most alike.
  const alike = (late: number) => {
    let sum = 0;
    for (let at = RATE; at < 2 * RATE; at++)
      sum += sound[at]! * out[at + late]!;
    return sum;
  };
  const late = Array.from({ length: 2048 }, (_, at) => at).reduce((best, at) =>
    alike(at) > alike(best) ? at : best,
  );
  assert.ok(late > 1400 && late <= 1536, `${late} samples`);
});
