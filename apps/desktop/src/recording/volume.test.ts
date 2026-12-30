import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rate } from './ogg.ts';
import { Volume } from './volume.ts';

const size = 960;
const decibels = (sound: Float32Array): number =>
  10 * Math.log10(sound.reduce((sum, one) => sum + one ** 2, 0) / sound.length);
const peak = (sound: Float32Array): number =>
  sound.reduce((most, one) => Math.max(most, Math.abs(one)), 0);

/** Syllables of an invented voice, for a second and a half and then again after half of one. */
const speaking = (time: number) => time % 2 < 1.5 && time % 0.3 < 0.2;
/** Four seconds of it in a room that is not silent. The voice is as loud as asked, in dB. */
function voice(level: number): Float32Array {
  let state = 1;
  const hiss = () => {
    state = (state * 48_271) % 2_147_483_647;
    return (state / 2_147_483_647) * 2 - 1;
  };
  const sound = Float32Array.from({ length: 4 * rate }, (_, at) => {
    const time = at / rate;
    if (!speaking(time)) return 0;
    return [1, 2, 3, 4, 5].reduce(
      (sum, part) => sum + Math.sin(2 * Math.PI * 140 * part * time) / part,
      0,
    );
  });
  const gain = 10 ** ((level - decibels(said(sound))) / 20);
  // The room is 30 dB under the voice.
  const room = 10 ** ((level - 30) / 20) * Math.sqrt(3);
  return sound.map((one) => one * gain + room * hiss());
}
/** Only the syllables, or only what is between them. */
const said = (sound: Float32Array, spoken = true) =>
  sound.filter((_, at) => speaking(at / rate) === spoken);

function through(sound: Float32Array, volume: number): Float32Array {
  const louder = new Volume(() => volume);
  const out: Float32Array[] = [];
  for (let at = 0; at < sound.length; at += size)
    out.push(louder.raise(sound.slice(at, at + size)) ?? new Float32Array());
  out.push(louder.raise(null)!);
  return Float32Array.from(out.flatMap((block) => [...block]));
}

test('a quiet voice is as much louder as asked from its first sample to its last, and so is the room', () => {
  const sound = voice(-40);
  const out = through(sound, 20);
  assert.equal(out.length, sound.length);
  assert.ok(out.every((one, at) => Math.abs(one - 10 * sound[at]!) < 1e-6));
  assert.ok(Math.abs(decibels(said(out)) + 20) < 0.1);
  assert.ok(Math.abs(decibels(said(out, false)) + 50) < 0.5);
});

test('a loud voice stays under the ceiling, and only its volume moves, without a step', () => {
  for (const level of [-30, -18]) {
    const sound = voice(level);
    const out = through(sound, 20);
    assert.equal(out.length, sound.length);
    assert.ok(peak(out) <= 0.708, `${peak(out)}`);
    assert.ok(decibels(said(out)) > Math.min(level + 19, -14), 'still loud');
    // A sound that is cut at the ceiling, or a volume that jumps, changes at once.
    let before: number | null = null;
    for (const [at, one] of sound.entries()) {
      if (Math.abs(one) < 1e-3) continue;
      const gain = out[at]! / one;
      assert.ok(gain > 0 && gain < 10.001);
      if (before !== null && Math.abs(sound[at - 1]!) >= 1e-3)
        assert.ok(Math.abs(gain - before) < 0.02, `${before} to ${gain}`);
      before = gain;
    }
  }
});

test('without a volume to add nothing changes, however loud', () => {
  const sound = voice(-3);
  assert.ok(peak(sound) > 1);
  assert.deepEqual(through(sound, 0), sound);
});

test('it changes while it is heard, and a sound without anything in it stays so', () => {
  let volume = 0;
  const louder = new Volume(() => volume);
  const block = new Float32Array(size).fill(0.01);
  louder.raise(block);
  assert.deepEqual(louder.raise(block), block);
  volume = 20;
  louder.raise(block);
  assert.ok(Math.abs(louder.raise(block)![0]! - 0.1) < 1e-6);
  // Lowered while a loud sound is held back, it does not go under what was asked.
  const loud = new Float32Array(size).fill(0.5);
  louder.raise(loud);
  louder.raise(loud);
  volume = 0;
  louder.raise(loud);
  assert.deepEqual(louder.raise(loud), loud);
  const silence = new Float32Array(size);
  louder.raise(silence);
  assert.deepEqual(louder.raise(silence), silence);
  assert.deepEqual(louder.raise(null), silence);
  assert.equal(louder.raise(null), null);
});
