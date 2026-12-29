import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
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
const { ERROR, SERVER_ACK } = proto.WebMessageInfo.Status;
const day = 24 * 60 * 60;
const now = Math.floor(Date.now() / 1000);

const own = (jid: string, id = 'recent', extra: Partial<WAMessage> = {}) =>
  text(jid, id, { fromMe: true }, { messageTimestamp: now - 60, ...extra });
const seed = (store: Store) => {
  for (const jid of [lid, group]) store.observeMessage(own(jid), false);
};
const remove = (
  overrides: Partial<Extract<Command, { command: 'delete' }>> = {},
): Command =>
  ({
    command: 'delete',
    key: 'delete-1',
    jid: lid,
    target: { id: 'recent', fromMe: true },
    for: 'everyone',
    ...overrides,
  }) as Command;

type Fixture = ReturnType<typeof fixture>;
/** What a person sees in the message's place. */
const shown = async (f: Fixture, jid = lid, id = 'recent') => {
  const row = (await f.rows(jid)).find((one) => one.id === id) as unknown as {
    text: string | null;
    deletion: { status: string; source: string | null };
  };
  return [row.text, row.deletion.status, row.deletion.source];
};
const there = ['Fictional recent', 'unknown', null];
const gone = [null, 'deleted', 'revoke'];

test('a message is deleted here only once the server accepts it, in the order of any answer', async () => {
  let early = false;
  const f = fixture({
    seed,
    send: async (id) => {
      const intent = await f.request(`delete-${f.sends.length}`);
      assert.equal(intent?.messageId, id);
      assert.equal(intent?.attempt, 'uncertain');
      if (early) f.ack(group, id);
    },
  });
  try {
    const chat = async () => [
      await f.runtime.execute({ command: 'chat', jid: lid }),
      (
        (await f.runtime.execute({
          command: 'chats',
          limit: 10,
          offset: 0,
          include: ['last-message'],
        })) as { jid: string }[]
      ).find((row) => row.jid === lid),
    ];
    const before = await chat();
    const first = await f.send(remove());
    assert.equal(first.attempt, 'sdk-returned');
    assert.equal(first.acceptance, 'unknown');
    assert.deepEqual(first.target, {
      jid: lid,
      id: 'recent',
      fromMe: true,
      participant: null,
    });
    assert.deepEqual(f.sends[0]!.slice(0, 2), [
      lid,
      { delete: { remoteJid: lid, id: 'recent', fromMe: true } },
    ]);
    assert.deepEqual(await shown(f), there);
    // An answer about another chat, or an error, deletes nothing.
    f.ack(group, first.messageId!);
    f.ack(lid, first.messageId!, { error: '479' });
    assert.deepEqual(await shown(f), there);
    assert.deepEqual(await chat(), before);
    f.ack(lid, first.messageId!);
    assert.deepEqual(await shown(f), gone);
    // As when the phone deletes it: only the preview of the last message goes.
    const seen = (value: unknown[]) =>
      JSON.parse(
        JSON.stringify(value, (field, inner: unknown) =>
          field === 'lastMessage' ? null : inner,
        ),
      ) as unknown;
    assert.deepEqual(seen(await chat()), seen(before));
    // The same key returns its record, and only for the same message.
    await assert.rejects(
      f.send(remove({ target: { id: 'mine', fromMe: true } })),
      { code: 'KEY_CONFLICT' },
    );
    // Once deleted, another key finds nothing to delete.
    assert.equal((await f.send(remove())).messageId, first.messageId);
    await assert.rejects(f.send(remove({ key: 'again' })), refusal());
    assert.equal(f.sends.length, 1);
    // The answer can come before the SDK returns.
    early = true;
    await f.send(remove({ key: 'delete-2', jid: group }));
    assert.deepEqual(await shown(f, group), gone);
  } finally {
    await f.close();
  }
});

test('in a group the first participant receipt also proves the deletion', async () => {
  const f = fixture({ seed });
  try {
    const { messageId } = await f.send(remove({ jid: group }));
    assert.deepEqual(await shown(f, group), there);
    f.ev.emit('message-receipt.update', [
      {
        key: {
          remoteJid: group,
          id: messageId!,
          fromMe: true,
          participant: bob,
        },
        receipt: { userJid: bob, receiptTimestamp: now },
      },
    ]);
    assert.deepEqual(await shown(f, group), gone);
  } finally {
    await f.close();
  }
});

test('a deletion that failed is never sent again, and a late answer still counts after a restart', async () => {
  const f = fixture({
    seed,
    send: () => {
      throw new Error('PRIVATE_SDK_ERROR');
    },
  });
  const first = await f.send(remove());
  assert.equal(first.attempt, 'uncertain');
  assert.equal(first.errorObserved, true);
  assert.deepEqual(await shown(f), there);
  await f.close();
  const again = fixture({ directory: f.directory });
  try {
    assert.equal((await again.send(remove())).messageId, first.messageId);
    assert.equal(again.sends.length, 0);
    assert.deepEqual(await shown(again), there);
    // The SDK never returned the envelope: the intent alone says what to delete.
    again.ack(lid, first.messageId!);
    assert.deepEqual(await shown(again), gone);
  } finally {
    await again.close();
  }
});

test('what cannot be deleted for everyone is refused before anything is recorded', async () => {
  const f = fixture({
    route: lid,
    seed: (store) => {
      seed(store);
      store.observeMapping(pn, lid, 'lid-mapping.update');
      for (const message of [
        own(lid, 'old', { messageTimestamp: now - 2 * day - 60 }),
        own(lid, 'refused', { status: ERROR }),
        own(lid, 'reaction', {
          message: {
            reactionMessage: {
              key: { remoteJid: lid, id: 'theirs', fromMe: false },
              text: '👍',
            },
          },
        }),
      ])
        store.observeMessage(message, false);
    },
  });
  try {
    for (const [id, fromMe, reason] of [
      ['theirs', false, 'not-own-message'],
      ['old', true, 'too-old-to-delete'],
      ['refused', true, 'not-deletable'],
      ['reaction', true, 'not-deletable'],
      ['missing', true, undefined],
    ] as const)
      await assert.rejects(
        f.send(remove({ target: { id, fromMe } })),
        refusal(reason),
      );
    assert.equal(await f.request('delete-1'), null);
    assert.equal(f.sends.length, 0);
    // The number of the person reaches the message under the LID, by a proven route.
    await f.send(remove({ jid: pn }));
    assert.equal(f.sends[0]![0], lid);
    assert.deepEqual(f.sends[0]![2]?.additionalAttributes, {
      peer_recipient_pn: pn,
    });
    f.ack(lid, (await f.request('delete-1'))!.messageId!);
    assert.deepEqual(await shown(f), gone);
  } finally {
    await f.close();
  }
});

test('an own deletion that a history sync shows as accepted counts', async () => {
  const f = fixture({ seed });
  try {
    const { messageId } = await f.send(remove());
    const envelope = (status: number) => ({
      key: { remoteJid: lid, id: messageId!, fromMe: true, participant: me },
      messageTimestamp: now,
      status,
      message: {
        protocolMessage: {
          key: { remoteJid: lid, id: 'recent', fromMe: true },
          type: proto.Message.ProtocolMessage.Type.REVOKE,
        },
      },
    });
    f.ev.emit('messages.upsert', { type: 'append', messages: [envelope(1)] });
    // What the SDK derives from the same envelope waits too.
    f.ev.emit('messages.update', [
      {
        key: { remoteJid: lid, id: 'recent', fromMe: true },
        update: {
          message: null,
          messageStubType: proto.WebMessageInfo.StubType.REVOKE,
          key: envelope(1).key,
        },
      },
    ]);
    assert.deepEqual(await shown(f), there);
    f.ev.emit('messages.upsert', {
      type: 'append',
      messages: [envelope(SERVER_ACK)],
    });
    assert.deepEqual(await shown(f), gone);
  } finally {
    await f.close();
  }
});

test('a message WhatsApp refused before the SDK returned is not deletable', async () => {
  const f = fixture({ send: (id) => f.status(lid, id, ERROR) });
  try {
    const { messageId } = await f.send({
      command: 'send',
      key: 'text-1',
      jid: lid,
      text: 'Fictional text',
    });
    await assert.rejects(
      f.send(remove({ target: { id: messageId!, fromMe: true } })),
      refusal('not-deletable'),
    );
    assert.equal(await f.request('delete-1'), null);
    // An acceptance seen later is worth more than the error.
    f.ack(lid, messageId!);
    const row = (await f.rows(lid)).find(({ id }) => id === messageId);
    assert.equal(row?.status, SERVER_ACK);
  } finally {
    await f.close();
  }
});

test('the acceptance wait also serves a deletion', async () => {
  const f = fixture({
    seed,
    send: (id) => void setTimeout(() => f.ack(lid, id), 20),
  });
  try {
    const waited = await f.runtime.execute(remove({ waitAckMs: 5000 }));
    assert.match(JSON.stringify(waited), /"acceptance":"server-ack"/);
    assert.deepEqual(await shown(f), gone);
  } finally {
    await f.close();
  }
});

test('a forward can be deleted, and a deleted message can no longer be forwarded', async () => {
  const f = fixture({ seed });
  const forward = (key: string, id: string, fromMe: boolean) =>
    f.send({
      command: 'forward',
      key,
      jid: lid,
      source: { jid: lid, id, fromMe },
    });
  try {
    const { messageId } = await forward('forward-1', 'theirs', false);
    f.ack(lid, messageId!);
    const sent = messageId!;
    assert.deepEqual(await shown(f, lid, sent), [
      'Fictional theirs',
      'unknown',
      null,
    ]);
    const deletion = await f.send(
      remove({ target: { id: sent, fromMe: true } }),
    );
    // Until the server accepts it, the message is still there to forward.
    await forward('forward-2', sent, true);
    f.ack(lid, deletion.messageId!);
    assert.deepEqual(await shown(f, lid, sent), gone);
    await assert.rejects(forward('forward-3', sent, true), refusal());
    assert.equal(await f.request('forward-3'), null);
    // The source of the forward stays.
    assert.equal((await shown(f, lid, 'theirs'))[0], 'Fictional theirs');
    assert.equal(f.sends.length, 3);
  } finally {
    await f.close();
  }
});

test('a deletion for the account alone goes only to its own devices, and shows once accepted', async () => {
  let version: number | undefined;
  let reply = true;
  const f = fixture({
    seed: (store) => {
      seed(store);
      store.observeMapping(pn, lid, 'lid-mapping.update');
      store.observeMessage(text(lid, 'answer'), false);
    },
    patched: () =>
      reply ? patchReply(version, { name: 'regular_high' }) : undefined,
  });
  const forMe = (key: string, id: string, fromMe: boolean, jid = lid) =>
    f.send(remove({ key, jid, target: { id, fromMe }, for: 'me' }));
  try {
    // An answer that does not say the version proves nothing.
    const bare = await forMe('me-1', 'recent', true);
    assert.equal(bare.attempt, 'sdk-returned');
    assert.equal(bare.appStateResponse?.status, 'response-received');
    assert.deepEqual(await shown(f), there);
    reply = false;
    const lost = await forMe('me-2', 'recent', true);
    assert.equal(lost.attempt, 'uncertain');
    assert.deepEqual(await shown(f), there);
    reply = true;
    version = 3;
    const done = await forMe('me-3', 'recent', true);
    assert.equal(done.messageId, null);
    assert.partialDeepStrictEqual(done, {
      operation: {
        kind: 'delete-for-me',
        jid: lid,
        target: { id: 'recent', fromMe: true },
      },
      appStateResponse: {
        collection: 'regular_high',
        status: 'version-matched',
      },
    });
    const deleted = [null, 'deleted', 'messages.delete'];
    assert.deepEqual(await shown(f), deleted);
    assert.partialDeepStrictEqual(f.patches[2], {
      type: 'regular_high',
      index: ['deleteMessageForMe', lid, 'recent', '1', '0'],
      syncAction: {
        deleteMessageForMeAction: {
          deleteMedia: false,
          messageTimestamp: now - 60,
        },
      },
    });
    // Also an old message of the other person, by their number.
    version = 4;
    await forMe('me-4', 'answer', false, pn);
    assert.deepEqual(f.patches[3]?.index.slice(1, 4), [lid, 'answer', '0']);
    assert.deepEqual(await shown(f, lid, 'answer'), deleted);
    // The same key does nothing again, and does not serve the other deletion.
    assert.deepEqual(await forMe('me-3', 'recent', true), done);
    await assert.rejects(f.send(remove({ key: 'me-3' })), {
      code: 'KEY_CONFLICT',
    });
    await assert.rejects(forMe('me-5', 'recent', true), refusal());
    assert.equal(await f.request('me-5'), null);
    assert.equal(f.patches.length, 4);
    assert.equal(f.sends.length, 0);
  } finally {
    await f.close();
  }
});

test('in a group the record names the LID of another author, as WhatsApp Web does', async () => {
  const pnAuthor = '12025550102@s.whatsapp.net';
  const device = bob.replace('@', ':5@');
  const f = fixture({
    seed: (store) => {
      seed(store);
      store.observeMessage(
        text(group, 'by-number', { participant: pnAuthor }),
        false,
      );
      store.observeMessage(
        text(group, 'device', { participant: device }),
        false,
      );
      store.observeMessage(
        text(group, 'history', {}, { participant: device }),
        false,
      );
    },
  });
  const forMe = (key: string, id: string, fromMe: boolean) =>
    f.send(remove({ key, jid: group, target: { id, fromMe }, for: 'me' }));
  try {
    await forMe('me-1', 'theirs', false);
    await forMe('me-2', 'recent', true);
    // An author stored with a device, in the key or only on the message.
    await forMe('me-4', 'device', false);
    await forMe('me-5', 'history', false);
    assert.deepEqual(
      f.patches.map(({ index }) => index),
      [
        ['deleteMessageForMe', group, 'theirs', '0', bob],
        ['deleteMessageForMe', group, 'recent', '1', '0'],
        ['deleteMessageForMe', group, 'device', '0', bob],
        ['deleteMessageForMe', group, 'history', '0', bob],
      ],
    );
    const deleted = [null, 'deleted', 'messages.delete'];
    assert.deepEqual(await shown(f, group, 'theirs'), deleted);
    assert.deepEqual(await shown(f, group), deleted);
    assert.deepEqual(await shown(f, group, 'device'), deleted);
    assert.deepEqual(await shown(f, group, 'history'), deleted);
    await assert.rejects(
      forMe('me-3', 'by-number', false),
      refusal('incomplete-message-key'),
    );
    assert.equal(await f.request('me-3'), null);
    assert.equal(f.patches.length, 4);
  } finally {
    await f.close();
  }
});

test('the copy that the record names goes too, under the other JID of the person', async () => {
  // The fixture stores "theirs" under both.
  const f = fixture({
    seed: (store) => {
      seed(store);
      store.observeMapping(pn, lid, 'lid-mapping.update');
    },
  });
  try {
    const target = { id: 'theirs', fromMe: false };
    const { target: named } = await f.send(
      remove({ jid: pn, target, for: 'me' }),
    );
    assert.equal(named?.jid, pn);
    assert.equal(f.patches[0]?.index[1], lid);
    const texts = (await f.rows(lid))
      .filter(({ id }) => id === 'theirs')
      .map((row) => (row as unknown as { text: string | null }).text);
    assert.ok(texts.length);
    assert.deepEqual([...new Set(texts)], [null]);
  } finally {
    await f.close();
  }
});

test('an error, or an answer about another collection, deletes nothing for the account', async () => {
  for (const reply of [
    patchReply(1, { name: 'regular_high', type: 'error' }),
    patchReply(1),
  ]) {
    const f = fixture({ seed, patched: () => reply });
    try {
      const chat = () => f.runtime.execute({ command: 'chat', jid: lid });
      const before = await chat();
      await f.send(remove({ for: 'me' }));
      assert.deepEqual(await shown(f), there);
      assert.deepEqual(await chat(), before);
    } finally {
      await f.close();
    }
  }
});

test('a deletion names one exact message and says for whom', () => {
  const command = remove() as unknown as Record<string, unknown>;
  assert.deepEqual(parseCommand(command), command);
  for (const change of [
    { for: undefined },
    { for: 'us' },
    { target: { id: 'recent' } },
    { target: undefined },
    { jid: 'someone' },
  ])
    assert.throws(() => parseCommand({ ...command, ...change }));
});
