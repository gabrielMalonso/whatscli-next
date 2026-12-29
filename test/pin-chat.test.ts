import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processSyncAction } from 'baileys';
import type { ChatMutation } from 'baileys';
import { parseCommand } from '../src/protocol.js';
import type { Command } from '../src/protocol.js';
import type { Store } from '../src/store.js';
import { patchReply } from './fixtures/app-state.js';
import {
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
const others = ['3', '4', '5'].map((digit) => `90000000000020${digit}@lid`);
const [ana, bia, caio] = others as [string, string, string];

const seed = (store: Store) => {
  for (const id of [lid, group, ...others]) {
    store.observeChat({ id, archived: false, conversationTimestamp: second });
    store.observeMessage(text(id, `hello ${id}`), false);
  }
};
const pin = (jid: string, value = true, key = `${jid} ${value}`): Command => ({
  command: 'pin',
  key,
  jid,
  value,
});

type Fixture = ReturnType<typeof fixture>;
const pinned = async (f: Fixture) =>
  (
    (await f.runtime.execute({
      command: 'chats',
      limit: 100,
      offset: 0,
      pinned: true,
    })) as { jid: string }[]
  ).map(({ jid }) => jid);
const pinnedAt = async (f: Fixture, jid: string) =>
  ((await f.runtime.execute({ command: 'chat', jid })) as { pinnedAt?: number })
    .pinnedAt;
/** A pin on the phone: the notice of the SDK, and then the event it makes of it. */
const phone = (f: Fixture, jid: string, value: boolean, at = Date.now()) => {
  const mutation = {
    index: ['pin_v1', jid],
    syncAction: { value: { timestamp: at, pinAction: { pinned: value } } },
  } as ChatMutation;
  f.sync(mutation);
  processSyncAction(mutation, f.ev, { id: me });
};
const history = (f: Fixture, id: string, pinnedAt: number) =>
  f.ev.emit('messaging-history.set', {
    chats: [{ id, conversationTimestamp: second, pinned: pinnedAt }],
    contacts: [],
    messages: [],
  });

test('a chat is pinned here only once the server accepts it, as a state and not as a message', async () => {
  let version: number | undefined;
  const f = fixture({ seed, patched: () => patchReply(version) });
  try {
    // An answer that does not say the version proves nothing.
    const bare = await f.send(pin(lid, true, 'bare'));
    assert.equal(bare.appStateResponse?.status, 'response-received');
    assert.deepEqual(await pinned(f), []);
    version = 2;
    const done = await f.send(pin(lid));
    assert.equal(done.messageId, null);
    assert.equal(done.appStateResponse?.status, 'version-matched');
    assert.partialDeepStrictEqual(f.patches[1], {
      type: 'regular_low',
      index: ['pin_v1', lid],
      syncAction: { pinAction: { pinned: true } },
    });
    assert.deepEqual(await pinned(f), [lid]);
    assert.equal(await pinnedAt(f, lid), done.appStateResponse?.receivedAt);
    assert.deepEqual(await f.send(pin(lid)), done);
    await assert.rejects(f.send(pin(lid, false, `${lid} true`)), {
      code: 'KEY_CONFLICT',
    });
    version = 3;
    await f.send(pin(lid, false));
    assert.deepEqual(await pinned(f), []);
    assert.equal(await pinnedAt(f, lid), undefined);
    assert.equal(f.patches.length, 3);
    assert.equal(f.sends.length, 0);
  } finally {
    await f.close();
  }
});

test('the pins of the phone and of the history count, the last one first, and a newer one wins', async () => {
  const f = fixture({
    seed: (store) => {
      seed(store);
      // The history gives seconds, and the app state milliseconds.
      store.observeChat({ id: ana, pinned: second });
      store.observeChat({ id: bia, pinned: 0 });
    },
  });
  try {
    phone(f, group, true, (second + 5) * 1000);
    assert.deepEqual(await pinned(f), [group, ana]);
    assert.equal(await pinnedAt(f, ana), second * 1000);
    const { appStateResponse } = await f.send(pin(bia));
    assert.deepEqual(await pinned(f), [bia, group, ana]);
    // Another field of the chat changes no pin, nor does the history.
    f.ev.emit('chats.update', [{ id: bia, name: 'Fictional Bia' }]);
    history(f, bia, second);
    history(f, bia, 0);
    assert.equal(await pinnedAt(f, bia), appStateResponse?.receivedAt);
    phone(f, bia, false);
    assert.deepEqual(await pinned(f), [group, ana]);
    // An archived chat keeps its old pin, and WhatsApp shows none.
    f.ev.emit('chats.update', [{ id: ana, archived: true }]);
    assert.deepEqual(await pinned(f), [group]);
    await f.close();
    const again = fixture({ directory: f.directory });
    assert.deepEqual(await pinned(again), [group]);
    await again.close();
  } finally {
    await f.close();
  }
});

test('a fourth pin and an archived chat are refused before anything is recorded', async () => {
  const f = fixture({ seed });
  try {
    for (const jid of others) await f.send(pin(jid));
    await assert.rejects(f.send(pin(group)), refusal('too-many-pinned'));
    // One already pinned is no fourth.
    await f.send(pin(ana, true, 'again'));
    assert.equal((await pinned(f)).length, 3);
    await f.send(pin(caio, false));
    f.ev.emit('chats.update', [{ id: group, archived: true }]);
    await assert.rejects(f.send(pin(group)), refusal('archived-chat'));
    await assert.rejects(f.send(pin('900000000000999@lid')), refusal());
    assert.equal(await f.request(`${group} true`), null);
    assert.equal(f.patches.length, 5);
  } finally {
    await f.close();
  }
});

const settled = () => new Promise((resolve) => setImmediate(resolve));
const archive = (f: Fixture, jid: string, value = true, key = '') =>
  f.runtime.execute({
    command: 'archive',
    key: key || `archive ${jid} ${value}`,
    jid,
    value,
  });

test('archiving a pinned chat unpins it too, and holds when only that fails', async () => {
  let version = 0;
  let answers = Infinity;
  const f = fixture({
    seed,
    patched: () => (++version <= answers ? patchReply(version) : undefined),
  });
  const kinds = () => f.patches.map(({ index }) => index[0]);
  try {
    await f.send(pin(ana));
    await archive(f, ana);
    await settled();
    assert.deepEqual(f.patches[2]?.index, ['pin_v1', ana]);
    assert.equal(f.patches[2]?.syncAction.pinAction?.pinned, false);
    // Its answer is not taken for that of the archive.
    const request = await f.request(`archive ${ana} true`);
    assert.equal(request?.appStateResponse?.version, 2);
    await archive(f, ana, false);
    assert.equal(await pinnedAt(f, ana), undefined);
    // Without a pin there is nothing else to send.
    await archive(f, bia);
    await settled();
    assert.deepEqual(
      kinds().join(),
      ['pin_v1', 'archive', 'pin_v1', 'archive', 'archive'].join(),
    );
    await f.send(pin(caio));
    answers = version + 1;
    await archive(f, caio);
    await settled();
    assert.equal(f.patches.length, 8);
    assert.partialDeepStrictEqual(await f.request(`archive ${caio} true`), {
      attempt: 'sdk-returned',
      errorObserved: false,
      appStateResponse: { status: 'version-matched' },
    });
    assert.equal(await pinnedAt(f, caio), undefined);
    answers = Infinity;
    await archive(f, caio, false);
    assert.ok(await pinnedAt(f, caio));
  } finally {
    await f.close();
  }
});

test('the unpin of an archive waits for its confirmation, and does not hold its answer', async () => {
  let version: number | undefined = 1;
  let answer = () => {};
  let hang = false;
  const f = fixture({
    seed,
    patched: () => {
      const reply = patchReply(version && version++);
      if (f.patches.at(-1)?.index[0] !== 'pin_v1' || !hang) return reply;
      return new Promise((resolve) => {
        answer = () => resolve(reply);
      });
    },
  });
  try {
    await f.send(pin(ana));
    version = undefined;
    // An answer without the version does not prove the archive.
    await archive(f, ana);
    await settled();
    assert.equal(f.patches.length, 2);
    assert.ok(await pinnedAt(f, ana));
    version = 3;
    hang = true;
    await archive(f, ana, true, 'again');
    assert.equal((await f.request('again'))?.attempt, 'sdk-returned');
    assert.equal(f.patches.length, 4);
    answer();
    await settled();
    hang = false;
    await archive(f, ana, false);
    assert.equal(await pinnedAt(f, ana), undefined);
  } finally {
    await f.close();
  }
});

test('what the SDK holds in its buffer does not undo a later pin or unpin', async () => {
  const f = fixture({ seed });
  try {
    f.ev.buffer();
    phone(f, ana, true);
    phone(f, bia, false);
    await f.send(pin(ana, false));
    await f.send(pin(bia));
    f.ev.flush();
    assert.deepEqual(await pinned(f), [bia]);
    // The order is that of the server, not the clock of the phone.
    phone(f, ana, true, second * 1000);
    assert.deepEqual(await pinned(f), [bia, ana]);
    // The history comes in the same buffer, from before the unpin.
    f.ev.buffer();
    phone(f, ana, false);
    history(f, ana, second);
    history(f, bia, 0);
    f.ev.flush();
    assert.deepEqual(await pinned(f), [bia]);
  } finally {
    await f.close();
  }
});

test('three is counted over every chat, and with the pins asked for at once', async () => {
  const many = Array.from({ length: 130 }, (_, n) => `9000000000010${n}@lid`);
  const f = fixture({
    seed: (store) => {
      seed(store);
      others.forEach((id, n) =>
        store.observeChat({ id, pinned: second + 3 - n }),
      );
      for (const id of many)
        store.observeChat({
          id,
          pinned: 0,
          conversationTimestamp: second + 1000,
        });
    },
    patched: async () => {
      const { length } = f.patches;
      await settled();
      return patchReply(length);
    },
  });
  try {
    assert.deepEqual(await pinned(f), others);
    assert.partialDeepStrictEqual(
      await f.runtime.execute({
        command: 'chats',
        limit: 1,
        offset: 1,
        pinned: true,
      }),
      [{ jid: bia }],
    );
    await assert.rejects(f.send(pin(group)), refusal('too-many-pinned'));
    await f.send(pin(ana, false));
    const asked = await Promise.allSettled(
      [group, lid, many[0]!].map((jid) => f.send(pin(jid))),
    );
    assert.deepEqual(
      asked.map(({ status }) => status),
      ['fulfilled', 'rejected', 'rejected'],
    );
    assert.equal((await pinned(f)).length, 3);
  } finally {
    await f.close();
  }
});

test('a deleted chat does not come back pinned', async () => {
  const f = fixture({
    seed: (store) => {
      seed(store);
      store.observeMapping(pn, lid, 'lid-mapping.update');
      store.observeChat({ id: pn, pinned: second });
    },
  });
  try {
    await f.send(pin(ana));
    f.ev.emit('chats.delete', [ana, lid]);
    for (const id of [ana, lid, pn])
      f.ev.emit('chats.upsert', [{ id, conversationTimestamp: second + 9 }]);
    assert.ok(await f.runtime.execute({ command: 'chat', jid: ana }));
    assert.deepEqual(await pinned(f), []);
    phone(f, lid, true);
    assert.equal((await pinned(f)).length, 1);
  } finally {
    await f.close();
  }
});

test('a chat of the number alone, deleted, does not come back pinned', async () => {
  const number = '12025550188@s.whatsapp.net';
  const f = fixture({
    seed: (store) => {
      store.observeChat({ id: number, archived: false });
      store.observeMapping(number, '900000000000888@lid', 'lid-mapping.update');
    },
  });
  try {
    phone(f, number, true);
    assert.deepEqual(await pinned(f), [number]);
    // Without a value it is an unpin, as for the SDK.
    f.sync({
      index: ['pin_v1', number],
      syncAction: { value: { timestamp: Date.now(), pinAction: {} } },
    } as ChatMutation);
    assert.deepEqual(await pinned(f), []);
    phone(f, number, true);
    f.ev.emit('chats.delete', [number]);
    f.ev.emit('chats.upsert', [
      { id: number, conversationTimestamp: second + 9 },
    ]);
    assert.ok(await f.runtime.execute({ command: 'chat', jid: number }));
    assert.deepEqual(await pinned(f), []);
    // Once the mapping is in doubt, the chat that exists keeps its pin.
    phone(f, number, true);
    f.ev.emit('lid-mapping.update', { pn: number, lid: ana });
    assert.deepEqual(await pinned(f), [number]);
  } finally {
    await f.close();
  }
});

test('a database from before the pins were kept answers with what WhatsApp said', async () => {
  const f = fixture({
    seed: (store) => {
      seed(store);
      store.observeMapping(pn, lid, 'lid-mapping.update');
      store.observeChat({ id: pn, pinned: second });
      store.observeChat({ id: lid, pinned: null });
      store.observeChat({ id: ana, pinned: second });
    },
  });
  try {
    assert.deepEqual(await pinned(f), [ana]);
    phone(f, lid, true);
    assert.equal((await pinned(f)).length, 2);
  } finally {
    await f.close();
  }
});

test('a pin that hangs holds back the other changes, as in the SDK, and loses none', async () => {
  let answer = () => {};
  let requests = 0;
  const f = fixture({
    seed,
    patched: () => {
      const reply = patchReply(++requests);
      return f.patches.at(-1)?.index[1] === caio
        ? new Promise((resolve) => (answer = () => resolve(reply)))
        : reply;
    },
  });
  try {
    const done = await f.send(pin(ana));
    const hanging = f.send(pin(caio));
    await settled();
    const waiting = f.send(pin(bia));
    assert.deepEqual(await f.send(pin(ana)), done);
    const unpinning = f.send(pin(ana, false));
    assert.equal(f.patches.length, 2);
    answer();
    await Promise.all([hanging, waiting, unpinning]);
    // Those that waited for it go together.
    assert.equal(f.patches.length, 4);
    assert.equal(requests, 3);
    assert.equal((await pinned(f)).length, 2);
  } finally {
    await f.close();
  }
});

test('the last change answers for a person, on either half, and the record names the LID', async () => {
  const f = fixture({
    seed: (store) => {
      seed(store);
      store.observeMapping(pn, lid, 'lid-mapping.update');
      // The number is the half in use, and the history says it was not pinned.
      store.observeChat({
        id: pn,
        pinned: 0,
        conversationTimestamp: second + 500,
      });
      store.observeMessage(
        { ...text(pn, 'newest'), messageTimestamp: second + 500 },
        false,
      );
    },
  });
  try {
    phone(f, lid, true);
    assert.equal((await pinned(f)).length, 1);
    phone(f, lid, false);
    assert.deepEqual(await pinned(f), []);
    const { patchJid } = await f.send(pin(pn));
    assert.equal(patchJid, lid);
    assert.deepEqual(f.patches[0]?.index, ['pin_v1', lid]);
    assert.ok(await pinnedAt(f, pn));
    phone(f, lid, false);
    assert.deepEqual(await pinned(f), []);
    // A sync from the start brings an old record of the number too.
    const record = (jid: string, value: boolean, timestamp: number) =>
      ({
        index: ['pin_v1', jid],
        syncAction: { value: { timestamp, pinAction: { pinned: value } } },
      }) as ChatMutation;
    f.sync(record(lid, false, Date.now()), record(pn, true, second * 1000));
    assert.deepEqual(await pinned(f), []);
    phone(f, lid, true);
    // The halves are no longer proven to be one person: it is still one pin.
    f.ev.emit('lid-mapping.update', { pn, lid: ana });
    assert.deepEqual(await pinned(f), [lid]);
    phone(f, lid, false);
    assert.deepEqual(await pinned(f), []);
  } finally {
    await f.close();
  }
});

test('a person with a number and a LID is pinned once, in the chat in use', async () => {
  const f = fixture({
    seed: (store) => {
      seed(store);
      store.observeMapping(pn, lid, 'lid-mapping.update');
      // A pin from before the conversation moved to the LID.
      store.observeChat({ id: pn, archived: false, pinned: second });
    },
  });
  try {
    assert.equal((await pinned(f)).length, 1);
    const { patchJid } = await f.send(pin(pn, false));
    assert.equal(patchJid, lid);
    assert.equal(f.patches[0]?.index[1], lid);
    assert.deepEqual(await pinned(f), []);
    await f.send(pin(pn, true));
    assert.equal((await pinned(f)).length, 1);
    assert.equal(await pinnedAt(f, pn), await pinnedAt(f, lid));
  } finally {
    await f.close();
  }
});

test('a pin says which chat and whether to pin it', () => {
  const command = pin(lid) as unknown as Record<string, unknown>;
  assert.deepEqual(parseCommand(command), command);
  for (const change of [{ value: undefined }, { value: 1 }, { jid: 'x' }])
    assert.throws(() => parseCommand({ ...command, ...change }));
  assert.throws(() => parseCommand({ command: 'chats', pinned: false }));
});
