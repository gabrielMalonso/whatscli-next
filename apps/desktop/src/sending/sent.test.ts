import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Act, Call, SendMedia } from '../bridge.ts';
import { Writing } from '../conversation/writing.ts';
import type { Camera } from './attached.ts';
import { SentSound } from './sent.ts';
import { Shipping } from './shipping.ts';

const account = '12025550100';
const chat = '12025550103@s.whatsapp.net';
const changed = { type: 'changed', account } as const;
const accepted = { attempt: 'sdk-returned', acceptance: 'server-ack' };
const handed = { attempt: 'sdk-returned', acceptance: 'unknown' };
const turn = () => new Promise((done) => setImmediate(done));

/** What was written here, with a clock and a runtime of the test. */
function setUp({
  on = true,
  answer = accepted as object,
  play = () => {},
} = {}) {
  const world = { now: 0, sounds: 0, answer, record: handed as object };
  const asked: string[] = [];
  const call: Call = (_, command) => {
    asked.push(command.command);
    return Promise.resolve(world.record);
  };
  const sound = new SentSound(
    call,
    () => {
      world.sounds++;
      play();
    },
    () => world.now,
  );
  sound.turn(on);
  const act: Act = () => Promise.resolve(world.answer);
  const ship: SendMedia = () => Promise.resolve(world.answer);
  const writing = new Writing(act, call, account, () => world.now, sound);
  const shipping = new Shipping(
    {
      ship,
      act,
      stop: () => {},
      call,
      camera: {} as Camera,
      giveBack: () => {},
      sound,
    },
    account,
    () => world.now,
  );
  const send = (text: string) => {
    writing.write(chat, text);
    writing.send(chat, true, () => null);
  };
  return { world, asked, sound, shipping, send, writing };
}

test('a text makes one sound once WhatsApp accepts it, and none when it is off', async () => {
  const { world, send } = setUp();
  send('oi');
  assert.equal(world.sounds, 0);
  await turn();
  assert.equal(world.sounds, 1);
  const off = setUp({ on: false, answer: handed });
  off.send('oi');
  await turn();
  off.sound.receive(changed);
  await turn();
  assert.equal(off.world.sounds, 0);
  assert.deepEqual(off.asked, []);
});

test('an acceptance that comes after the answer is asked for when the account changes', async () => {
  const { world, asked, sound, send } = setUp({ answer: handed });
  send('oi');
  await turn();
  assert.equal(world.sounds, 0);
  world.record = accepted;
  sound.receive({ ...changed, account: '12025550150' });
  sound.receive(changed);
  await turn();
  assert.equal(world.sounds, 1);
  const before = asked.length;
  sound.receive(changed);
  await turn();
  assert.equal(asked.length, before);
  assert.equal(world.sounds, 1);
});

test('one that is accepted much later, refused or not confirmed makes no sound', async () => {
  const { world, sound, send } = setUp({ answer: handed });
  send('tarde');
  await turn();
  world.now = 61_000;
  world.record = accepted;
  sound.receive(changed);
  await turn();
  world.answer = { attempt: 'uncertain' };
  send('talvez');
  await turn();
  assert.equal(world.sounds, 0);
});

test('files that leave together make one sound, also when they take long', async () => {
  const { world, shipping } = setUp();
  const files = ['a', 'b', 'c'].map(
    (name) => new File(['oi'], `${name}.txt`, { type: 'text/plain' }),
  );
  await shipping.add(chat, false, files, 'document');
  shipping.subscribe(() => (world.now += 10_000));
  shipping.send(chat, false, true, null);
  await turn();
  assert.ok(shipping.outbox().every(({ state }) => state === 'accepted'));
  assert.equal(world.sounds, 1);
});

test('texts sent one right after another make one sound, and a later one its own', async () => {
  const { world, send } = setUp();
  send('um');
  await turn();
  world.now = 300;
  send('dois');
  await turn();
  assert.equal(world.sounds, 1);
  world.now = 5000;
  send('três');
  await turn();
  assert.equal(world.sounds, 2);
});

test('a computer that plays nothing changes nothing in the message', async () => {
  const { writing, send } = setUp({
    play: () => {
      throw new Error('no sound');
    },
  });
  send('oi');
  await turn();
  assert.deepEqual(
    writing.outbox().map(({ state }) => state),
    ['accepted'],
  );
});

test('a change that nobody here wrote is silent', async () => {
  const { world, asked, sound } = setUp();
  sound.learned(account, 'of-an-agent', 'accepted');
  sound.receive(changed);
  await turn();
  assert.equal(world.sounds, 0);
  assert.deepEqual(asked, []);
});
