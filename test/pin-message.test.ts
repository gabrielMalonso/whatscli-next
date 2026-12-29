import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { parseCommand } from '../src/protocol.js';
import type { Command } from '../src/protocol.js';
import type { Store } from '../src/store.js';
import {
  bob,
  fixture,
  group,
  lid,
  pn,
  refusal,
  text,
} from './fixtures/send-runtime.js';

process.umask(0o077);
const now = Math.floor(Date.now() / 1000);
const day = 86_400;
const own = '900000000000299@lid';
const { PIN_FOR_ALL, UNPIN_FOR_ALL } = proto.Message.PinInChatMessage.Type;

type Fixture = ReturnType<typeof fixture>;
type Row = {
  id: string;
  pinned?: { at: number; until: number | null };
};
const pin = (jid: string, id: string, change: object = {}): Command =>
  ({
    command: 'pin-message',
    key: `pin ${id}`,
    jid,
    target: { id, fromMe: false },
    value: true,
    duration: '7d',
    ...change,
  }) as Command;
const unpin = (jid: string, id: string, change: object = {}) =>
  pin(jid, id, {
    key: `unpin ${id}`,
    value: false,
    duration: undefined,
    ...change,
  });
const listed = async (f: Fixture, jid: string) =>
  ((await f.runtime.execute({ command: 'pinned-messages', jid })) as Row[]).map(
    ({ id, pinned }) => {
      assert.ok(pinned);
      return id;
    },
  );
const row = async (f: Fixture, jid: string, id: string) =>
  ((await f.rows(jid)) as unknown as Row[]).find((one) => one.id === id);
/** A pin that arrives as a message of someone in the chat. */
const pinned = (
  jid: string,
  id: string,
  {
    target,
    type = PIN_FOR_ALL,
    seconds = 7 * day,
    at = now,
    fromMe = false,
  }: {
    target: proto.IMessageKey;
    type?: proto.Message.PinInChatMessage.Type;
    seconds?: number;
    at?: number;
    fromMe?: boolean;
  },
): WAMessage =>
  text(
    jid,
    id,
    { fromMe, ...(jid === group && !fromMe ? { participant: bob } : {}) },
    {
      messageTimestamp: at,
      message: {
        pinInChatMessage: {
          key: { remoteJid: jid, ...target },
          type,
          senderTimestampMs: at * 1000,
        },
        messageContextInfo: { messageAddOnDurationInSecs: seconds },
      },
    },
  );
const arrive = (f: Fixture, ...messages: WAMessage[]) =>
  f.ev.emit('messages.upsert', { type: 'notify', messages });
/** Five messages of the group, `m1` the oldest one. */
const five = (store: Store) => {
  for (const n of [1, 2, 3, 4, 5])
    store.observeMessage(
      {
        ...text(group, `m${n}`, { participant: bob }),
        messageTimestamp: now - 1000 + n,
      },
      false,
    );
};

test('a pin goes as WhatsApp Web sends it, and shows here once the server accepts it', async () => {
  const f = fixture({ route: lid });
  try {
    const { messageId } = await f.send(pin(lid, 'theirs'));
    const content = f.sends[0]![1] as {
      pin: object;
      type: number;
      time: number;
    };
    assert.deepEqual(content.pin, {
      remoteJid: lid,
      id: 'theirs',
      fromMe: false,
    });
    assert.deepEqual(await listed(f, lid), []);
    f.ack(lid, messageId!);
    assert.deepEqual(await listed(f, lid), ['theirs']);
    const { at, until } = (await row(f, lid, 'theirs'))!.pinned!;
    assert.equal(until, at + 7 * day * 1000);
    assert.equal((await f.send(pin(lid, 'theirs'))).messageId, messageId);
    assert.equal(f.sends.length, 1);
    await assert.rejects(f.send(pin(lid, 'theirs', { duration: '24h' })), {
      code: 'KEY_CONFLICT',
    });
    const undone = await f.send(unpin(lid, 'theirs'));
    assert.deepEqual(await listed(f, lid), ['theirs']);
    f.ack(lid, undone.messageId!);
    assert.deepEqual(await listed(f, lid), []);
    assert.equal((await row(f, lid, 'theirs'))!.pinned, undefined);
  } finally {
    await f.close();
  }
});

test('the wire has the author, the kind and the seconds, and always is a zero', async () => {
  const f = fixture();
  try {
    for (const command of [
      pin(group, 'theirs', { duration: '24h' }),
      pin(group, 'mine', {
        target: { id: 'mine', fromMe: true },
        duration: 'forever',
      }),
      unpin(group, 'theirs'),
    ])
      f.ack(group, (await f.send(command)).messageId!);
    const sent = (await f.rows(group)) as unknown as { id: string }[];
    assert.ok(sent.length);
    assert.deepEqual(
      f.generated.map((message) => {
        const bytes = proto.Message.encode(message.message!).finish();
        const { pinInChatMessage, messageContextInfo } =
          proto.Message.decode(bytes);
        const { id, participant } = pinInChatMessage!.key!;
        return [
          id,
          participant,
          pinInChatMessage!.type,
          messageContextInfo!.messageAddOnDurationInSecs,
        ];
      }),
      [
        ['theirs', bob, PIN_FOR_ALL, day],
        ['mine', own, PIN_FOR_ALL, 0],
        ['theirs', bob, UNPIN_FOR_ALL, 0],
      ],
    );
    assert.deepEqual(await listed(f, group), ['mine']);
    assert.equal((await row(f, group, 'mine'))!.pinned!.until, null);
  } finally {
    await f.close();
  }
});

test('the pins of other people and of the phone count, the last one wins, and each has an end', async () => {
  const target = { id: 'theirs', fromMe: true, participant: bob };
  const mine = { id: 'mine', fromMe: false, participant: own };
  const f = fixture({
    seed: (store) => {
      // From before the update, and over already.
      store.observeMessage(
        pinned(group, 'old', { target, seconds: day, at: now - 2 * day }),
        false,
      );
    },
  });
  try {
    assert.deepEqual(await listed(f, group), []);
    arrive(f, pinned(group, 'p1', { target: mine, at: now - 50 }));
    assert.deepEqual(await listed(f, group), ['mine']);
    arrive(f, pinned(group, 'p2', { target, fromMe: true, at: now - 40 }));
    assert.equal((await listed(f, group)).length, 2);
    arrive(
      f,
      pinned(group, 'p3', { target: mine, type: UNPIN_FOR_ALL, at: now - 30 }),
      // An older one that comes late.
      pinned(group, 'p4', { target: mine, at: now - 45 }),
    );
    assert.deepEqual(await listed(f, group), ['theirs']);
    // A deleted message is not a pinned one.
    f.ev.emit('messages.delete', {
      keys: [
        { remoteJid: group, id: 'theirs', fromMe: false, participant: bob },
      ],
    });
    assert.deepEqual(await listed(f, group), []);
  } finally {
    await f.close();
  }
});

test('a fifth pin is refused and names the one WhatsApp would replace', async () => {
  const f = fixture({ seed: five });
  try {
    // The oldest message, though the last one pinned.
    for (const id of ['m2', 'm3', 'm4', 'm1'])
      f.ack(group, (await f.send(pin(group, id))).messageId!);
    assert.deepEqual(await listed(f, group), ['m4', 'm3', 'm2', 'm1']);
    await assert.rejects(f.send(pin(group, 'm5')), (error: unknown) => {
      assert.ok(refusal('too-many-pinned-messages')(error));
      assert.deepEqual(
        (error as { details: { oldest: object } }).details.oldest,
        { id: 'm1', fromMe: false, participant: bob },
      );
      return true;
    });
    assert.equal(await f.request('pin m5'), null);
    // One already pinned is no fifth.
    await f.send(pin(group, 'm2', { key: 'again', duration: '24h' }));
    f.ack(group, (await f.send(unpin(group, 'm1'))).messageId!);
    // Two at once for one place.
    const asked = await Promise.allSettled(
      ['m1', 'm5'].map((id) => f.send(pin(group, id, { key: `last ${id}` }))),
    );
    assert.deepEqual(asked.map(({ status }) => status).sort(), [
      'fulfilled',
      'rejected',
    ]);
  } finally {
    await f.close();
  }
});

test('a pin or unpin that the server accepted counts, also when the SDK did not return it', async () => {
  const send = () => {
    throw new Error('Fictional failure');
  };
  const first = fixture({ send });
  const pinning = pin(lid, 'theirs', { duration: 'forever' });
  assert.equal((await first.send(pinning)).attempt, 'uncertain');
  await first.close();
  const f = fixture({ directory: first.directory, send });
  try {
    const { messageId } = await f.send(pinning);
    assert.deepEqual(await listed(f, lid), []);
    f.ack(lid, messageId!);
    assert.deepEqual(await listed(f, lid), ['theirs']);
    assert.equal((await row(f, lid, 'theirs'))!.pinned!.until, null);
    const undone = await f.send(unpin(lid, 'theirs'));
    assert.equal(undone.attempt, 'uncertain');
    assert.deepEqual(await listed(f, lid), ['theirs']);
    f.ack(lid, undone.messageId!);
    assert.deepEqual(await listed(f, lid), []);
    assert.equal(f.sends.length, 1);
  } finally {
    await f.close();
  }
});

/** The chat of a JID as the list shows it. */
const listedChat = async (f: Fixture, jid: string) => {
  const found = (
    (await f.runtime.execute({
      command: 'chats',
      limit: 100,
      offset: 0,
      include: ['last-message'],
    })) as {
      jid: string;
      activity: { timestamp: number };
      unread: boolean;
      latestIncoming: { id: string } | null;
      lastMessage: { id: string; timestamp: number; contentType: string };
    }[]
  ).find((one) => one.jid === jid)!;
  const { activity, unread, latestIncoming, lastMessage: last } = found;
  return {
    row: [last.id, last.timestamp, last.contentType],
    rest: { at: activity.timestamp, unread, latest: latestIncoming?.id },
  };
};
/** What the SDK makes of a message that arrives live. */
const live = (f: Fixture, message: WAMessage) => {
  f.ev.emit('chats.update', [
    {
      id: message.key.remoteJid!,
      messages: [{ message }],
      conversationTimestamp: message.messageTimestamp!,
      ...(message.key.fromMe ? {} : { unreadCount: 1 }),
    },
  ]);
  arrive(f, message);
};

test('a pin of the account is the last message once accepted, and does not move the chat', async () => {
  const f = fixture();
  const chat = () => listedChat(f, lid);
  const target = { id: 'theirs', fromMe: false };
  try {
    const before = await chat();
    const refused = await f.send(pin(lid, 'theirs', { key: 'refused' }));
    assert.deepEqual(await chat(), before);
    f.status(lid, refused.messageId!, proto.WebMessageInfo.Status.ERROR);
    assert.deepEqual(await chat(), before);
    const { messageId } = await f.send(pin(lid, 'theirs'));
    assert.deepEqual(await chat(), before);
    f.ack(lid, messageId!);
    const shown = await chat();
    assert.equal(shown.row[0], messageId);
    assert.ok(Number(shown.row[1]) >= now);
    assert.equal(shown.row[2], 'pinInChatMessage');
    assert.deepEqual(shown.rest, before.rest);
    f.ack(lid, (await f.send(unpin(lid, 'theirs'))).messageId!);
    assert.deepEqual(await listed(f, lid), []);
    assert.deepEqual(await chat(), shown);
    // The same from the phone.
    const phone = { target, fromMe: true };
    live(f, pinned(lid, 'p1', { ...phone, at: now + 50 }));
    const again = {
      row: ['p1', now + 50, 'pinInChatMessage'],
      rest: before.rest,
    };
    assert.deepEqual(await chat(), again);
    live(f, pinned(lid, 'p2', { ...phone, type: UNPIN_FOR_ALL, at: now + 60 }));
    assert.deepEqual(await chat(), again);
  } finally {
    await f.close();
  }
});

test('a pin of another person is the last message, and is not a message to answer', async () => {
  for (const jid of [lid, group]) {
    const f = fixture();
    const target = { id: 'theirs', fromMe: false };
    try {
      arrive(
        f,
        text(
          jid,
          'question',
          { fromMe: false, ...(jid === group ? { participant: bob } : {}) },
          { messageTimestamp: now + 1 },
        ),
      );
      // Read on the phone.
      f.ev.emit('chats.update', [{ id: jid, unreadCount: 0 }]);
      const before = await listedChat(f, jid);
      assert.equal(before.rest.unread, false);
      assert.equal(before.rest.latest, 'question');
      live(f, pinned(jid, 'p1', { target, at: now + 50 }));
      const shown = {
        row: ['p1', now + 50, 'pinInChatMessage'],
        rest: before.rest,
      };
      assert.deepEqual(await listedChat(f, jid), shown);
      live(f, pinned(jid, 'p2', { target, type: UNPIN_FOR_ALL, at: now + 60 }));
      assert.deepEqual(await listedChat(f, jid), shown);
      // From history, with the times the SDK takes from it.
      const old = pinned(jid, 'p3', { target, at: now + 70 });
      f.ev.emit('messaging-history.set', {
        chats: [
          {
            id: jid,
            messages: [{ message: old }],
            lastMessageRecvTimestamp: now + 70,
          },
        ],
        contacts: [],
        messages: [old],
      });
      assert.deepEqual(await listedChat(f, jid), {
        row: ['p3', now + 70, 'pinInChatMessage'],
        rest: before.rest,
      });
      // A message after it does all that.
      const next = text(
        jid,
        'next',
        { fromMe: false, ...(jid === group ? { participant: bob } : {}) },
        { messageTimestamp: now + 80 },
      );
      live(f, next);
      const after = await listedChat(f, jid);
      assert.equal(after.row[0], 'next');
      assert.deepEqual(after.rest, {
        at: now + 80,
        unread: true,
        latest: 'next',
      });
    } finally {
      await f.close();
    }
  }
});

test('a pin waits for the answer of the server when it is asked to', async () => {
  const f = fixture();
  try {
    const sent = f.send(pin(lid, 'theirs', { waitAckMs: 5000 }));
    // Well after the SDK returns.
    while ((await f.request('pin theirs'))?.attempt !== 'sdk-returned')
      await new Promise((resolve) => setTimeout(resolve, 10));
    await new Promise((resolve) => setTimeout(resolve, 50));
    f.ack(lid, f.generated[0]!.key.id!);
    assert.equal((await sent).acceptance, 'server-ack');
  } finally {
    await f.close();
  }
});

test('a message stored twice is one pinned message, and each copy says so', async () => {
  const f = fixture({
    route: lid,
    seed: (store) => {
      store.observeMapping(pn, lid, 'lid-mapping.update');
      // The history has the author only in the message.
      store.observeMessage(
        text(group, 'theirs', {}, { participant: bob }),
        false,
      );
    },
  });
  try {
    arrive(
      f,
      // Stored under the number and under the LID.
      pinned(lid, 'p1', { target: { id: 'theirs', fromMe: true } }),
      pinned(group, 'p2', {
        target: { id: 'theirs', fromMe: false, participant: bob },
      }),
    );
    for (const jid of [lid, group]) {
      assert.deepEqual(await listed(f, jid), ['theirs']);
      const copies = ((await f.rows(jid)) as unknown as Row[]).filter(
        ({ id }) => id === 'theirs',
      );
      assert.equal(copies.length, 2);
      assert.ok(copies.every(({ pinned }) => pinned));
    }
  } finally {
    await f.close();
  }
});

test('in a direct chat a pin is found also when its key is as the account sees it', async () => {
  const ids = ['d1', 'd2', 'd3', 'd4'];
  const f = fixture({
    seed: (store) => {
      for (const id of ids) store.observeMessage(text(lid, id), false);
    },
  });
  const change = (
    kind: string,
    type: proto.Message.PinInChatMessage.Type,
    fromMe: boolean,
    at: number,
  ) =>
    arrive(
      f,
      ...ids.map((id) =>
        pinned(lid, `${kind} ${id}`, {
          target: { id, fromMe },
          type,
          seconds: 0,
          at,
        }),
      ),
    );
  try {
    // The history can give it so, and the live one is as its sender sees it.
    change('pin', PIN_FOR_ALL, false, now - 60);
    assert.deepEqual((await listed(f, lid)).sort(), ids);
    change('unpin', UNPIN_FOR_ALL, true, now);
    assert.deepEqual(await listed(f, lid), []);
    await f.send(pin(lid, 'theirs'));
    assert.equal(f.sends.length, 1);
  } finally {
    await f.close();
  }
});

test('a pinned message that is not stored here takes a place', async () => {
  const f = fixture({ seed: five });
  try {
    for (const n of [1, 2, 3, 4])
      arrive(f, pinned(group, `p${n}`, { target: { id: `away ${n}` } }));
    assert.deepEqual(await listed(f, group), []);
    await assert.rejects(
      f.send(pin(group, 'm1')),
      refusal('too-many-pinned-messages'),
    );
    arrive(
      f,
      pinned(group, 'p5', { target: { id: 'away 1' }, type: UNPIN_FOR_ALL }),
    );
    await f.send(pin(group, 'm1'));
    assert.equal(f.sends.length, 1);
  } finally {
    await f.close();
  }
});

test('the row of a pin says whether it pins, and which message, as the account sees it', async () => {
  const f = fixture({ seed: five });
  const notice = async (jid: string, id: string) =>
    ((await row(f, jid, id)) as { pin?: object } | undefined)?.pin;
  const theirs = { id: 'm1', fromMe: false, participant: bob };
  try {
    const { messageId } = await f.send(pin(group, 'm1'));
    f.ack(group, messageId!);
    const undone = (await f.send(unpin(group, 'm1'))).messageId!;
    f.ack(group, undone);
    assert.deepEqual(await notice(group, messageId!), {
      value: true,
      target: theirs,
    });
    assert.deepEqual(await notice(group, undone), {
      value: false,
      target: theirs,
    });
    assert.equal(await notice(group, 'm1'), undefined);
    const cases: [string, proto.IMessageKey, object][] = [
      // Bob names a message of his own as his.
      [group, { id: 'm2', fromMe: true, participant: bob }, { id: 'm2' }],
      // Not stored here: what the pin says.
      [group, { id: 'x1', fromMe: true }, { id: 'x1' }],
      [group, { id: 'x2', participant: bob }, { id: 'x2' }],
      [group, { id: 'x3', participant: own }, { id: 'x3', fromMe: true }],
      [group, { id: 'x4', fromMe: false }, { id: 'x4', fromMe: null }],
      [lid, { id: 'theirs', fromMe: true }, { id: 'theirs', fromMe: false }],
      [lid, { id: 'x5', fromMe: true }, { id: 'x5', fromMe: null }],
      [lid, { id: 'x6', fromMe: false }, { id: 'x6', fromMe: null }],
    ];
    for (const [n, [jid, target, expected]] of cases.entries()) {
      const type = n % 2 ? UNPIN_FOR_ALL : PIN_FOR_ALL;
      arrive(f, pinned(jid, `n${n}`, { target, type }));
      assert.deepEqual(
        await notice(jid, `n${n}`),
        {
          value: type === PIN_FOR_ALL,
          target: 'fromMe' in expected ? expected : { ...theirs, ...expected },
        },
        `case ${n}`,
      );
    }
    // The author is only in the pin.
    arrive(f, text(group, 'm6', { fromMe: false }));
    arrive(f, pinned(group, 'n9', { target: { id: 'm6', participant: bob } }));
    assert.deepEqual(await notice(group, 'n9'), {
      value: true,
      target: { ...theirs, id: 'm6' },
    });
  } finally {
    await f.close();
  }
});

test('a pin that WhatsApp refused does not count', async () => {
  const f = fixture();
  try {
    const { messageId } = await f.send(pin(lid, 'theirs'));
    f.status(lid, messageId!, proto.WebMessageInfo.Status.ERROR);
    assert.deepEqual(await listed(f, lid), []);
  } finally {
    await f.close();
  }
});

test('who cannot pin, and what cannot be pinned, is refused before anything is recorded', async () => {
  const restricted = {
    restrict: true,
    participants: [{ id: own, admin: null as string | null }],
  };
  const f = fixture({
    group: restricted,
    seed: (store) =>
      store.observeMessage(
        pinned(lid, 'envelope', { target: { id: 'theirs' } }),
        false,
      ),
  });
  try {
    await assert.rejects(
      f.send(pin(group, 'theirs')),
      refusal('only-admins-can-pin'),
    );
    await assert.rejects(f.send(pin(lid, 'envelope')), refusal('not-pinnable'));
    await assert.rejects(f.send(pin(lid, 'missing')), refusal());
    assert.equal(await f.request('pin theirs'), null);
    assert.equal(f.sends.length, 0);
    Object.assign(restricted.participants[0]!, { admin: 'admin' });
    await f.send(pin(group, 'theirs'));
    assert.equal(f.sends.length, 1);
  } finally {
    await f.close();
  }
});

test('a person with a number and a LID has one set of pinned messages', async () => {
  const f = fixture({
    route: lid,
    seed: (store) => {
      store.observeMapping(pn, lid, 'lid-mapping.update');
      store.observeMessage(text(pn, 'by number'), false);
    },
  });
  try {
    arrive(f, pinned(lid, 'p1', { target: { id: 'by number', fromMe: true } }));
    assert.deepEqual(await listed(f, pn), ['by number']);
    assert.deepEqual(await listed(f, lid), ['by number']);
    assert.ok((await row(f, lid, 'by number'))!.pinned);
  } finally {
    await f.close();
  }
});

test('a pin says which message, whether to pin it and for how long', () => {
  const command = pin(lid, 'theirs') as unknown as Record<string, unknown>;
  assert.deepEqual(parseCommand(command), command);
  for (const change of [
    { value: undefined },
    { duration: undefined },
    { duration: '30d' },
    { value: false },
  ])
    assert.throws(() => parseCommand({ ...command, ...change }));
});
