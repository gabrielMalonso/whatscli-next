import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BinaryNode } from 'baileys';
import type { RelayDialer, RelayEvents } from 'baileys-voip';
import { MUTE_MS, openServers, publicOnly } from '../src/call-servers.js';
import { relayNode } from './call-loopback.js';
import { eventually } from './helpers.js';

const PORTS = [3478, 3479, 3477];
const endpoint = { ip: '127.0.0.1', port: 3478, iceUfrag: 'x', icePwd: '' };
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** Servers that open, speak and fall when a test says so. */
function fakeDialer() {
  const dials: {
    port: number;
    password: string;
    user: string;
    events: RelayEvents;
    sent: string[];
    isClosed: boolean;
    open: () => void;
    refuse: () => void;
  }[] = [];
  const dial: RelayDialer = ({ port, icePwd, iceUfrag }, events) =>
    new Promise((resolve, reject) => {
      const one = {
        port,
        password: icePwd,
        user: iceUfrag,
        events,
        sent: [] as string[],
        isClosed: false,
        open: () =>
          resolve({
            send: (packet) => one.sent.push(Buffer.from(packet).toString()),
            close: () => (one.isClosed = true),
          }),
        refuse: () => reject(new Error('127.0.0.1 refused')),
      };
      dials.push(one);
    });
  return { dial, dials };
}
const nameOf = (server?: BinaryNode) => server?.attrs.relay_name;
const clockOf = (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return t.mock.timers;
};

test('an address of the local network, or that is none, is never dialed', async () => {
  const { dial, dials } = fakeDialer();
  const only = publicOnly(dial);
  const none = { onPacket: () => {}, onClose: () => {} };
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.100.1.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    'example.com',
  ])
    await assert.rejects(only({ ...endpoint, ip }, none), (error: Error) => {
      assert.ok(!error.message.includes(ip));
      return true;
    });
  await assert.rejects(only({ ...endpoint, ip: '8.8.8.8', port: 0 }, none));
  assert.equal(dials.length, 0);
  void only({ ...endpoint, ip: '8.8.8.8' }, none);
  assert.equal(dials.length, 1);
});

test('three servers at most are dialed, each with its token, and that of WhatsApp Web is preferred', async () => {
  const { dial, dials } = fakeDialer();
  const relay = relayNode([3478, 3477, 3480, 3476, 3475]);
  const servers = openServers(relay, dial);
  assert.deepEqual(
    dials.map(({ port }) => port),
    [3480, 3478, 3477],
  );
  assert.deepEqual(
    dials.map(({ user }) => user),
    [2, 0, 1].map((at) =>
      Buffer.from([0xaa, 0xbb, 0xcc, at]).toString('base64'),
    ),
  );
  for (const one of dials) one.open();
  assert.equal(nameOf(await servers.choose()), 'server-2');
  servers.close();
  assert.ok(dials.every(({ isClosed }) => isClosed));
});

test('the first server is waited for a moment, and no longer', async (t) => {
  const clock = clockOf(t);
  const { dial, dials } = fakeDialer();
  const told: unknown[] = [];
  const servers = openServers(relayNode(PORTS), dial, (one) =>
    told.push(nameOf(one)),
  );
  const chosen = servers.choose();
  dials[1]!.open();
  await settled();
  assert.deepEqual(told, []);
  clock.tick(250);
  assert.equal(nameOf(await chosen), 'server-1');
  // Chosen and told, it stays.
  dials[0]!.open();
  await settled();
  assert.deepEqual(told, ['server-1']);
  // Until it falls.
  dials[1]!.events.onClose();
  assert.deepEqual(told, ['server-1', 'server-0']);
  assert.equal(nameOf(await servers.choose()), 'server-0');
  servers.close();
});

test('servers that do not open are tried three times, and the call does not wait for ever', async (t) => {
  const clock = clockOf(t);
  const { dial, dials } = fakeDialer();
  const servers = openServers(relayNode(PORTS), dial);
  const chosen = servers.choose();
  for (let round = 1; round < 6; round++) {
    for (const one of dials) one.refuse();
    await settled();
    clock.tick(1000);
    await settled();
  }
  assert.equal(await chosen, undefined);
  assert.equal(dials.length, 9);
  servers.close();
});

test('servers that all fell while it rang are dialed again as soon as somebody waits for one', async (t) => {
  const clock = clockOf(t);
  const { dial, dials } = fakeDialer();
  const servers = openServers(relayNode(PORTS), dial);
  for (let round = 0; round < 3; round++) {
    for (const one of dials.slice(round * 3)) one.open();
    await settled();
    for (const one of dials.slice(round * 3)) one.events.onClose();
    clock.tick(1000);
  }
  assert.equal(dials.length, 9);
  const chosen = servers.choose();
  assert.equal(dials.length, 12);
  dials[9]!.open();
  assert.equal(nameOf(await chosen), 'server-0');
  servers.close();
});

test('nothing of a call stays open when it rings for too long', async (t) => {
  const clock = clockOf(t);
  const { dial, dials } = fakeDialer();
  let isOver = false;
  const servers = openServers(
    relayNode(PORTS),
    dial,
    () => {},
    () => (isOver = true),
  );
  for (const one of dials) one.open();
  await servers.choose();
  clock.tick(120_000);
  assert.ok(isOver);
  assert.ok(dials.every(({ isClosed }) => isClosed));
  assert.equal(await servers.choose(), undefined);
});

/** What the engine gets of the first server, with what comes to it. */
async function taken(t: TestContext) {
  const clock = clockOf(t);
  const { dial, dials } = fakeDialer();
  const servers = openServers(relayNode(PORTS), dial);
  for (const one of dials) one.open();
  await servers.choose();
  const heard: string[] = [];
  const channel = await servers.take(
    { ...endpoint, icePwd: dials[0]!.password },
    {
      onPacket: (packet) => heard.push(Buffer.from(packet).toString()),
      onClose: () => heard.push('closed'),
    },
  )!;
  const packet = (text: string) => Buffer.from(text);
  assert.ok(dials[1]!.isClosed && dials[2]!.isClosed);
  return { clock, dials, servers, heard, channel, packet };
}

test('a server that forgot the connection is dialed again, and who speaks first stays', async (t) => {
  const { clock, dials, heard, channel, packet } = await taken(t);
  channel.send(packet('hello'));
  clock.tick(MUTE_MS);
  assert.deepEqual([dials.length, dials[3]!.port], [4, 3478]);
  dials[3]!.open();
  await settled();
  assert.deepEqual(dials[3]!.sent, ['hello']);
  channel.send(packet('again'));
  assert.deepEqual(dials[0]!.sent, ['hello', 'again']);
  dials[3]!.events.onPacket(packet('welcome'));
  assert.ok(dials[0]!.isClosed);
  channel.send(packet('sound'));
  assert.deepEqual(dials[3]!.sent, ['hello', 'again', 'sound']);
  assert.equal(dials[0]!.sent.length, 2);
  // From here on its fall is that of the call.
  dials[3]!.events.onClose();
  assert.deepEqual(heard, ['welcome', 'closed']);
});

test('a server that answers is not dialed again, and one that falls before it is', async (t) => {
  const first = await taken(t);
  first.channel.send(first.packet('hello'));
  first.dials[0]!.events.onPacket(first.packet('welcome'));
  first.clock.tick(MUTE_MS);
  assert.equal(first.dials.length, 3);
  first.channel.close();
  assert.ok(first.dials[0]!.isClosed);
  t.mock.timers.reset();

  const { dials, heard, channel, packet } = await taken(t);
  channel.send(packet('hello'));
  dials[0]!.events.onClose();
  assert.equal(dials.length, 4);
  assert.deepEqual(heard, []);
  dials[3]!.refuse();
  await settled();
  assert.deepEqual(heard, ['closed']);
});

test('a call that is given up while the engine waits for its server tells the engine at once', async () => {
  const { dial, dials } = fakeDialer();
  const servers = openServers(relayNode(PORTS), dial);
  const waits = servers.take(
    { ...endpoint, icePwd: dials[0]!.password },
    { onPacket: () => {}, onClose: () => {} },
  )!;
  servers.close();
  await assert.rejects(waits);
  dials[0]!.open();
  await eventually(() => dials[0]!.isClosed);
});
