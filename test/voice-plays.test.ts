import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { BinaryNode, WAMessage, WASocket } from 'baileys';
import { Observability } from '../src/observability.js';
import { recordChatEvents } from '../src/runtime-chat-events.js';
import { Store } from '../src/store.js';
import { tempDir } from './helpers.js';
import { bob, fixture, group, lid, me, pn } from './fixtures/send-runtime.js';
import { jids, offlineSdk, stanza, T0 } from './sdk-shapes/harness.js';

process.umask(0o077);
const { READ, PLAYED } = proto.WebMessageInfo.Status;
const base = 1700000000;
const myLid = '900000000000299@lid';

const voice = (
  jid: string,
  id: string,
  extra: Partial<WAMessage> = {},
): WAMessage => ({
  key: {
    remoteJid: jid,
    id,
    fromMe: false,
    ...(jid === group ? { participant: bob } : {}),
  },
  messageTimestamp: base + 10,
  message: { audioMessage: { ptt: true, seconds: 3 } },
  ...extra,
});

function open(options: Parameters<typeof fixture>[0] = {}) {
  const f = fixture(options);
  return {
    ...f,
    arrive: (message: WAMessage, extra: { requestId?: string } = {}) =>
      f.ev.emit('messages.upsert', {
        type: 'notify',
        messages: [message],
        ...extra,
      }),
    history: (...messages: WAMessage[]) =>
      f.ev.emit('messaging-history.set', {
        chats: [],
        contacts: [],
        messages,
        isLatest: false,
      }),
    /** A receipt as the server sends it: more than one ID go in a list. */
    played(
      attrs: Record<string, string>,
      type = 'played-self',
      more: string[] = [],
    ) {
      const items = more.map((id) => ({ tag: 'item', attrs: { id } }));
      const node: BinaryNode = {
        tag: 'receipt',
        attrs: { t: String(base + 20), type, ...attrs },
        ...(more.length
          ? { content: [{ tag: 'list', attrs: {}, content: items }] }
          : {}),
      };
      f.ws.emit(`CB:receipt,type:${type}`, node);
    },
    row: async (jid: string, id: string) =>
      (await f.rows(jid)).find((row) => row.id === id) as
        { heard?: boolean; status: number | null } | undefined,
    heard: async (jid: string, id: string) =>
      ((await f.rows(jid)).find((row) => row.id === id) as { heard?: boolean })
        .heard,
    plays: async () =>
      (
        (await f.runtime.execute({
          command: 'events',
          after: 0,
          kind: 'messages.update',
        })) as { data: unknown }[]
      ).map(({ data }) => data),
  };
}

test('a received voice message is not heard until a device of the account plays it', async () => {
  const f = open({
    seed: (store) => store.observeMapping(pn, lid, 'lid-mapping.update'),
  });
  try {
    f.arrive(voice(lid, 'one'));
    f.arrive(voice(lid, 'two'));
    f.arrive(voice(group, 'in-group'));
    for (const [jid, id] of [
      [lid, 'one'],
      [lid, 'two'],
      [group, 'in-group'],
    ] as const)
      assert.equal(await f.heard(jid, id), false, id);

    // Another person's receipt, and one with no chat, say nothing.
    f.played({ id: 'one', from: lid, recipient: lid }, 'played');
    f.played({ id: 'in-group', from: group, participant: bob }, 'played');
    f.played({ id: 'one', from: me });
    assert.equal(await f.heard(lid, 'one'), false);
    assert.equal(await f.heard(group, 'in-group'), false);
    assert.deepEqual(await f.plays(), []);

    // Under the number, for a message stored under the LID; two at once.
    f.played({ id: 'one', from: me, recipient: pn }, 'played-self', ['two']);
    f.played({ id: 'in-group', from: group, participant: myLid }, 'played');
    const update = (remoteJid: string, id: string) => ({
      key: { remoteJid, id, fromMe: false },
      status: PLAYED,
    });
    const told = [
      [update(pn, 'one'), update(pn, 'two')],
      [update(group, 'in-group')],
    ];
    assert.deepEqual(await f.plays(), told);
    for (const [jid, id] of [
      [lid, 'one'],
      [lid, 'two'],
      [group, 'in-group'],
    ] as const)
      assert.equal(await f.heard(jid, id), true, id);

    // Again, the message again, and an older copy: it stays, and nothing is told.
    f.played({ id: 'one', from: me, recipient: lid });
    f.arrive(voice(lid, 'one'));
    f.history(voice(lid, 'one', { status: READ }));
    assert.equal(await f.heard(lid, 'one'), true);
    assert.deepEqual(await f.plays(), told);
    // Nor when the pair of the person is no longer proven.
    const other = '12025550102@s.whatsapp.net';
    f.ev.emit('lid-mapping.update', { pn: other, lid });
    assert.equal(await f.heard(lid, 'one'), true);
  } finally {
    await f.close();
  }
});

test('a play known before the message stays, and a deleted message says nothing', async () => {
  const f = open();
  try {
    f.played({ id: 'live', from: myLid, recipient: lid });
    f.played({ id: 'old', from: myLid, recipient: lid });
    f.arrive(voice(lid, 'live'));
    f.history(voice(lid, 'old', { status: READ }));
    assert.equal(await f.heard(lid, 'live'), true);
    assert.equal(await f.heard(lid, 'old'), true);
    f.ev.emit('messages.delete', { keys: [voice(lid, 'live').key] });
    assert.equal(await f.heard(lid, 'live'), undefined);
  } finally {
    await f.close();
  }
});

test('the history of the phone says which were played, and without its word it is unknown', async () => {
  const f = open({
    // Stored by a build that dropped the receipts.
    seed: (store) => {
      store.observeMessage(voice(lid, 'older-unknown'));
      store.observeMessage(voice(lid, 'older-read', { status: READ }));
      store.observeMessage(voice(lid, 'older-played', { status: PLAYED }));
    },
  });
  try {
    f.history(
      voice(lid, 'read', { status: READ }),
      voice(lid, 'played', { status: PLAYED }),
      voice(lid, 'silent'),
      voice(group, 'view-once', {
        status: READ,
        message: {
          viewOnceMessageV2: { message: voice(lid, 'x').message! },
        },
      }),
    );
    // A copy asked from the phone is no arrival, and neither is a redelivery.
    f.arrive(voice(lid, 'copy'), { requestId: 'fictional' });
    f.arrive(voice(lid, 'older-unknown'));
    // Only a received voice message has it.
    f.arrive({
      ...voice(lid, 'own'),
      key: { remoteJid: lid, id: 'own', fromMe: true },
    });
    f.arrive(voice(lid, 'song', { message: { audioMessage: { seconds: 3 } } }));
    const rows = (await f.rows(lid)) as { id: string; heard?: boolean }[];
    const heard = Object.fromEntries(
      rows.flatMap(({ id, heard }) =>
        heard === undefined ? [] : [[id, heard]],
      ),
    );
    assert.deepEqual(heard, {
      'older-played': true,
      read: false,
      played: true,
    });
    assert.equal(await f.heard(group, 'view-once'), false);
  } finally {
    await f.close();
  }
});

test('"not heard" lasts through a restart, but not an older build or another link', async () => {
  let f = open();
  const reopen = async (change?: (store: Store) => void) => {
    await f.close();
    if (change) {
      const store = new Store(f.directory);
      change(store);
      store.close();
    }
    f = open({ directory: f.directory });
  };
  try {
    f.arrive(voice(lid, 'one'));
    f.arrive(voice(lid, 'two'));
    f.played({ id: 'two', from: me, recipient: lid });
    await reopen();
    assert.equal(await f.heard(lid, 'one'), false);
    // An older build journals its connections without the mark.
    await reopen((store) => store.event('connection', { connection: 'open' }));
    assert.equal(await f.heard(lid, 'one'), undefined);
    assert.equal(await f.heard(lid, 'two'), true);
    f.arrive(voice(lid, 'three'));
    assert.equal(await f.heard(lid, 'three'), false);
    await reopen((store) => {
      const creds = store.get<{ me: { id: string } }>('auth', 'creds')!;
      creds.me.id = me.replace(':7@', ':8@');
      store.set('auth', 'creds', creds);
    });
    assert.equal(await f.heard(lid, 'three'), undefined);
    assert.equal(await f.heard(lid, 'two'), true);
  } finally {
    await f.close();
  }
});

test('what waited for a reconnection is heard at once when its receipt came along', async (t) => {
  const sdk = await offlineSdk();
  const store = new Store(tempDir(t));
  store.voicePlays.device = () => jids.meDevicePn;
  recordChatEvents(sdk.sock as WASocket, {
    store,
    persist: (action) => action(),
    issue: () => {},
    isOwner: () => true,
    me: () => sdk.creds.me,
    observability: new Observability(store.directory, 'runtime'),
    media: { pictures: { notice: () => {} }, stickerAnswer: () => {} },
    withDeletionAuthors: (event) => event,
  });
  /** Each answer a client could have had since the message was stored. */
  const seen: Record<string, (boolean | undefined)[]> = {};
  const look = () => {
    for (const { id, heard } of store
      .messageViews(store.messages(jids.anaLid, 100))
      .map((view) => view as { id: string; heard?: boolean }))
      (seen[id] ??= []).push(heard);
  };
  sdk.sock.ev.on('messages.upsert', look);
  try {
    const ana = await sdk.device(jids.meDeviceLid);
    const message = async (id: string) =>
      stanza(
        ana,
        jids.meDeviceLid,
        {
          id,
          from: jids.anaLid,
          sender_pn: jids.anaPn,
          addressing_mode: 'lid',
          t: String(T0),
          type: 'media',
          offline: '1',
        },
        { audioMessage: { ptt: true, seconds: 3 } },
      );
    const receipt = (id: string): BinaryNode => ({
      tag: 'receipt',
      attrs: {
        id,
        from: jids.meLid,
        recipient: jids.anaLid,
        type: 'played-self',
        t: String(T0 + 5),
        offline: '1',
      },
    });
    // One burst after the reconnection: the message, then its receipt.
    await Promise.all([
      sdk.receive(await message('BURST')),
      sdk.receive(receipt('BURST')),
    ]);
    look();
    assert.ok(seen.BURST!.length >= 2);
    assert.ok(seen.BURST!.every((heard) => heard === true));
    // The receipt in a later burst: not heard only until it comes.
    await sdk.receive(await message('LATER'));
    look();
    assert.equal(seen.LATER!.at(-1), false);
    await sdk.receive(receipt('LATER'));
    look();
    assert.equal(seen.LATER!.at(-1), true);
    // The SDK itself still says nothing of it: without that, this file is not needed.
    assert.ok(!sdk.events.some(({ event }) => event === 'messages.update'));
  } finally {
    await sdk.close();
    store.close();
  }
});
