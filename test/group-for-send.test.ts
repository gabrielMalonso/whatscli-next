import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { group, sdkRuntime } from './fixtures/sdk-runtime.js';
import { GROUP, jids } from './sdk-shapes/harness.js';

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
    command: 'send',
    key: 'mention',
    text: {
      text: `Oi @${jids.anaLid.split('@')[0]}`,
      mentions: [jids.anaLid],
    },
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
    const f = await sdkRuntime();
    try {
      const { attempt } = await f.execute({ jid: GROUP, ...command });
      assert.equal(attempt, 'sdk-returned');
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
    assert.equal(await asked(() => mock.timers.tick(50)), 2, 'too old');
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
