import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeEventBuffer, processSyncAction } from 'baileys';
import type { ChatMutation, WAMessage, WASocket } from 'baileys';
import { pino } from 'pino';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { appStateSeam } from './fixtures/app-state.js';
import { tempDir } from './helpers.js';

process.umask(0o077);
// Fictional identities only.
const group = '120363000000000077@g.us';
const person = '900000000000201@lid';
const author = '900000000000202@lid';
const authorPn = '12025550102@s.whatsapp.net';
const other = '900000000000203@lid';

const message = (
  jid: string,
  id: string,
  key: Partial<WAMessage['key']> = {},
  extra: Partial<WAMessage> = {},
): WAMessage => ({
  key: { remoteJid: jid, id, fromMe: false, ...key },
  messageTimestamp: 1700000000,
  message: { conversation: `Fictional ${id}` },
  ...extra,
});

/** A runtime whose other device deletes messages only for the account. */
function running(t: Parameters<typeof tempDir>[0], seeds: WAMessage[]) {
  const directory = tempDir(t);
  const store = new Store(directory);
  store.observeMapping(authorPn, author, 'lid-mapping.update');
  for (const seed of seeds) store.observeMessage(seed);
  store.close();
  const ev = makeEventBuffer(pino({ level: 'silent' }));
  const appState = appStateSeam();
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      appState.connect(config);
      return {
        ev,
        ws: { isClosed: true },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  return {
    ev,
    /** The notice, then the event the pinned SDK makes of the same record. */
    remove(...index: string[]) {
      const mutation = {
        index: ['deleteMessageForMe', ...index],
        syncAction: {
          value: {
            deleteMessageForMeAction: {
              deleteMedia: false,
              messageTimestamp: 1700000000,
            },
          },
        },
      } as ChatMutation;
      appState.sync(1, [mutation]);
      processSyncAction(mutation, ev, { id: authorPn });
    },
    texts: async (jid: string) =>
      Object.fromEntries(
        (
          (await runtime.execute({
            command: 'messages',
            jid,
            limit: 100,
            offset: 0,
          })) as { id: string; participant: string | null; text: string }[]
        ).map(({ id, text, participant }) => [
          id === 'twice' ? `${id} ${participant}` : id,
          text,
        ]),
      ),
    events: async () =>
      JSON.stringify(
        await runtime.execute({ command: 'events', after: 0 } as never),
      ),
    async close() {
      await runtime.close();
      ev.destroy();
    },
  };
}

test('a message deleted only for the account on another device disappears, in every observed form', async (t) => {
  const f = running(t, [
    message(person, 'theirs'),
    message(person, 'mine', { fromMe: true }),
    message(group, 'theirs', { participant: author }),
    message(group, 'mine', { fromMe: true }),
    message(group, 'kept', { participant: author }),
  ]);
  try {
    f.remove(group, 'theirs', '0', author);
    f.remove(group, 'mine', '1', '0');
    f.remove(person, 'theirs', '0', '0');
    f.remove(person, 'mine', '1', '0');
    assert.deepEqual(await f.texts(group), {
      theirs: null,
      mine: null,
      kept: 'Fictional kept',
    });
    assert.deepEqual(await f.texts(person), { theirs: null, mine: null });
    assert.doesNotMatch(await f.events(), /message-deletion-unknown/);
  } finally {
    await f.close();
  }
});

test('the author is matched with the stored one, and never guessed', async (t) => {
  const device = author.replace('@', ':5@');
  const f = running(t, [
    message(group, 'device', { participant: device }),
    message(group, 'history', {}, { participant: device }),
    message(group, 'number', { participant: authorPn }),
    message(group, 'twice', { participant: author }),
    message(group, 'twice', { participant: other }),
    message(group, 'stranger', { participant: other }),
    message(group, 'nobody', { participant: other }),
  ]);
  try {
    for (const id of ['device', 'history', 'number', 'twice', 'stranger'])
      f.remove(group, id, '0', author);
    f.remove(group, 'nobody', '0', '0');
    // It can also come before the message itself.
    f.remove(group, 'late', '0', author);
    f.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [message(group, 'late', { participant: author })],
    });
    assert.deepEqual(await f.texts(group), {
      device: null,
      history: null,
      number: null,
      [`twice ${author}`]: null,
      [`twice ${other}`]: 'Fictional twice',
      stranger: 'Fictional stranger',
      nobody: 'Fictional nobody',
      late: null,
    });
    const unknown = (await f.events()).match(/message-deletion-unknown/g);
    assert.equal(unknown?.length, 2);
  } finally {
    await f.close();
  }
});
