import assert from 'node:assert/strict';
import { test } from 'node:test';
import { samplesOf, silence } from './ogg.ts';
import type { Open } from './microphone.ts';
import { Recordings, longest } from './recordings.ts';
import type { Voice } from './recordings.ts';

const settled = () => new Promise((resolve) => setImmediate(resolve));
const jids = ['12025550101@s.whatsapp.net'];

/** Microphones that the test speaks into. */
function start(taste = () => ({ clean: false, volume: 0 })) {
  const asked: {
    clean: boolean;
    volume: () => number;
    signal: AbortSignal;
    allow: () => void;
    fail: (name: string) => void;
    /** Tenths of a second. */
    speak: (tenths: number) => void;
    unplug: () => void;
    /** The last packets came. */
    end: () => void;
    free: boolean;
  }[] = [];
  const open: Open = (clean, volume, hearing, signal) =>
    new Promise((resolve, reject) => {
      let end = () => {};
      const ended = new Promise<void>((done) => (end = done));
      const packet = () => hearing.packet(Uint8Array.of(248, asked.length));
      const one = {
        clean,
        volume,
        signal,
        free: false,
        allow: () =>
          resolve(() => {
            one.free = true;
            return ended;
          }),
        fail: (name: string) => reject(new DOMException('', name)),
        speak: (tenths: number) => {
          for (let tenth = 0; tenth < tenths; tenth++) {
            for (let at = 0; at < 5; at++) packet();
            hearing.level(0.5);
          }
        },
        unplug: () => hearing.lost(),
        end: () => {
          packet();
          end();
        },
      };
      asked.push(one);
    });
  const held: boolean[] = [];
  const recordings = new Recordings(open, (waits) => held.push(waits), taste);
  return { recordings, asked, held, one: recordings.of('+1', jids) };
}

/** How many packets are in it, as each holds 20 ms. */
const packetsIn = async ({ blob }: Voice) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return bytes.reduce((count, byte) => count + (byte === 248 ? 1 : 0), 0);
};

test('it is recorded, paused, continued and handed over once, with its end', async () => {
  const { one, asked, held } = start();
  void one.start(false);
  await settled();
  assert.equal(one.snapshot().state, 'opening');
  asked[0]!.allow();
  await settled();
  asked[0]!.speak(20);
  assert.deepEqual(
    [one.snapshot().state, one.snapshot().seconds],
    ['recording', 2],
  );
  void one.pause();
  assert.ok(asked[0]!.free, 'the microphone is free at once');
  assert.equal(one.snapshot().state, 'held');
  // Going on waits for the end of what came before.
  void one.start(false);
  await settled();
  assert.equal(asked.length, 1);
  asked[0]!.end();
  await settled();
  asked[1]!.allow();
  await settled();
  asked[1]!.speak(10);
  const taken: Voice[] = [];
  const take = (voice: Voice) => void taken.push(voice);
  void one.leave(take);
  void one.leave(take);
  assert.ok(asked[1]!.free);
  await settled();
  assert.equal(taken.length, 0);
  // Too late to throw it away: it was sent.
  one.discard();
  asked[1]!.end();
  await settled();
  const [voice] = taken as [Voice];
  assert.equal(taken.length, 1);
  assert.equal(samplesOf(Uint8Array.of(248)), 960);
  assert.equal(await packetsIn(voice), 153);
  // Silence between the two encoders, once, so that nothing of the first is heard in the second.
  assert.equal(samplesOf(silence), 960);
  const bytes = new Uint8Array(await voice.blob.arrayBuffer()).join();
  assert.equal(bytes.split([248, 1, ...silence, 248, 2].join()).length, 2);
  assert.equal(voice.seconds, 3);
  assert.deepEqual(
    [...atob(voice.waveform)].map((byte) => byte.charCodeAt(0)),
    Array(64).fill(50),
  );
  assert.equal(one.snapshot().state, 'empty');
  assert.deepEqual(held, [true, false]);
});

test('a pause waits for the sound that is still in the filter, in the time and the waveform too', async () => {
  const { one, asked } = start();
  const record = async () => {
    void one.start(false);
    await settled();
    asked.at(-1)!.allow();
    await settled();
    void one.pause();
    assert.equal(one.snapshot().state, 'held');
  };
  await record();
  asked[0]!.speak(10);
  asked[0]!.end();
  await settled();
  assert.deepEqual([one.snapshot().state, one.snapshot().seconds], ['held', 1]);
  one.discard();
  // Nothing came at all.
  await record();
  asked[1]!.end();
  await settled();
  assert.equal(one.snapshot().state, 'empty');
  // What comes late is not of the next one.
  await record();
  one.discard();
  asked[2]!.speak(10);
  assert.deepEqual(
    [one.snapshot().state, one.snapshot().seconds],
    ['empty', 0],
  );
});

test('the noise and the volume of the settings count from the next recording, not from a pause', async () => {
  let taste = { clean: false, volume: 20 };
  const { one, asked } = start(() => taste);
  const record = async () => {
    void one.start(false);
    await settled();
    const last = asked.at(-1)!;
    last.allow();
    await settled();
    last.speak(1);
    void one.pause();
    last.end();
    await settled();
  };
  await record();
  taste = { clean: true, volume: 5 };
  await record();
  one.discard();
  await record();
  assert.deepEqual(
    asked.map(({ clean, volume }) => [clean, volume()]),
    [
      [false, 20],
      [false, 20],
      [true, 5],
    ],
  );
});

test('a microphone allowed too late is freed, and records nothing', async () => {
  const { one, asked } = start();
  void one.start(false);
  await settled();
  void one.pause();
  assert.equal(one.snapshot().state, 'empty');
  assert.ok(asked[0]!.signal.aborted, 'without waiting for its sound');
  asked[0]!.allow();
  await settled();
  assert.ok(asked[0]!.free);
  asked[0]!.speak(5);
  asked[0]!.end();
  assert.deepEqual(
    [one.snapshot().state, one.snapshot().seconds],
    ['empty', 0],
  );
});

test('a refusal, and a microphone that goes away, say so and lose nothing', async () => {
  const { one, asked } = start();
  void one.start(false);
  await settled();
  asked[0]!.fail('NotAllowedError');
  await settled();
  assert.equal(one.snapshot().state, 'empty');
  assert.match(one.snapshot().problem!, /Sem acesso ao microfone/);
  void one.start(false);
  await settled();
  assert.equal(one.snapshot().problem, null);
  asked[1]!.allow();
  await settled();
  asked[1]!.speak(10);
  asked[1]!.unplug();
  assert.ok(asked[1]!.free);
  asked[1]!.end();
  assert.deepEqual([one.snapshot().state, one.snapshot().seconds], ['held', 1]);
  assert.match(one.snapshot().problem!, /O microfone parou/);
  void one.start(false);
  await settled();
  asked[2]!.fail('NotFoundError');
  await settled();
  assert.deepEqual(
    [one.snapshot().state, one.snapshot().problem],
    ['held', 'Nenhum microfone encontrado.'],
  );
});

test('it ends at the limit, and stays to be sent', async () => {
  const { one, asked } = start();
  void one.start(false);
  await settled();
  asked[0]!.allow();
  await settled();
  asked[0]!.speak(longest * 10 + 50);
  const { state, seconds, full, problem } = one.snapshot();
  assert.deepEqual([state, seconds, full], ['held', longest, true]);
  assert.match(problem!, /limite/);
  assert.ok(asked[0]!.free);
  void one.start(false);
  await settled();
  assert.equal(asked.length, 1);
});

test('a pause just before the limit does not go past it', async () => {
  const { one, asked } = start();
  const allow = async () => {
    void one.start(false);
    await settled();
    asked.at(-1)!.allow();
    await settled();
  };
  await allow();
  asked[0]!.speak(longest * 10 - 5);
  void one.pause();
  asked[0]!.speak(5);
  asked[0]!.end();
  await allow();
  asked[1]!.speak(1);
  const { state, seconds, full } = one.snapshot();
  assert.deepEqual([state, seconds, full], ['held', longest, true]);
  assert.ok(asked[1]!.free);
});

test('each chat of each account has its own, also under another address', async () => {
  const { recordings, one, asked } = start();
  void one.start(false);
  await settled();
  asked[0]!.allow();
  await settled();
  asked[0]!.speak(10);
  void one.pause();
  assert.equal(recordings.of('+1', ['8000@lid', ...jids]), one);
  assert.ok(recordings.waits('+1', ['8000@lid', ...jids]));
  assert.notEqual(recordings.of('+2', jids), one);
  assert.ok(!recordings.waits('+2', jids));
  assert.ok(!recordings.waits('+1', ['12025550102@s.whatsapp.net']));
});
