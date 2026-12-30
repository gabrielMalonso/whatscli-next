import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { proto } from 'baileys';
import { CommandError } from '../src/errors.js';
import { Store } from '../src/store.js';
import {
  envelopes,
  fixture,
  group,
  ids,
  incoming,
  jid,
  own,
  T,
  text,
  webOutcome,
  webRange,
} from './fixtures/message-range.js';
import type { Entry, Range } from './fixtures/message-range.js';

// read/unread cite the range WhatsApp Web sends (constructMessageRange), and
// archive one that encloses it, or WhatsApp Web discards the change. All chats,
// IDs and times are fictional.

test('two replies stored a second apart both enter the range, so WhatsApp Web applies read and unread', async () => {
  // Four incoming messages, an edit envelope stored as incoming, then two
  // replies the CLI stored with its send clock (T and T+1); the server
  // stamped both T+1, as WhatsApp Web shows them.
  const f = fixture(jid, [
    text('in-1', false, T - 256),
    text('in-2', false, T - 250),
    text('in-3', false, T - 230),
    text('in-4', false, T - 221),
    {
      key: { id: 'in-3-edit', fromMe: false },
      messageTimestamp: T - 216,
      message: {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
          key: { remoteJid: jid, id: 'in-3', fromMe: false },
          editedMessage: { conversation: 'Fictional edit' },
        },
      },
    },
    text('reply-1', true, T),
    text('reply-2', true, T + 1),
  ]);
  try {
    const web = webRange([
      { id: 'in-4', fromMe: false, timestamp: T - 221 },
      { id: 'reply-1', fromMe: true, timestamp: T + 1 },
      { id: 'reply-2', fromMe: true, timestamp: T + 1 },
    ]);
    for (const value of [true, false]) {
      const range = await f.mark('mark-read', value);
      assert.equal(range.last, T - 221);
      assert.deepEqual(ids(range), ['in-4', 'reply-1', 'reply-2']);
      assert.deepEqual(
        range.messages.find((entry) => entry.id === 'reply-1'),
        { id: 'reply-1', fromMe: true, timestamp: T },
      );
      assert.equal(webOutcome(range, web), 'applied');
    }
    // The newest second alone, which the CLI sent before, cites only reply-2,
    // and WhatsApp Web discards it.
    const newestSecond: Range = {
      last: T + 1,
      messages: [{ id: 'reply-2', fromMe: true, timestamp: T + 1 }],
    };
    assert.equal(webOutcome(newestSecond, web), 'discarded');
  } finally {
    await f.close();
  }
});

test('the newest message is incoming: every incoming message of that second, no older reply', async () => {
  const f = fixture(jid, [
    text('reply', true, T - 30),
    text('in-old', false, T - 5),
    text('in-a', false, T),
    text('in-b', false, T),
    text('in-c', false, T),
  ]);
  try {
    const range = await f.mark('mark-read', false);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['in-a', 'in-b', 'in-c']);
    assert.equal(
      webOutcome(
        range,
        webRange([
          { id: 'in-a', fromMe: false, timestamp: T },
          { id: 'in-b', fromMe: false, timestamp: T },
          { id: 'in-c', fromMe: false, timestamp: T },
        ]),
      ),
      'applied',
    );
  } finally {
    await f.close();
  }
});

test('a reply stored up to 2 s before the newest incoming message enters; without that margin WhatsApp Web discards the mark', async () => {
  // reply-near was stored at T-1 by the send clock; the server stamped it T,
  // the same second as the incoming message. reply-far is really older.
  const f = fixture(jid, [
    text('reply-far', true, T - 2),
    text('reply-near', true, T - 1),
    text('in', false, T),
  ]);
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['in', 'reply-far', 'reply-near']);
    const web = webRange([
      { id: 'reply-far', fromMe: true, timestamp: T - 2 },
      { id: 'reply-near', fromMe: true, timestamp: T },
      { id: 'in', fromMe: false, timestamp: T },
    ]);
    // The extra older reply does not matter; the near one is required.
    assert.equal(webOutcome(range, web), 'applied');
    const withoutMargin: Range = {
      last: T,
      messages: range.messages.filter(
        (entry) => !entry.fromMe || entry.timestamp >= T,
      ),
    };
    assert.equal(webOutcome(withoutMargin, web), 'discarded');
  } finally {
    await f.close();
  }
});

test('an incoming message the CLI has not stored keeps the range discarded', async () => {
  const f = fixture(jid, [text('in-1', false, T - 10), text('reply', true, T)]);
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(
      webOutcome(
        range,
        webRange([
          { id: 'in-1', fromMe: false, timestamp: T - 10 },
          { id: 'reply', fromMe: true, timestamp: T },
          { id: 'in-unseen', fromMe: false, timestamp: T + 5 },
        ]),
      ),
      'discarded',
    );
  } finally {
    await f.close();
  }
});

test('a group range names each incoming author, normalized, also from history sync', async () => {
  const f = fixture(group, [
    text('g-in-1', false, T, {
      key: {
        id: 'g-in-1',
        fromMe: false,
        participant: '200000000000301:7@lid',
      },
    }),
    // History sync can carry the author on the message only.
    {
      ...text('g-in-2', false, T),
      participant: '200000000000302@lid',
    },
    text('g-reply', true, T + 3),
  ]);
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(range.last, T);
    assert.deepEqual(
      [...range.messages].sort((a, b) => a.id.localeCompare(b.id)),
      [
        {
          id: 'g-in-1',
          fromMe: false,
          timestamp: T,
          participant: '200000000000301@lid',
        },
        {
          id: 'g-in-2',
          fromMe: false,
          timestamp: T,
          participant: '200000000000302@lid',
        },
        { id: 'g-reply', fromMe: true, timestamp: T + 3 },
      ],
    );
  } finally {
    await f.close();
  }
});

test('a group incoming message without a recorded author is refused before any intent', async () => {
  const f = fixture(group, [text('g-anonymous', false, T)]);
  try {
    await assert.rejects(
      f.runtime.execute({
        command: 'mark-read',
        value: true,
        jid: group,
        key: 'fictional-anonymous',
      }),
      (error) =>
        error instanceof CommandError &&
        error.code === 'PRECONDITION_FAILED' &&
        error.details?.reason === 'incomplete-message-key',
    );
    assert.equal(f.sent.length, 0);
    assert.equal(
      await f.runtime.execute({
        command: 'request',
        key: 'fictional-anonymous',
      }),
      null,
    );
  } finally {
    await f.close();
  }
});

test('without incoming messages the newest own message sets the boundary', async () => {
  const f = fixture(jid, [
    text('own-old', true, T - 60),
    text('own-1', true, T - 1),
    text('own-2', true, T),
    // WhatsApp Web has no row for a reaction, and has this deletion at the time
    // of its older original. The edit is listed, but does not move the boundary.
    text('own-reaction', true, T + 60, {
      message: {
        reactionMessage: {
          text: '👍',
          key: { remoteJid: jid, id: 'own-2', fromMe: true },
        },
      },
    }),
    envelopes.deletion('own-deletion', T + 61, 'own-old'),
    envelopes['encrypted edit']('own-edit', T + 62, 'own-1'),
  ]);
  try {
    const range = await f.mark('mark-read', false);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['own-1', 'own-2', 'own-edit']);
  } finally {
    await f.close();
  }
});

test('a range lists the newest first, and what a read leaves out past 1000 is the oldest of our own', () => {
  const store = new Store(mkdtempSync(join(tmpdir(), 'whatscli-range-')));
  const listed = (
    range: proto.SyncActionValue.ISyncActionMessageRange | null,
  ) => (range?.messages ?? []).map(({ key }) => key?.id);
  try {
    store.transaction(() => {
      for (const one of [
        text('in-1', false, T),
        ...Array.from({ length: 1000 }, (_, n) =>
          text(`own-${n}`, true, T + n),
        ),
        text('in-2', false, T),
      ])
        store.observeMessage(
          { ...one, key: { ...one.key, remoteJid: jid } },
          false,
        );
    });
    assert.deepEqual(listed(store.ranges.chatReadRange(jid)), [
      'in-2',
      'in-1',
      ...Array.from({ length: 998 }, (_, n) => `own-${999 - n}`),
    ]);
    store.observeMessage(
      {
        ...text('own-last', true, T + 999),
        key: { id: 'own-last', fromMe: true, remoteJid: jid },
      },
      false,
    );
    assert.deepEqual(listed(store.ranges.chatArchiveRange(jid)), [
      'own-last',
      'own-999',
      'own-998',
      'own-997',
    ]);
  } finally {
    store.close();
  }
});

test('reactions and system stubs stay out; own deletions and undecryptable messages are listed', async () => {
  const f = fixture(jid, [
    text('in-old', false, T - 30),
    {
      key: { id: 'in-ciphertext', fromMe: false },
      messageTimestamp: T - 10,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    },
    text('reply', true, T - 5),
    {
      key: { id: 'in-reaction', fromMe: false },
      messageTimestamp: T,
      message: {
        reactionMessage: {
          key: { remoteJid: jid, id: 'reply', fromMe: true },
          text: '👍',
        },
      },
    },
    {
      key: { id: 'in-stub', fromMe: false },
      messageTimestamp: T + 1,
      messageStubType: proto.WebMessageInfo.StubType.E2E_ENCRYPTED,
    },
    {
      key: { id: 'own-reaction', fromMe: true },
      messageTimestamp: T + 2,
      message: {
        reactionMessage: {
          key: { remoteJid: jid, id: 'in-old', fromMe: false },
          text: '👍',
        },
      },
    },
    {
      key: { id: 'own-revoke', fromMe: true },
      messageTimestamp: T + 3,
      message: {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.REVOKE,
          key: { remoteJid: jid, id: 'reply', fromMe: true },
        },
      },
    },
    {
      key: { id: 'own-stub', fromMe: true },
      messageTimestamp: T + 4,
      messageStubType: proto.WebMessageInfo.StubType.E2E_ENCRYPTED,
    },
    // Deleted before this device got it from the history.
    {
      key: { id: 'own-deleted', fromMe: true },
      messageTimestamp: T + 4,
      messageStubType: proto.WebMessageInfo.StubType.REVOKE,
    },
    // Sent from the phone, undecryptable here; WhatsApp Web has its content.
    {
      key: { id: 'own-ciphertext', fromMe: true },
      messageTimestamp: T + 5,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    },
  ]);
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(range.last, T - 10);
    assert.deepEqual(ids(range), [
      'in-ciphertext',
      'own-ciphertext',
      'own-deleted',
      'own-revoke',
    ]);
  } finally {
    await f.close();
  }
});

for (const [name, stored, web, last, cited, outcome] of [
  [
    'two own sends in a row, the first stored a second early',
    [own('a', T - 1), own('b', T)],
    [own('a', T), own('b', T)],
    T,
    ['a', 'b'],
    'applied',
  ],
  [
    'two own sends in a row, both stored a second early',
    [own('a', T - 1), own('b', T - 1)],
    [own('a', T), own('b', T)],
    T - 1,
    ['a', 'b'],
    'applied',
  ],
  [
    'an own send that the CLI does not have',
    [own('b', T - 1)],
    [own('a', T), own('b', T)],
    T - 1,
    ['b'],
    'discarded',
  ],
  [
    'an older own message that WhatsApp Web has too',
    [own('older', T - 2), own('b', T)],
    [own('older', T - 2), own('b', T)],
    T,
    ['b', 'older'],
    'applied',
  ],
  [
    'an older own message that WhatsApp Web does not have',
    [own('older', T - 2), own('b', T)],
    [own('b', T)],
    T,
    ['b', 'older'],
    'applied',
  ],
  [
    'an own message past the margin',
    [own('older', T - 3), own('b', T)],
    [own('older', T - 3), own('b', T)],
    T,
    ['b'],
    'applied',
  ],
  [
    'an own send stored a second before an incoming message of its second',
    [own('b', T - 1), incoming('i', T)],
    [incoming('i', T), own('b', T)],
    T,
    ['b', 'i'],
    'applied',
  ],
  [
    'an own send before a later incoming message',
    [own('b', T + 4), incoming('i', T + 5)],
    [own('b', T + 4), incoming('i', T + 5)],
    T + 5,
    ['b', 'i'],
    'applied',
  ],
  [
    'an older incoming message inside the margin stays out',
    [incoming('i', T - 1), own('b', T)],
    [incoming('i', T - 1), own('b', T)],
    T,
    ['b'],
    'applied',
  ],
  [
    'an incoming message that the CLI does not have',
    [own('b', T)],
    [own('b', T), incoming('i', T + 5)],
    T,
    ['b'],
    'discarded',
  ],
] as [string, Entry[], Entry[], number, string[], string][]) {
  test(`archive range: ${name}`, async () => {
    const f = fixture(
      jid,
      stored.map(({ id, fromMe, timestamp }) => text(id, fromMe, timestamp)),
    );
    try {
      for (const value of [true, false]) {
        const range = await f.mark('archive', value);
        assert.equal(range.last, last);
        assert.deepEqual(ids(range), cited);
        // WhatsApp Web applies any unarchive, without a comparison.
        if (value) assert.equal(webOutcome(range, webRange(web)), outcome);
      }
    } finally {
      await f.close();
    }
  });
}

test('only own messages of the chat enter an archive through the margin, and none makes it refused', async () => {
  const f = fixture(group, [
    // Refused in the newest second; here it stays out.
    text('g-anonymous', false, T - 1),
    { ...text('g-own', true, T - 1), participant: 'fictional-not-a-jid' },
    {
      key: { id: 'g-own-ciphertext', fromMe: true },
      messageTimestamp: T - 1,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    },
    {
      ...text('g-own-failed', true, T - 1),
      status: proto.WebMessageInfo.Status.ERROR,
    },
    {
      key: { id: 'g-own-stub', fromMe: true },
      messageTimestamp: T - 1,
      messageStubType: proto.WebMessageInfo.StubType.E2E_ENCRYPTED,
    },
    text('g-own-reaction', true, T - 1, {
      message: {
        reactionMessage: {
          key: { remoteJid: group, id: 'g-own', fromMe: true },
          text: '👍',
        },
      },
    }),
    text('g-last', true, T),
  ]);
  try {
    assert.deepEqual(ids(await f.mark('archive', true)), [
      'g-last',
      'g-own',
      'g-own-ciphertext',
    ]);
  } finally {
    await f.close();
  }
});

test('archive names a history-sync author too, and refuses an unusable one before any intent', async () => {
  const named = fixture(group, [
    {
      ...text('g-history', false, T),
      participant: '200000000000302:4@lid',
    },
    // A late placeholder resend since Baileys 7.3.
    {
      ...text('g-resent', false, T),
      key: { id: 'g-resent', fromMe: false, participant: '' },
      participant: '200000000000303:4@lid',
    },
    // The SDK sends a ready range as it is: the CLI drops the device itself.
    {
      ...text('g-own', true, T),
      key: {
        id: 'g-own',
        fromMe: true,
        participant: '200000000000399:7@lid',
      },
    },
    // An own one goes as it is stored, without an author that only the message has.
    { ...text('g-own-history', true, T), participant: '200000000000399@lid' },
  ]);
  try {
    for (const value of [true, false])
      assert.deepEqual(await named.mark('archive', value), {
        last: T,
        messages: [
          { id: 'g-own-history', fromMe: true, timestamp: T },
          {
            id: 'g-own',
            fromMe: true,
            timestamp: T,
            participant: '200000000000399@lid',
          },
          {
            id: 'g-resent',
            fromMe: false,
            timestamp: T,
            participant: '200000000000303@lid',
          },
          {
            id: 'g-history',
            fromMe: false,
            timestamp: T,
            participant: '200000000000302@lid',
          },
        ],
      });
  } finally {
    await named.close();
  }
  for (const author of [{}, { participant: 'fictional-not-a-jid' }]) {
    const anonymous = fixture(group, [text('g-anonymous', false, T, author)]);
    try {
      await assert.rejects(
        anonymous.mark('archive', true),
        (error) =>
          error instanceof CommandError &&
          error.code === 'PRECONDITION_FAILED' &&
          error.details?.reason === 'incomplete-message-key',
      );
      assert.equal(anonymous.sent.length, 0);
      assert.equal(
        await anonymous.runtime.execute({
          command: 'request',
          key: 'fictional-archive-1',
        }),
        null,
      );
    } finally {
      await anonymous.close();
    }
  }
});

const ana = '200000000000301@lid';
const joined = (id: string, time: number) =>
  text(id, false, time, {
    message: null,
    messageStubType: proto.WebMessageInfo.StubType.GROUP_PARTICIPANT_ADD,
    messageStubParameters: [ana],
  });
const said = (id: string, time: number, participant?: string) =>
  text(id, false, time, {
    key: { id, fromMe: false, ...(participant ? { participant } : {}) },
  });

for (const [when, time] of [
  ['after', T + 60],
  ['in the second of', T],
] as const)
  test(`a group archives, unarchives and is marked with a system notice without an author ${when} its last message`, async () => {
    const f = fixture(group, [
      said('older', T - 30, ana),
      text('reply', true, T - 1),
      said('last', T, ana),
      joined('notice', time),
    ]);
    try {
      for (const value of [true, false])
        assert.deepEqual(await f.mark('archive', value), {
          last: T,
          messages: [
            { id: 'last', fromMe: false, timestamp: T, participant: ana },
            { id: 'reply', fromMe: true, timestamp: T - 1 },
          ],
        });
      for (const value of [true, false]) {
        const range = await f.mark('mark-read', value);
        assert.equal(range.last, T);
        assert.deepEqual(ids(range), ['last', 'reply']);
      }
    } finally {
      await f.close();
    }
  });

test('a group with only system notices archives and is marked at the time of the newest, citing nothing', async () => {
  const f = fixture(group, [joined('one', T - 5), joined('two', T)]);
  try {
    for (const command of ['archive', 'mark-read'] as const)
      for (const value of [true, false])
        assert.deepEqual(await f.mark(command, value), {
          last: T,
          messages: [],
        });
  } finally {
    await f.close();
  }
});

test('a system notice does not hide that the last message of a group has no author', async () => {
  const f = fixture(group, [said('last', T), joined('notice', T + 60)]);
  try {
    await assert.rejects(
      f.mark('archive', true),
      (error) =>
        error instanceof CommandError &&
        error.details?.reason === 'incomplete-message-key',
    );
    assert.equal(f.sent.length, 0);
  } finally {
    await f.close();
  }
});

test('a system notice after the whole chat was deleted does not bring its messages back into an archive', async () => {
  const f = fixture(group, [said('gone', T)], (store) => {
    store.observeChatDeletion(group);
    const notice = joined('notice', T + 60);
    store.observeMessage({
      ...notice,
      key: { remoteJid: group, ...notice.key },
    });
  });
  try {
    for (const value of [true, false])
      assert.deepEqual(await f.mark('archive', value), {
        last: T + 60,
        messages: [],
      });
  } finally {
    await f.close();
  }
});
