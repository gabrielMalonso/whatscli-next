import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { proto } from 'baileys';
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
import type { Seed } from './fixtures/message-range.js';
import { revocation } from './helpers.js';

// WhatsApp Web has a deleted message under the ID of its deletion, at the time
// of the original, and an own encrypted edit as one more message. The CLI cites
// the same ones. All chats, IDs and times are fictional.

test('own deletions and encrypted edits after the last incoming message are listed, so WhatsApp Web applies unread and read', async () => {
  const deleted = [1, 2, 3, 4, 5, 6];
  const f = fixture(jid, [
    text('in', false, T),
    ...deleted.map((n) => text(`own-${n}`, true, T + n)),
    text('own-7', true, T + 7),
    text('own-8', true, T + 8),
    envelopes['encrypted edit']('edit-7', T + 20, 'own-7'),
    envelopes['encrypted edit']('edit-8', T + 21, 'own-8'),
    ...deleted.map((n) =>
      envelopes.deletion(`deletion-${n}`, T + 30 + n, `own-${n}`),
    ),
  ]);
  // WhatsApp Web has a deleted message under the ID of its deletion, at the
  // time of the original.
  const web = webRange([
    incoming('in', T),
    ...deleted.map((n) => own(`deletion-${n}`, T + n)),
    own('own-7', T + 7),
    own('own-8', T + 8),
    own('edit-7', T + 20),
    own('edit-8', T + 21),
  ]);
  try {
    for (const value of [false, true]) {
      const range = await f.mark('mark-read', value);
      assert.equal(range.last, T);
      assert.deepEqual(ids(range), ids(web));
      assert.equal(webOutcome(range, web), 'applied');
    }
  } finally {
    await f.close();
  }
});

for (const [kind, envelope] of Object.entries(envelopes)) {
  // A deletion takes the place of the message, at its time, an encrypted edit is
  // one more, and a plain one changes the message itself.
  const inWeb = (time: number) => [
    ...(kind === 'deletion' ? [] : [own('target', time)]),
    ...(kind === 'plain edit' ? [] : [own('envelope', time)]),
  ];
  test(`an own ${kind} is cited as in WhatsApp Web by read, unread and the margin of an archive`, async () => {
    const f = fixture(jid, [
      text('in', false, T),
      text('target', true, T + 1),
      envelope('envelope', T + 9, 'target'),
      text('last', true, T + 10),
    ]);
    try {
      const web = [incoming('in', T), ...inWeb(T + 1), own('last', T + 10)];
      for (const value of [true, false]) {
        const range = await f.mark('mark-read', value);
        assert.equal(range.last, T);
        assert.deepEqual(ids(range), ids(webRange(web)));
        assert.equal(webOutcome(range, webRange(web)), 'applied');
      }
    } finally {
      await f.close();
    }
    // The server put in second T what the CLI stored a second earlier.
    const archived = fixture(jid, [
      text('target', true, T - 1),
      envelope('envelope', T - 1, 'target'),
      text('last', true, T),
    ]);
    try {
      const range = await archived.mark('archive', true);
      assert.equal(range.last, T);
      const web = webRange([...inWeb(T), own('last', T)]);
      assert.deepEqual(ids(range), ids(web));
      assert.equal(webOutcome(range, web), 'applied');
    } finally {
      await archived.close();
    }
  });
}

const ana = '200000000000301@lid';
const admin = '200000000000302@lid';
/** Someone else's deletion for everyone, in a group `by` its author or an administrator. */
const removal = (
  id: string,
  time: number,
  target: string,
  { by }: { by?: string } = {},
): Seed => ({
  key: { id, fromMe: false, ...(by ? { participant: by } : {}) },
  messageTimestamp: time,
  message: {
    protocolMessage: {
      type: proto.Message.ProtocolMessage.Type.REVOKE,
      // As its sender sees it: only an own message of the sender is `fromMe`.
      key: { id: target, fromMe: by !== admin },
    },
  },
});
const from = (id: string, time: number, participant?: string): Seed =>
  text(id, false, time, {
    key: { id, fromMe: false, ...(participant ? { participant } : {}) },
  });

for (const [name, chat, by] of [
  ['a contact', jid, undefined],
  ['a group member', group, ana],
  ['an administrator', group, admin],
] as const)
  test(`a last message deleted by ${name} is listed under the ID of the deletion`, async () => {
    const author = chat === group ? ana : undefined;
    const f = fixture(chat, [
      from('older', T - 60, author),
      from('deleted', T, author),
      text('reply', true, T + 5),
      removal('deletion', T + 30, 'deleted', by ? { by } : {}),
    ]);
    const web = webRange([
      incoming('older', T - 60),
      incoming('deletion', T),
      own('reply', T + 5),
    ]);
    try {
      for (const value of [false, true]) {
        const range = await f.mark('mark-read', value);
        assert.equal(range.last, T);
        assert.deepEqual(ids(range), ids(web));
        assert.equal(
          range.messages.find(({ id }) => id === 'deletion')?.timestamp,
          T,
        );
        assert.equal(
          range.messages.find(({ id }) => id === 'deletion')?.participant,
          by,
        );
        assert.equal(webOutcome(range, web), 'applied');
      }
      const archive = await f.mark('archive', true);
      assert.equal(webOutcome(archive, web), 'applied');
    } finally {
      await f.close();
    }
  });

for (const [name, chat, participant] of [
  ['a contact', jid, undefined],
  ['a group', group, ana],
] as const)
  test(`what the SDK derives from a deletion in the chat of ${name} keeps the boundary there`, () => {
    const store = new Store(mkdtempSync(join(tmpdir(), 'range-envelopes-')));
    const seen = (seed: Seed) =>
      store.observeMessage({
        ...seed,
        key: { remoteJid: chat, ...seed.key },
      });
    try {
      seen(from('older', T - 60, participant));
      seen(from('deleted', T, participant));
      const { notification, update } = revocation({
        remoteJid: chat,
        id: 'deleted',
        fromMe: false,
        ...(participant ? { participant } : {}),
      });
      store.observeMessage({ ...notification, messageTimestamp: T + 30 });
      store.updateMessage(update);
      const range = store.ranges.chatReadRange(chat);
      assert.equal(range?.lastMessageTimestamp, T);
      assert.deepEqual(
        range?.messages?.map(({ key }) => key?.id),
        ['revoke-deleted'],
      );
    } finally {
      store.close();
    }
  });

test('a message deleted in the same second is listed by the archive too', async () => {
  const f = fixture(jid, [
    from('older', T - 60),
    from('deleted', T),
    removal('deletion', T, 'deleted'),
  ]);
  try {
    const range = await f.mark('archive', true);
    const web = webRange([incoming('older', T - 60), incoming('deletion', T)]);
    assert.deepEqual(ids(range), ids(web));
    assert.equal(webOutcome(range, web), 'applied');
  } finally {
    await f.close();
  }
});

test('an incoming deletion without an author is left out, and refuses nothing', async () => {
  const f = fixture(group, [
    from('in', T, ana),
    removal('anonymous', T + 1, 'in'),
    text('reply', true, T + 5),
  ]);
  try {
    const range = await f.mark('mark-read', true);
    assert.equal(range.last, T);
    assert.deepEqual(ids(range), ['in', 'reply']);
  } finally {
    await f.close();
  }
});
