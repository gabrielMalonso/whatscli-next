import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CommandError } from '../src/errors.js';
import type { RequestRecord } from '../src/store.js';
import { sdkRuntime } from './fixtures/sdk-runtime.js';
import { GROUP, jids } from './sdk-shapes/harness.js';

type Marked = RequestRecord & { request: RequestRecord };
type Fixture = Awaited<ReturnType<typeof sdkRuntime>>;

const theirs = { id: 'theirs', fromMe: false };
const chats = {
  group: { jid: GROUP, quote: { ...theirs, participant: jids.anaLid } },
  person: { jid: jids.anaLid, quote: theirs },
};
const text = { command: 'send', key: 'text', text: 'Olá' };

/** A test over the runtime with the pinned SDK, of which only the transport is played. */
const over = (run: (f: Fixture) => Promise<void>) => async () => {
  const f = await sdkRuntime();
  try {
    await run(f);
  } finally {
    await f.close();
  }
};

/** How the connection is lost before the message is written, and where the SDK stops. */
const losses: Record<string, (f: Fixture) => void> = {
  'no answer to anything': (f) => f.silence(),
  'no answer about devices': (f) =>
    f.silence(({ attrs }) => attrs.xmlns === 'usync'),
  'no answer about keys': (f) =>
    f.silence(({ attrs }) => attrs.xmlns === 'encrypt'),
  'a connection that begins to close between two questions': (f) =>
    f.silence(({ attrs }) => {
      if (attrs.xmlns === 'usync') f.closing();
      return false;
    }),
  'a connection that closes during a question': (f) => {
    f.silence();
    setTimeout(f.closed, 5_000);
  },
};

for (const [chat, { jid, quote }] of Object.entries(chats))
  for (const [loss, lose] of Object.entries(losses))
    test(
      `${loss}: a message to a ${chat} is known not to have left`,
      over(async (f) => {
        lose(f);
        const command = { ...text, jid, quote };
        const record = await f.execute(command);
        assert.partialDeepStrictEqual(record, {
          attempt: 'uncertain',
          acceptance: 'unknown',
          errorObserved: true,
          notSent: 'connection-lost',
        });
        assert.equal(f.written(), 0);
        assert.deepEqual(await f.execute(command), record);
        assert.equal(f.written(), 0, 'the key never sends again');
      }),
    );

test(
  'nothing is sent or recorded while the SDK closes the connection, and a queued change waits',
  over(async (f) => {
    // The rest is still answered, so the connection stays open.
    f.silence(({ attrs }) => attrs.xmlns === 'usync');
    const { notSent } = await f.execute({ ...text, jid: GROUP });
    assert.equal(notSent, 'connection-lost');
    f.closing();
    const behind = f.execute({ ...text, jid: GROUP, key: 'behind' });
    await assert.rejects(behind, (error: CommandError) => {
      assert.equal(error.code, 'PRECONDITION_FAILED');
      assert.partialDeepStrictEqual(error.details, {
        reason: 'connection-not-open',
        connection: 'close',
      });
      return true;
    });
    const record = { command: 'request', key: 'behind' };
    assert.equal(await f.execute(record), null);
    const archive = { command: 'archive', key: 'archive', value: true };
    const queued = await f.execute({ ...archive, jid: GROUP, queued: true });
    assert.partialDeepStrictEqual((queued as Marked).request, {
      attempt: 'uncertain',
      queue: { status: 'queued', attempts: 0 },
    });
  }),
);

for (const [loss, lose] of Object.entries(losses).filter(
  // The others come after the group was read, as the message is being sent.
  ([loss]) => !/devices|keys|between/.test(loss),
))
  test(
    `${loss}: an answer to an own message in a group is refused, and its key stays free`,
    over(async (f) => {
      lose(f);
      const quote = { id: 'mine', fromMe: true };
      const command = { ...text, jid: GROUP, quote };
      await assert.rejects(f.execute(command), (error) => {
        assert.partialDeepStrictEqual(
          { ...(error as object) },
          {
            code: 'PRECONDITION_FAILED',
            details: { reason: 'connection-not-open', next: 'status' },
          },
        );
        return true;
      });
      assert.equal(
        await f.execute({ command: 'request', key: command.key }),
        null,
      );
    }),
  );

test(
  'a message written to a dead connection stays in doubt',
  over(async (f) => {
    const { jid } = chats.person;
    // Now the SDK knows the devices and their keys, and asks nothing.
    await f.execute({ ...text, jid, key: 'before' });
    f.silence();
    const record = await f.execute({ ...text, jid });
    assert.equal(f.written(), 2);
    assert.equal(record.attempt, 'sdk-returned');
    assert.equal(record.acceptance, 'unknown');
    assert.equal(record.notSent, undefined);
  }),
);

for (const [failure, send] of Object.entries({
  fails: (_bytes: unknown, done: (error: Error) => void) =>
    done(new Error('read ECONNRESET')),
  'never ends': () => {},
}))
  test(
    `a writing that ${failure} stays in doubt`,
    over(async (f) => {
      const { jid } = chats.person;
      await f.execute({ ...text, jid, key: 'before' });
      f.transport.send = send as typeof f.transport.send;
      const record = await f.execute({ ...text, jid });
      assert.equal(record.attempt, 'uncertain');
      assert.equal(record.errorObserved, true);
      assert.equal(record.notSent, undefined);
    }),
  );

/**
 * `neverWritten` rests on this order of the pinned SDK. If a new one waits for an answer after it
 * writes the message, that answer never comes here, and the send fails.
 */
for (const [chat, { jid, quote }] of Object.entries(chats))
  for (const command of [
    { ...text, quote },
    { command: 'react', key: 'react', target: quote, emoji: '👍' },
    {
      command: 'delete',
      key: 'delete',
      target: { id: 'mine', fromMe: true },
      for: 'everyone',
    },
    {
      command: 'edit',
      key: 'edit',
      target: { id: 'mine', fromMe: true },
      text: 'Corrected',
    },
    {
      command: 'pin-message',
      key: 'pin-message',
      target: quote,
      value: true,
      duration: '7d',
    },
    {
      command: 'send-contact',
      key: 'card',
      name: 'Pessoa Fictícia',
      phone: '+12025550103',
    },
  ])
    test(
      `the SDK asks nothing after it writes a ${command.command} to a ${chat}`,
      over(async (f) => {
        f.silence(() => f.written() > 0);
        const { attempt } = await f.execute({ jid, ...command });
        assert.equal(attempt, 'sdk-returned');
        assert.equal(f.written(), 1);
      }),
    );

test(
  'a change that WhatsApp may have heard stays in doubt',
  over(async (f) => {
    f.silence();
    const record = await f.execute({
      command: 'star',
      key: 'star',
      jid: jids.anaLid,
      target: theirs,
      value: true,
    });
    assert.equal(record.attempt, 'uncertain');
    assert.equal(record.notSent, undefined);
  }),
);

test(
  'the runtime reconnects after 30 s of silence, and stays connected while the pinned SDK is answered',
  over(async (f) => {
    const pings = () =>
      f.sdk.sent.filter(({ attrs }) => attrs.xmlns === 'w:p').length;
    f.silence();
    await f.sdk.tick(15_000);
    assert.equal(pings(), 1);
    assert.equal(f.recovery().state, 'open');
    await f.sdk.tick(15_000);
    const { state, code, attempt } = f.recovery();
    assert.deepEqual([state, code, attempt], ['waiting-retry', 408, 1]);

    f.silence(() => false);
    await f.sdk.tick(1000);
    assert.equal(f.recovery().state, 'connecting');
    f.sdk.sock.ev.emit('connection.update', { connection: 'open' });
    const { since } = f.recovery();
    for (let i = 0; i < 40; i++) await f.sdk.tick(15_000);
    assert.partialDeepStrictEqual(f.recovery(), { state: 'open', since });
    assert.ok(pings() > 30);
  }),
);
