import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processSyncAction, proto } from 'baileys';
import type { ChatMutation } from 'baileys';
import { parseCommand } from '../src/protocol.js';
import type { Command } from '../src/protocol.js';
import type { Store } from '../src/store.js';
import { patchReply } from './fixtures/app-state.js';
import {
  bob,
  fixture,
  group,
  lid,
  me,
  pn,
  refusal,
  text,
} from './fixtures/send-runtime.js';

process.umask(0o077);
const second = 1700000000;

type Fixture = ReturnType<typeof fixture>;
type Row = { jid: string; id: string; starred?: true };
const star = (
  jid: string,
  id: string,
  {
    fromMe = false,
    value = true,
    key,
  }: { fromMe?: boolean; value?: boolean; key?: string } = {},
): Command => ({
  command: 'star',
  key: key ?? `${jid} ${id} ${value}`,
  jid,
  target: { id, fromMe },
  value,
});
const listed = async (f: Fixture, page: object = {}) =>
  (
    (await f.runtime.execute({
      command: 'starred',
      limit: 100,
      offset: 0,
      ...page,
    })) as Row[]
  ).map(({ jid, id, starred }) => {
    assert.equal(starred, true);
    return `${jid} ${id}`;
  });
/** The stars in the pages of the chat, which are the same. */
const inChat = async (f: Fixture, jid: string) =>
  ((await f.rows(jid)) as unknown as Row[])
    .filter(({ starred }) => starred)
    .map(({ id }) => id);
/** A star on the phone: the notice of the SDK, and then the event it makes of it. */
const phone = (
  f: Fixture,
  [jid, id, fromMe, author = '0']: [string, string, '0' | '1', string?],
  starred: boolean,
  at = Date.now(),
  collection: 'regular_high' | 'regular_low' | 'regular' = 'regular_high',
  version?: number,
) => {
  const mutation = {
    index: ['star', jid, id, fromMe, author],
    syncAction: {
      value: { timestamp: at, starAction: { starred } },
    },
  } as ChatMutation;
  f.syncIn(collection, [mutation], version);
  processSyncAction(mutation, f.ev, { id: me });
};
const later = (store: Store) => {
  // The order of the list is that of the messages.
  store.observeMessage(
    { ...text(lid, 'newest'), messageTimestamp: second + 900 },
    false,
  );
};

test('a star shows here once the server accepts it, and names the message as WhatsApp Web does', async () => {
  let version: number | undefined;
  const f = fixture({
    seed: later,
    patched: () => patchReply(version, { name: 'regular_high' }),
  });
  try {
    const bare = await f.send(star(lid, 'theirs', { key: 'bare' }));
    assert.equal(bare.appStateResponse?.status, 'response-received');
    assert.deepEqual(await listed(f), []);
    version = 2;
    const done = await f.send(star(lid, 'theirs'));
    assert.equal(done.messageId, null);
    assert.equal(done.appStateResponse?.status, 'version-matched');
    assert.deepEqual(await inChat(f, lid), ['theirs']);
    assert.deepEqual(await f.send(star(lid, 'theirs')), done);
    await assert.rejects(
      f.send(star(lid, 'theirs', { value: false, key: done.key })),
      { code: 'KEY_CONFLICT' },
    );
    version = 3;
    await f.send(star(group, 'theirs'));
    version = 4;
    await f.send(star(group, 'mine', { fromMe: true }));
    version = 5;
    await f.send(star(lid, 'newest'));
    assert.deepEqual(
      f.patches.map(({ type, index, syncAction }) => [
        type,
        index.join(' '),
        syncAction.starAction?.starred,
      ]),
      [
        ['regular_high', `star ${lid} theirs 0 0`, true],
        ['regular_high', `star ${lid} theirs 0 0`, true],
        ['regular_high', `star ${group} theirs 0 ${bob}`, true],
        ['regular_high', `star ${group} mine 1 0`, true],
        ['regular_high', `star ${lid} newest 0 0`, true],
      ],
    );
    assert.equal((await listed(f))[0], `${lid} newest`);
    assert.equal((await listed(f)).length, 4);
    assert.deepEqual(await listed(f, { limit: 1 }), [`${lid} newest`]);
    assert.deepEqual(
      (await listed(f, { jid: group })).sort(),
      [`${group} mine`, `${group} theirs`].sort(),
    );
    version = 6;
    await f.send(star(lid, 'newest', { value: false }));
    assert.equal((await listed(f)).length, 3);
    assert.equal(f.sends.length, 0);
  } finally {
    await f.close();
  }
});

test('the stars of the phone count, also before the message, and the last change wins', async () => {
  const f = fixture({
    seed: (store) =>
      // The history says it in the message.
      store.observeMessage(
        { ...text(lid, 'old'), starred: true, messageTimestamp: second - 9 },
        false,
      ),
  });
  try {
    assert.deepEqual(await listed(f), [`${lid} old`]);
    phone(f, [lid, 'old', '0'], false);
    phone(f, [group, 'theirs', '0', bob], true);
    phone(f, [lid, 'late', '0'], true);
    assert.deepEqual(await listed(f), [`${group} theirs`]);
    assert.deepEqual(await inChat(f, group), ['theirs']);
    f.ev.emit('messages.upsert', {
      type: 'append',
      messages: [text(lid, 'late')],
    });
    assert.ok((await listed(f)).includes(`${lid} late`));
    // A copy of the history from before does not bring the star back.
    f.ev.emit('messages.upsert', {
      type: 'append',
      messages: [
        { ...text(lid, 'old'), starred: true, messageTimestamp: second - 9 },
      ],
    });
    assert.deepEqual(await inChat(f, lid), ['late']);
    await f.send(star(lid, 'late', { value: false }));
    assert.deepEqual(await listed(f), [`${group} theirs`]);
    await f.close();
    const again = fixture({ directory: f.directory });
    assert.deepEqual(await listed(again), [`${group} theirs`]);
    await again.close();
  } finally {
    await f.close();
  }
});

test('a deleted message is not a starred one', async () => {
  const f = fixture();
  try {
    await f.send(star(lid, 'theirs'));
    f.ev.emit('messages.delete', {
      keys: [{ remoteJid: lid, id: 'theirs', fromMe: false }],
    });
    assert.deepEqual(await listed(f), []);
    assert.deepEqual(await inChat(f, lid), []);
    // Nothing is sent about the star.
    assert.equal(f.patches.length, 1);
    // The chat of this one goes away whole.
    await f.send(star(group, 'theirs'));
    assert.equal((await listed(f)).length, 1);
    f.ev.emit('chats.delete', [group]);
    assert.deepEqual(await listed(f), []);
  } finally {
    await f.close();
  }
});

test('the star of a group message is of its author alone', async () => {
  const other = '900000000000777@lid';
  const f = fixture({
    seed: (store) =>
      // The history can give the author only in the message.
      store.observeMessage(
        text(group, 'theirs', {}, { participant: other }),
        false,
      ),
  });
  const authors = async () =>
    (
      (await f.runtime.execute({
        command: 'starred',
        limit: 9,
        offset: 0,
      })) as { participant: string }[]
    )
      .map(({ participant }) => participant)
      .sort();
  try {
    phone(f, [group, 'theirs', '0', bob], true);
    assert.deepEqual(await authors(), [bob]);
    phone(f, [group, 'theirs', '0', other], true);
    assert.deepEqual(await authors(), [bob, other]);
    phone(f, [group, 'theirs', '0', bob], false);
    assert.deepEqual(await authors(), [other]);
    // By ID alone it could be either of them.
    await assert.rejects(f.send(star(group, 'theirs')), refusal());
    const target = { id: 'theirs', fromMe: false, participant: bob };
    await f.send({ ...star(group, 'theirs'), target } as Command);
    assert.deepEqual(f.patches[0]?.index.slice(2), ['theirs', '0', bob]);
    assert.deepEqual(await authors(), [bob, other]);
  } finally {
    await f.close();
  }
});

test('the version of the app state orders the changes, not their arrival or the clock', async () => {
  let answer = () => {};
  const f = fixture({
    patched: () =>
      new Promise((resolve) => {
        const reply = patchReply(1, { name: 'regular_high' });
        answer = () => resolve(reply);
      }),
  });
  try {
    // The answer to the star of version 1 comes after the unstar of version 2.
    const sent = f.send(star(lid, 'theirs'));
    await new Promise((resolve) => setImmediate(resolve));
    phone(f, [lid, 'theirs', '0'], false, second * 1000);
    answer();
    assert.equal((await sent).appStateResponse?.status, 'version-matched');
    assert.deepEqual(await listed(f), []);
    // The clock of the phone is behind.
    phone(f, [lid, 'theirs', '0'], true, second * 1000 - 5);
    assert.deepEqual(await listed(f), [`${lid} theirs`]);
    // WhatsApp writes no star in this one.
    phone(f, [lid, 'theirs', '0'], false, Date.now(), 'regular', 99);
    assert.deepEqual(await listed(f), [`${lid} theirs`]);
  } finally {
    await f.close();
  }
});

test('between the two collections of stars the time decides, in any order of arrival', async () => {
  const changes = [
    // Another client of the SDK writes in the other collection, with its own versions.
    [true, second * 1000, 'regular_low', 90],
    [false, second * 1000 + 5, 'regular_high', 17],
    [true, second * 1000 + 9, 'regular_low', 91],
    [false, second * 1000 + 20, 'regular_high', 18],
  ] as const;
  const f = fixture({
    seed: (store) => {
      for (const id of ['a', 'b', 'c'])
        store.observeMessage(text(lid, id), false);
    },
  });
  try {
    const star = (id: string, n: 0 | 1 | 2 | 3) => {
      const [starred, at, collection, version] = changes[n];
      phone(f, [lid, id, '0'], starred, at, collection, version);
    };
    star('a', 0);
    assert.deepEqual(await listed(f), [`${lid} a`]);
    star('a', 1);
    assert.deepEqual(await listed(f), []);
    star('a', 2);
    for (const n of [2, 1, 0] as const) star('b', n);
    for (const n of [1, 0] as const) star('c', n);
    assert.deepEqual((await listed(f)).sort(), [`${lid} a`, `${lid} b`]);
    // Each collection goes on with its own versions.
    star('b', 3);
    assert.deepEqual(await listed(f), [`${lid} a`]);
  } finally {
    await f.close();
  }
});

test('an edit that stands in for its message has its star', async () => {
  const f = fixture();
  try {
    f.ev.emit('messages.upsert', {
      type: 'append',
      messages: [
        text(
          lid,
          'edit',
          {},
          {
            message: {
              editedMessage: {
                message: {
                  protocolMessage: {
                    type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
                    key: { remoteJid: lid, id: 'original', fromMe: false },
                    editedMessage: { conversation: 'Fictional edit' },
                  },
                },
              },
            },
          },
        ),
      ],
    });
    assert.deepEqual(await inChat(f, lid), []);
    phone(f, [lid, 'original', '0'], true);
    assert.deepEqual(await inChat(f, lid), ['edit']);
  } finally {
    await f.close();
  }
});

test('a message stored under the number of a person is starred under the LID', async () => {
  const f = fixture({
    seed: (store) => {
      store.observeMessage(text(pn, 'by number'), false);
      store.observeMapping(pn, lid, 'lid-mapping.update');
    },
  });
  try {
    const { patchJid } = await f.send(star(pn, 'by number'));
    assert.equal(patchJid, lid);
    assert.deepEqual(f.patches[0]?.index, ['star', lid, 'by number', '0', '0']);
    assert.deepEqual(await listed(f), [`${pn} by number`]);
    assert.deepEqual(await listed(f, { jid: lid }), [`${pn} by number`]);
    phone(f, [lid, 'by number', '0'], false);
    assert.deepEqual(await listed(f), []);
    // Without the chat of the number, that of the LID keeps its stars.
    phone(f, [lid, 'theirs', '0'], true);
    f.ev.emit('chats.delete', [pn]);
    assert.deepEqual(await listed(f), [`${lid} theirs`]);
    f.ev.emit('chats.delete', [lid]);
    assert.deepEqual(await listed(f), []);
  } finally {
    await f.close();
  }
});

test('what cannot be starred is refused before anything is recorded', async () => {
  const f = fixture({
    seed: (store) => {
      store.observeMessage(
        text(group, 'unknown', { participant: '12025550199@s.whatsapp.net' }),
        false,
      );
      store.observeMessage(
        { ...text(lid, 'notice'), message: null, messageStubType: 2 },
        false,
      );
    },
  });
  try {
    for (const [jid, id, reason] of [
      [lid, 'missing', undefined],
      [lid, 'notice', 'not-starrable'],
      [group, 'unknown', 'incomplete-message-key'],
    ] as const)
      await assert.rejects(
        f.send(star(jid, id, { key: 'refused' })),
        refusal(reason),
      );
    assert.equal(await f.request('refused'), null);
    assert.equal(f.patches.length, 0);
  } finally {
    await f.close();
  }
});

test('a star says which message and whether to star it', () => {
  const command = star(lid, 'theirs') as unknown as Record<string, unknown>;
  assert.deepEqual(parseCommand(command), command);
  for (const change of [{ value: undefined }, { value: 1 }, { target: {} }])
    assert.throws(() => parseCommand({ ...command, ...change }));
  assert.throws(() => parseCommand({ command: 'starred', limit: 101 }));
});
