import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { initAuthCreds } from 'baileys';
import type { UserFacingSocketConfig, WASocket } from 'baileys';
import { parseCommand } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import { keyServer } from './sdk-shapes/fixtures.js';
import {
  ANA,
  Device,
  GROUP,
  jids,
  ME,
  offlineSdk,
  T0,
} from './sdk-shapes/harness.js';

process.umask(0o077);

type Members = NonNullable<UserFacingSocketConfig['cachedGroupMetadata']>;

/** The pinned SDK, offline, with a server that counts who asks for the group. */
async function group(members: () => Members) {
  const sdk = await offlineSdk(undefined, (jid) => members()(jid));
  let queries = 0;
  sdk.respond((node) => {
    if (node.attrs.xmlns !== 'w:g2') return undefined;
    queries++;
    return {
      tag: 'iq',
      attrs: { id: node.attrs.id!, type: 'result', from: GROUP },
      content: [
        {
          tag: 'group',
          attrs: { id: GROUP.split('@')[0]!, addressing_mode: 'lid' },
          content: [ME.lid, ANA.lid].map((user) => ({
            tag: 'participant',
            attrs: { jid: `${user}@lid` },
          })),
        },
      ],
    };
  });
  keyServer(sdk, {
    [ANA.lid]: { devices: [0], device: new Device() },
    [ME.lid]: { devices: [0, ME.device], device: new Device() },
  });
  return { sdk, queries: () => queries };
}

/** The runtime over that SDK. */
async function runtimeOver() {
  let members: Members = async () => undefined;
  const { sdk, queries } = await group(() => members);
  const dataDir = mkdtempSync(join(tmpdir(), 'whatscli-group-'));
  const store = new Store(dataDir);
  store.set('auth', 'creds', {
    ...initAuthCreds(),
    me: { id: jids.meDevicePn, lid: jids.meDeviceLid },
  });
  store.observeChat({ id: GROUP, archived: false, unreadCount: 0 });
  for (const fromMe of [true, false])
    store.observeMessage(
      {
        key: {
          remoteJid: GROUP,
          id: fromMe ? 'mine' : 'theirs',
          fromMe,
          ...(fromMe ? {} : { participant: jids.anaLid }),
        },
        messageTimestamp: T0 - 10,
        message: { conversation: 'Fictional' },
      },
      false,
    );
  store.close();
  const runtime = createRuntime({ dataDir, connect: true }, (config) => {
    members = config.cachedGroupMetadata ?? members;
    const { ev } = sdk.sock;
    // The transport is a fake one, so nothing would tell that it closed.
    const ws = Object.create(sdk.sock.ws, {
      isClosed: { value: true },
    }) as WASocket['ws'];
    const end = () => ev.emit('connection.update', { connection: 'close' });
    return { ...sdk.sock, ws, end } as unknown as WASocket;
  });
  runtime.start();
  sdk.sock.ev.emit('connection.update', { connection: 'open' });
  return {
    queries,
    send: (command: object) =>
      sdk.run(async () => {
        const request = (await runtime.execute(
          parseCommand({ jid: GROUP, ...command }),
        )) as RequestRecord;
        assert.equal(request.attempt, 'sdk-returned');
      }),
    async close() {
      await runtime.close();
      await sdk.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
const target = { id: 'theirs', fromMe: false };

for (const command of [
  { command: 'react', key: 'react', target, emoji: '👍' },
  {
    command: 'send',
    key: 'answer',
    text: 'Resposta',
    quote: { id: 'mine', fromMe: true },
  },
  {
    command: 'pin-message',
    key: 'pin',
    target,
    value: true,
    duration: '24h',
  },
])
  test(`${command.command} in a group asks WhatsApp for the group once`, async () => {
    const f = await runtimeOver();
    try {
      await f.send(command);
      assert.equal(f.queries(), 1);
    } finally {
      await f.close();
    }
  });

test('a text sent between the reading and the send of another reads the members itself', async () => {
  const { groupForSend, oneSend, readForSend } =
    await import('../src/group-for-send.js');
  const { sdk, queries } = await group(
    () => async (jid) => groupForSend(sdk.sock, jid),
  );
  const { sock } = sdk;
  const text = () => sock.sendMessage(GROUP, { text: 'Olá' });
  try {
    await sdk.run(() =>
      oneSend(async () => {
        await readForSend(sock, GROUP);
        assert.equal(queries(), 1);
        await oneSend(text);
        assert.equal(queries(), 2, 'the text asked');
        await text();
        assert.equal(queries(), 2, 'the one that read did not');
      }),
    );
  } finally {
    await sdk.close();
  }
});

test('the members that were read serve one send, and only while they hold', async () => {
  const { groupForSend, oneSend, readForSend } =
    await import('../src/group-for-send.js');
  const f = await group(() => async (jid) => groupForSend(sock, jid));
  const { sdk } = f;
  let { sock } = sdk;
  /** The queries of one send that read the group, with something in between. */
  const asked = (between: () => unknown) =>
    sdk.run(async () => {
      const before = f.queries();
      await oneSend(async () => {
        await readForSend(sdk.sock, GROUP);
        await between();
        await sdk.sock.sendMessage(GROUP, { text: 'Olá' });
      });
      return f.queries() - before;
    });
  const change = { id: 'FICTIONAL-CHANGE', type: 'w:gp2', from: GROUP };
  try {
    assert.equal(await asked(() => {}), 1);
    assert.equal(await asked(() => mock.timers.tick(250)), 2, 'too old');
    assert.equal(
      await asked(() => sdk.receive({ tag: 'notification', attrs: change })),
      2,
      'the group changed',
    );
    assert.equal(await asked(() => (sock = { ...sock })), 2, 'other socket');
    sock = sdk.sock;
    let late = () => {};
    const failed = oneSend(async () => {
      await sdk.run(() => readForSend(sock, GROUP));
      assert.ok(groupForSend(sock, GROUP));
      assert.equal(groupForSend(sock, '120363000000000098@g.us'), undefined);
      const left = new Promise<void>((resolve) => (late = resolve));
      void left.then(() => {
        assert.equal(groupForSend(sock, GROUP), undefined);
        checked = true;
      });
      throw new Error('Refused');
    });
    let checked = false;
    await assert.rejects(failed, /Refused/);
    late();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(checked, 'nothing is left of a send that failed');
  } finally {
    await sdk.close();
  }
});
