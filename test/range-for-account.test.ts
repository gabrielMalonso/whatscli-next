import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from 'baileys';
import {
  envelopes,
  fixture,
  group,
  ids,
  jid,
  removeForAccount,
  T,
  text,
} from './fixtures/message-range.js';
import type { Seed } from './fixtures/message-range.js';

// The range that WhatsApp Web sends has each message deleted only for the
// account at or after the boundary, and no system notice. All chats, IDs and
// times are fictional.

const ana = '200000000000301@lid';
const from = (id: string, time: number, participant?: string): Seed =>
  text(id, false, time, {
    key: { id, fromMe: false, ...(participant ? { participant } : {}) },
  });
const pin = (id: string, fromMe: boolean, time: number, by?: string): Seed => ({
  key: { id, fromMe, ...(by ? { participant: by } : {}) },
  messageTimestamp: time,
  message: {
    pinInChatMessage: {
      key: { id: 'in', fromMe: false },
      type: proto.Message.PinInChatMessage.Type.PIN_FOR_ALL,
    },
  },
});

test('incoming messages deleted only for the account after the boundary are cited, with their author, and do not set it', async () => {
  const f = fixture(
    group,
    [
      from('in', T, ana),
      text('reply', true, T + 5),
      from('gone-1', T + 10, ana),
      from('gone-2', T + 20, ana),
    ],
    removeForAccount(
      group,
      { id: 'gone-1', fromMe: false, participant: ana },
      { id: 'gone-2', fromMe: false, participant: ana },
    ),
  );
  try {
    for (const value of [false, true])
      assert.deepEqual(await f.mark('mark-read', value), {
        last: T,
        messages: [
          { id: 'in', fromMe: false, timestamp: T, participant: ana },
          { id: 'gone-2', fromMe: false, timestamp: T + 20, participant: ana },
          { id: 'gone-1', fromMe: false, timestamp: T + 10, participant: ana },
          { id: 'reply', fromMe: true, timestamp: T + 5 },
        ],
      });
    // The archive keeps its boundary at the newest second, whatever is there.
    const archive = await f.mark('archive', true);
    assert.equal(archive.last, T + 20);
    assert.deepEqual(ids(archive), ['gone-2']);
  } finally {
    await f.close();
  }
});

test('after a group deletion that names no author, unread goes back to the incoming message before it', async () => {
  const f = fixture(
    group,
    [from('in', T, ana), from('gone', T + 10, ana)],
    removeForAccount(group, { id: 'gone', fromMe: false }),
  );
  try {
    const range = await f.mark('mark-read', false);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['gone', 'in']);
  } finally {
    await f.close();
  }
});

test('an own message deleted only for the account is cited from the boundary on, and not before it', async () => {
  const f = fixture(
    jid,
    [
      text('own-before', true, T - 1),
      from('in', T),
      text('own-gone', true, T + 5),
    ],
    removeForAccount(
      jid,
      { id: 'own-before', fromMe: true },
      { id: 'own-gone', fromMe: true },
    ),
  );
  try {
    const range = await f.mark('mark-read', false);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['in', 'own-gone']);
  } finally {
    await f.close();
  }
});

test('pins, notices, failed sends and deleted originals are not cited, and the newest notice is told apart', async () => {
  const f = fixture(jid, [
    from('in', T),
    text('reply', true, T + 5),
    text('deleted', true, T + 6),
    envelopes.deletion('deletion', T + 7, 'deleted'),
    {
      ...text('failed', true, T + 8),
      status: proto.WebMessageInfo.Status.ERROR,
    },
    pin('own-pin', true, T + 9),
    pin('pin', false, T + 10),
    {
      key: { id: 'notice', fromMe: false },
      messageTimestamp: T + 11,
      messageStubType: proto.WebMessageInfo.StubType.E2E_ENCRYPTED,
    },
  ]);
  try {
    const range = await f.mark('mark-read', false);
    assert.equal(range.last, T);
    assert.equal(range.system, T + 11);
    assert.deepEqual(ids(range), ['deletion', 'in', 'reply']);
  } finally {
    await f.close();
  }
});

test('nothing from before the whole chat was deleted is cited', async () => {
  const f = fixture(
    jid,
    [
      from('in', T),
      from('gone', T + 5),
      pin('pin', false, T + 6),
      text('mine', true, T + 7),
    ],
    (store) => {
      removeForAccount(jid, { id: 'gone', fromMe: false })(store);
      store.observeChatDeletion(jid);
      store.observeMessage({
        key: { remoteJid: jid, id: 'own-new', fromMe: true },
        messageTimestamp: T + 9,
        message: { conversation: 'Fictional' },
      });
    },
  );
  try {
    assert.deepEqual(await f.mark('mark-read', false), {
      last: T + 9,
      messages: [{ id: 'own-new', fromMe: true, timestamp: T + 9 }],
    });
  } finally {
    await f.close();
  }
});

test('a deletion for everyone that was then deleted only for the account does not bring the original back', async () => {
  const f = fixture(
    jid,
    [
      from('in', T),
      text('own', true, T + 5),
      from('original', T + 10),
      {
        ...from('deletion', T + 12),
        message: {
          protocolMessage: {
            type: proto.Message.ProtocolMessage.Type.REVOKE,
            key: { id: 'original', fromMe: true },
          },
        },
      },
      {
        ...from('vote', T + 20),
        message: { pollUpdateMessage: { pollCreationMessageKey: { id: 'x' } } },
      },
    ],
    removeForAccount(jid, { id: 'deletion', fromMe: false }),
  );
  try {
    assert.deepEqual(await f.mark('mark-read', false), {
      last: T,
      messages: [
        { id: 'in', fromMe: false, timestamp: T },
        { id: 'deletion', fromMe: false, timestamp: T + 10 },
        { id: 'own', fromMe: true, timestamp: T + 5 },
      ],
    });
  } finally {
    await f.close();
  }
});

test('an older message without an author refuses nothing when what came after it left the range', async () => {
  const f = fixture(
    group,
    [
      from('anonymous', T),
      from('gone', T + 5, ana),
      pin('pin', false, T + 6, ana),
    ],
    removeForAccount(group, { id: 'gone', fromMe: false, participant: ana }),
  );
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['gone']);
  } finally {
    await f.close();
  }
});

test('a message deleted only for the account stays hidden, and written again takes no read back', async () => {
  const f = fixture(
    jid,
    [from('in', T), from('gone', T + 5)],
    removeForAccount(jid, { id: 'gone', fromMe: false }),
  );
  const chat = async () =>
    (await f.runtime.execute({ command: 'chat', jid })) as {
      unread: boolean;
      latestIncoming: object;
    };
  const shown = async () => [
    await f.runtime.execute({ command: 'messages', jid, limit: 9, offset: 0 }),
    await f.runtime.execute({
      command: 'incoming',
      jid,
      afterId: null,
      limit: 9,
    }),
    await f.runtime.execute({
      command: 'search',
      query: 'Fictional fixture',
      limit: 9,
      offset: 0,
    }),
    (await chat()).latestIncoming,
  ];
  try {
    const before = await shown();
    // Its text is nowhere, and a search finds only the other message.
    assert.equal(
      JSON.stringify(before).match(/Fictional fixture/g)?.length,
      3,
      JSON.stringify(before),
    );
    const answer = await f.runtime.execute({
      command: 'mark-read',
      value: true,
      jid,
      key: 'fictional-read',
    });
    assert.deepEqual(ids(f.sent.at(-1)!.range), ['gone', 'in']);
    assert.deepEqual(await shown(), before);
    const { request, localChat } = answer as {
      request: object;
      localChat: { unread: boolean };
    };
    assert.doesNotMatch(JSON.stringify(request), /gone/);
    assert.equal(localChat.unread, false);
    assert.doesNotMatch(
      JSON.stringify(await f.runtime.execute({ command: 'events', after: 0 })),
      /Fictional fixture/,
    );
    f.receive({ ...from('gone', T + 5) });
    assert.equal((await chat()).unread, false);
  } finally {
    await f.close();
  }
});
