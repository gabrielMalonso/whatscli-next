import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeEventBuffer, processSyncAction, proto } from 'baileys';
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
  const open = () => ({
    ev: makeEventBuffer(pino({ level: 'silent' })),
    appState: appStateSeam(),
  });
  const sockets: ReturnType<typeof open>[] = [];
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      const socket = open();
      const { ev } = socket;
      sockets.push(socket);
      socket.appState.connect(config);
      return {
        ev,
        ws: { isClosed: true },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  const online = () =>
    sockets.at(-1)!.ev.emit('connection.update', { connection: 'open' });
  runtime.start();
  online();
  const record = (index: string[]) =>
    ({
      index: ['deleteMessageForMe', ...index],
      syncAction: {
        value: {
          deleteMessageForMeAction: {
            deleteMedia: false,
            messageTimestamp: 1700000000,
          },
        },
      },
    }) as ChatMutation;
  /** Only the notice; the SDK's event may never come. */
  const announce = (...index: string[]) =>
    sockets.at(-1)!.appState.sync(1, [record(index)]);
  return {
    announce,
    /** The notice, then the event the pinned SDK makes of the same record. */
    remove(...index: string[]) {
      announce(...index);
      processSyncAction(record(index), sockets.at(-1)!.ev, { id: authorPn });
    },
    receive: (...messages: WAMessage[]) =>
      sockets.at(-1)!.ev.emit('messages.upsert', { type: 'notify', messages }),
    async reconnect() {
      await runtime.execute({ command: 'reconnect' });
      online();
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
          ['twice', 'number'].includes(id) ? `${id} ${participant}` : id,
          text,
        ]),
      ),
    events: async () =>
      JSON.stringify(
        await runtime.execute({ command: 'events', after: 0 } as never),
      ),
    async close() {
      await runtime.close();
      for (const { ev } of sockets) ev.destroy();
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
    message(group, 'strange-device', { participant: other }),
    message(group, 'strange-form', { participant: other }),
  ]);
  try {
    for (const id of ['device', 'history', 'number', 'twice', 'stranger'])
      f.remove(group, id, '0', author);
    // An author in a form not expected is still an author, and not this one.
    f.remove(group, 'strange-device', '0', device);
    f.remove(group, 'strange-form', '0', author.replace('@', '@hosted.'));
    // It can also come before the message itself.
    f.remove(group, 'late', '0', author);
    f.receive(message(group, 'late', { participant: author }));
    // A later copy under the author's other form does not bring it back.
    f.receive(message(group, 'number', { participant: author }));
    assert.deepEqual(await f.texts(group), {
      device: null,
      history: null,
      [`number ${authorPn}`]: null,
      [`number ${author}`]: null,
      [`twice ${author}`]: null,
      [`twice ${other}`]: 'Fictional twice',
      stranger: 'Fictional stranger',
      'strange-device': 'Fictional strange-device',
      'strange-form': 'Fictional strange-form',
      late: null,
    });
    const unknown = (await f.events()).match(/message-deletion-unknown/g);
    assert.equal(unknown?.length, 3);
  } finally {
    await f.close();
  }
});

test('a deletion that names no author reaches the only received message with that ID in the group', async (t) => {
  const f = running(t, [
    message(group, 'single', { participant: author }),
    message(group, 'copy', {}, { participant: author }),
    message(group, 'number', { participant: authorPn }),
    message(group, 'twice', { participant: author }),
    message(group, 'twice', { participant: other }),
    message(group, 'mine', { fromMe: true }),
    message(person, 'elsewhere'),
  ]);
  try {
    for (const id of [
      'single',
      'copy',
      'number',
      'twice',
      'mine',
      'elsewhere',
      'none',
    ])
      f.remove(group, id, '0', '0');
    // A later copy under the author's other form does not bring it back.
    f.receive(message(group, 'number', { participant: author }));
    // It came before its message, so nothing says whose it was.
    f.receive(message(group, 'none', { participant: author }));
    assert.deepEqual(await f.texts(group), {
      single: null,
      copy: null,
      [`number ${authorPn}`]: null,
      [`number ${author}`]: null,
      [`twice ${author}`]: 'Fictional twice',
      [`twice ${other}`]: 'Fictional twice',
      mine: 'Fictional mine',
      none: 'Fictional none',
    });
    assert.deepEqual(await f.texts(person), {
      elsewhere: 'Fictional elsewhere',
    });
    const unknown = (await f.events()).match(/message-deletion-unknown/g);
    assert.equal(unknown?.length, 4);
  } finally {
    await f.close();
  }
});

test('a deletion for everyone that names no author still deletes nothing', async (t) => {
  const f = running(t, [message(group, 'single', { participant: author })]);
  try {
    const revoke = proto.Message.ProtocolMessage.Type.REVOKE;
    f.receive(
      message(
        group,
        'envelope',
        {},
        {
          message: {
            protocolMessage: {
              type: revoke,
              key: { remoteJid: group, id: 'single', fromMe: false },
            },
          },
        },
      ),
      message(
        group,
        'single',
        {},
        {
          message: null,
          messageStubType: proto.WebMessageInfo.StubType.REVOKE,
        },
      ),
    );
    assert.equal((await f.texts(group)).single, 'Fictional single');
    assert.match(await f.events(), /message-deletion-unknown/);
  } finally {
    await f.close();
  }
});

test('an author announced on a closed connection does not answer for a later record', async (t) => {
  const f = running(t, [
    message(group, 'twice', { participant: author }),
    message(group, 'twice', { participant: other }),
  ]);
  try {
    f.announce(group, 'twice', '0', author);
    await f.reconnect();
    f.remove(group, 'twice', '0', '0');
    assert.deepEqual(await f.texts(group), {
      [`twice ${author}`]: 'Fictional twice',
      [`twice ${other}`]: 'Fictional twice',
    });
    assert.match(await f.events(), /message-deletion-unknown/);
    f.remove(group, 'twice', '0', author);
    assert.deepEqual(await f.texts(group), {
      [`twice ${author}`]: null,
      [`twice ${other}`]: 'Fictional twice',
    });
  } finally {
    await f.close();
  }
});
