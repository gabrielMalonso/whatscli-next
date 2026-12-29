import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { generateWAMessage, initAuthCreds, makeEventBuffer } from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import * as fc from 'fast-check';
import { pino } from 'pino';
import type { Command } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { appStateSeam, patchReply } from './fixtures/app-state.js';
import { tempDir } from './helpers.js';

/**
 * Random orders of messages, sends, archives, read marks and restarts. The seed is fixed, so a
 * run repeats; a failure prints the shortest sequence that breaks the rule. Try others with
 *
 *   SEQUENCE_SEED=7 SEQUENCE_RUNS=2000 pnpm test dist/test/sequences.test.js
 */
process.umask(0o077);
const options = {
  seed: Number(process.env.SEQUENCE_SEED ?? 20261228),
  numRuns: Number(process.env.SEQUENCE_RUNS ?? 300),
};
const chat = '12025550101@s.whatsapp.net';
const me = '12025550199:1@s.whatsapp.net';
const logger = pino({ level: 'silent' });

const outcome = fc.constantFrom('answered', 'unmatched', 'failed');
type Outcome = 'answered' | 'unmatched' | 'failed';
const key = fc.integer({ min: 0, max: 5 });
/** Seconds collide and go backwards on purpose. */
const second = fc.integer({ min: 0, max: 4 });
const step = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant('receive' as const),
      fromMe: fc.boolean(),
      second,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant('redeliver' as const),
      index: fc.nat(9),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({ do: fc.constant('send' as const), key, outcome }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant('ack' as const), index: fc.nat(9) }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant('mark' as const),
      command: fc.constantFrom('archive' as const, 'mark-read' as const),
      value: fc.boolean(),
      key,
      outcome,
    }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('seen' as const) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('restart' as const) }) },
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

async function play(
  t: TestContext,
  steps: readonly Step[],
  unarchive: boolean,
) {
  const directory = tempDir(t, 'sequences-');
  const creds = initAuthCreds();
  creds.me = { id: me, name: 'Fictional owner' };
  creds.accountSettings.unarchiveChats = unarchive;
  const seed = new Store(directory);
  seed.set('auth', 'creds', creds);
  seed.observeChat({ id: chat, archived: false, unreadCount: 0 });
  seed.close();

  let next: Outcome = 'answered';
  let version = 0;
  let calls = 0;
  const sent: string[] = [];
  const open = () => {
    const ev = makeEventBuffer(logger);
    const appState = appStateSeam();
    const runtime = createRuntime(
      { dataDir: directory, connect: true },
      (config) => {
        appState.connect(config);
        return {
          ev,
          ws: { isClosed: true },
          ...appState.one,
          appPatch: async (...[patch]: Parameters<WASocket['appPatch']>) => {
            calls++;
            if (next === 'failed') throw new Error('Fictional failure');
            version++;
            const answer = next === 'answered' ? version : version + 10;
            appState.reply(patch, version, patchReply(answer));
          },
          sendMessage: async (
            ...[jid, content, config]: Parameters<WASocket['sendMessage']>
          ) => {
            calls++;
            sent.push(config!.messageId!);
            if (next === 'failed') throw new Error('Fictional failure');
            return generateWAMessage(jid, content as { text: string }, {
              userJid: me,
              ...config,
              upload: () => Promise.reject(new Error('No real uploads')),
            });
          },
          end: () => ev.emit('connection.update', { connection: 'close' }),
        } as unknown as WASocket;
      },
    );
    runtime.start();
    ev.emit('connection.update', { connection: 'open' });
    return { ev, runtime };
  };

  let live = open();
  const close = async () => {
    await live.runtime.close();
    live.ev.destroy();
  };
  const view = async () => {
    const messages = await live.runtime.execute({
      command: 'messages',
      jid: chat,
      limit: 100,
      offset: 0,
    } as Command);
    return {
      chat: await live.runtime.execute({ command: 'chat', jid: chat }),
      messages,
    };
  };
  const received: WAMessage[] = [];
  const deliver = (message: WAMessage) =>
    live.ev.emit('messages.upsert', {
      messages: [structuredClone(message)],
      type: 'notify',
    });
  /** Operations that reached the SDK, by key: none may reach it again. */
  const invoked = new Map<string, { command: string; id: unknown }>();

  try {
    for (const action of steps) {
      if (action.do === 'receive') {
        const message: WAMessage = {
          key: {
            remoteJid: chat,
            id: `fictional-${received.length}`,
            fromMe: action.fromMe,
          },
          messageTimestamp: 1700000000 + action.second,
          message: { conversation: `Fictional ${received.length}` },
        };
        received.push(message);
        deliver(message);
      } else if (action.do === 'redeliver') {
        const message = received[action.index];
        if (!message) continue;
        const before = await view();
        deliver(message);
        assert.deepEqual(await view(), before, 'a redelivery changed the chat');
      } else if (action.do === 'ack') {
        const id = sent[action.index];
        if (id)
          live.ev.emit('messages.update', [
            {
              key: { remoteJid: chat, id, fromMe: true },
              update: { status: 2 },
            },
          ]);
      } else if (action.do === 'seen') {
        // Another device read the chat.
        live.ev.emit('chats.update', [{ id: chat, unreadCount: 0 }]);
      } else if (action.do === 'restart') {
        const before = await view();
        await close();
        live = open();
        assert.deepEqual(await view(), before, 'a restart changed the chat');
      } else {
        const command =
          action.do === 'send'
            ? { command: 'send', jid: chat, text: 'Fictional' }
            : { command: action.command, jid: chat, value: action.value };
        const name = `key-${action.key}`;
        const payload = JSON.stringify(command);
        const earlier = invoked.get(name);
        const callsBefore = calls;
        next = action.outcome;
        const result = (await live.runtime
          .execute({ ...command, key: name } as Command)
          .catch((error: unknown) => error)) as {
          code?: string;
          messageId?: unknown;
        };
        if (!earlier) {
          assert.ok(calls <= callsBefore + 1, 'one command, one SDK call');
          if (calls > callsBefore)
            invoked.set(name, { command: payload, id: result.messageId });
          continue;
        }
        assert.equal(calls, callsBefore, 'a used key reached the SDK again');
        if (earlier.command === payload)
          assert.equal(result.messageId, earlier.id, 'the same intent');
        else assert.equal(result.code, 'KEY_CONFLICT');
      }
    }
    assert.equal(new Set(sent).size, sent.length, 'a message ID was reused');
  } finally {
    await close();
  }
}

test('no order of events repeats an operation, and restarts and redeliveries change nothing', async (t) => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(step, { maxLength: 14 }),
      fc.boolean(),
      (steps, unarchive) => play(t, steps, unarchive),
    ),
    options,
  );
});

test('a redelivery keeps the order of messages of the same second', (t) => {
  const store = new Store(tempDir(t, 'sequences-'));
  const message = (id: string): WAMessage => ({
    key: { remoteJid: chat, id, fromMe: false },
    messageTimestamp: 1700000000,
    message: { conversation: `Fictional ${id}` },
  });
  const order = () => store.messages(chat).map(({ key }) => key.id);
  try {
    for (const id of ['first', 'second'])
      store.observeMessage(message(id), true, 'notify');
    const before = order();
    store.observeMessage(message('first'), true, 'notify');
    assert.deepEqual(order(), before);
    const { key } = message('first');
    store.updateMessage({ key, update: { status: 3 } });
    assert.deepEqual(order(), before);
    // A search finds the row at the same place.
    assert.deepEqual(
      store.search('Fictional', 10, 0).map((found) => found.key.id),
      before,
    );
  } finally {
    store.close();
  }
});
