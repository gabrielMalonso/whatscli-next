import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initAuthCreds, makeEventBuffer, proto } from 'baileys';
import type { ChatUpdate, WAMessage, WASocket } from 'baileys';
import { pino } from 'pino';
import { isLid } from '../src/identity.js';
import { createRuntime } from '../src/runtime.js';
import { object } from '../src/protocol.js';
import { formatResponse } from '../src/response.js';
import { CliReads } from '../src/store-cli-reads.js';
import { Store } from '../src/store.js';
import { appStateSeam, mutation, patchReply } from './fixtures/app-state.js';

// A `read` the server accepted counts as read, but never over a message its
// range did not cover. See docs/decisions.md and docs/internals/read-unread.md.

process.umask(0o077);
const jid = '12025550101@s.whatsapp.net';
const peerLid = '900000000000101@lid';
const me = '12025550199@s.whatsapp.net';
const base = 1700000000;
const logger = pino({ level: 'silent' });
const { CIPHERTEXT } = proto.WebMessageInfo.StubType;

type Reply = 'matched' | 'unmatched' | 'missing';

function message(
  id: string,
  timestamp: number,
  extra: Partial<WAMessage> = {},
): WAMessage {
  return {
    key: { remoteJid: jid, id, fromMe: false },
    messageTimestamp: timestamp,
    message: { conversation: 'Fictional fixture' },
    ...extra,
  };
}
const placeholder = (id: string, timestamp: number): WAMessage =>
  message(id, timestamp, { message: null, messageStubType: CIPHERTEXT });
const own = (id: string, timestamp: number): WAMessage =>
  message(id, timestamp, { key: { remoteJid: jid, id, fromMe: true } });

/** As the SDK holds an app-state update back until the chat itself arrives. */
const onceUpserted: NonNullable<ChatUpdate['conditional']> = (data) =>
  data.chatUpserts[jid] ? true : undefined;

/** A chat with an unread count and one stored incoming message at `base`. */
function fixture(unreadCount: number | null = 2) {
  const directory = mkdtempSync(join(tmpdir(), 'effective-read-'));
  const store = new Store(directory);
  store.set('auth', 'creds', {
    ...initAuthCreds(),
    me: { id: me, lid: '900000000000099@lid', name: 'Fictional owner' },
  });
  store.observeChat({ id: jid, unreadCount, archived: false });
  store.observeMessage(message('seen', base));
  store.close();
  return connect(directory);
}

function connect(directory: string) {
  const ev = makeEventBuffer(logger);
  const appState = appStateSeam();
  let version = 0;
  let reply: Reply = 'matched';
  let beforeReply: (() => void) | undefined;
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      appState.connect(config);
      return {
        ev,
        ws: { isClosed: true },
        ...appState.one,
        appPatch: async (...[patch]: Parameters<WASocket['appPatch']>) => {
          version++;
          beforeReply?.();
          if (reply !== 'missing')
            appState.reply(
              patch,
              version,
              patchReply(reply === 'matched' ? version : version + 10),
            );
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  const upsert = (msg: WAMessage, type: 'notify' | 'append' = 'notify') =>
    ev.emit('messages.upsert', { messages: [msg], type });
  const f = {
    directory,
    runtime,
    ev,
    upsert,
    /** An unread count for this message, as the SDK's processMessage emits it. */
    count: (msg: WAMessage, chatJid = jid) =>
      ev.emit('chats.update', [
        {
          id: chatJid,
          unreadCount: 1,
          messages: [{ message: msg }],
        },
      ]),
    history: (messages: WAMessage[], chats: ChatUpdate[] = []) =>
      ev.emit('messaging-history.set', {
        chats: chats as never,
        contacts: [],
        messages,
      }),
    synced: (read: boolean) =>
      appState.sync(++version + 100, [
        mutation({ read }, jid, { timestamp: (base + 50) * 1000 }),
      ]),
    receipt: (id: string, readAt: number) =>
      ev.emit('message-receipt.update', [
        {
          key: { remoteJid: jid, id, fromMe: false },
          receipt: { userJid: me, readTimestamp: readAt },
        },
      ]),
    /** Marks through the CLI; `during` runs between its range and the response. */
    mark: async (
      value: boolean,
      key: string,
      options: { reply?: Reply; during?: () => void } = {},
    ) => {
      reply = options.reply ?? 'matched';
      beforeReply = options.during;
      return object(
        await runtime.execute({ command: 'mark-read', jid, value, key }),
      );
    },
    chat: async (chatJid = jid) =>
      object(await runtime.execute({ command: 'chat', jid: chatJid })),
    queue: async (filters: Record<string, unknown>) =>
      (
        (await runtime.execute({
          command: 'chats',
          limit: 100,
          offset: 0,
          ...filters,
        } as never)) as unknown[]
      ).map(object),
    events: async (kind: string) =>
      (
        (await runtime.execute({
          command: 'events',
          kind,
          after: 0,
        })) as unknown[]
      ).map((entry) => object(object(entry).data)),
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
  return f;
}
type Live = ReturnType<typeof fixture>;

function stored<T>(directory: string, use: (store: Store) => T): T {
  const store = new Store(directory);
  try {
    return use(store);
  } finally {
    store.close();
  }
}

test('decision: an accepted CLI read is the answer in chat, chats filters and feedback, and survives restart', async () => {
  const f = fixture();
  let basis: Record<string, unknown>;
  try {
    const result = await f.mark(true, 'fictional-read');
    assert.deepEqual(result.feedback, {
      serverResponse: 'version-matched',
      stateObservation: 'accepted',
    });
    const chat = await f.chat();
    basis = object(chat.unreadBasis);
    assert.equal(chat.unread, false);
    assert.equal(chat.unreadCount, null);
    assert.deepEqual(chat.pending, {});
    assert.deepEqual(basis, {
      source: 'server-accepted',
      key: 'fictional-read',
      serverVersion: 1,
      at: object(object(result.request).appStateResponse).receivedAt,
    });
    assert.equal(object(object(chat.sdkReported).unread).value, false);
    const compact = object(
      formatResponse('chat', { ok: true, data: chat }).data,
    );
    assert.deepEqual(compact.unreadBasis, basis);
    assert.equal('pending' in compact, false);

    for (const unread of [false, 'not-true'])
      assert.deepEqual(
        (await f.queue({ unread })).map((row) => [row.jid, row.matchedBy]),
        [[jid, { unread: 'server-accepted' }]],
      );
    for (const unread of [true, 'unknown'])
      assert.deepEqual(await f.queue({ unread }), []);
    // Strictly observed: the count from before the read says nothing now.
    for (const unread of [true, false])
      assert.deepEqual(await f.queue({ unread, observedOnly: true }), []);
    assert.deepEqual(
      (await f.queue({ unread: 'unknown', observedOnly: true })).map(
        (row) => 'matchedBy' in row,
      ),
      [false],
    );
    assert.deepEqual(await f.events('chat-read-effective'), [
      { jid, ...basis },
    ]);
  } finally {
    await f.close();
  }
  stored(f.directory, (store) => {
    store.observeMapping(jid, peerLid, 'lid-mapping.update');
    const peer = object(store.linkedPeer(peerLid));
    assert.equal(peer.unread, false);
    assert.deepEqual(peer.unreadBasis, basis);
  });
  const offline = createRuntime({ dataDir: f.directory, connect: false });
  try {
    const replay = object(
      await offline.execute({
        command: 'mark-read',
        jid,
        value: true,
        key: 'fictional-read',
      }),
    );
    assert.equal(object(replay.feedback).stateObservation, 'accepted');
    assert.deepEqual(object(replay.localChat).unreadBasis, basis);
  } finally {
    await offline.close();
  }
});

for (const [reply, value] of [
  ['unmatched', true],
  ['missing', true],
  // Only `read` is in effect on acceptance.
  ['matched', false],
] as const)
  test(`a ${reply} response to ${value ? 'read' : 'unread'} stays pending, and an observation resolves it`, async () => {
    const f = fixture();
    try {
      const result = await f.mark(value, 'fictional-key', { reply });
      assert.equal(object(result.feedback).stateObservation, 'pending');
      const chat = await f.chat();
      assert.equal(chat.unread, null);
      assert.equal(chat.unreadBasis, undefined);
      assert.deepEqual(chat.pending, {
        unread: { key: 'fictional-key', value: !value },
      });
      f.ev.emit('chats.update', [{ id: jid, unreadCount: 0 }]);
      assert.equal((await f.chat()).unread, false);
      assert.deepEqual((await f.chat()).pending, {});
    } finally {
      await f.close();
    }
  });

/** What must keep a chat from counting as read, during the read or after it. */
const ends: [string, (f: Live) => void][] = [
  ['a newer placeholder', (f) => f.upsert(placeholder('new', base + 10))],
  [
    'a newer message only history sync stored',
    (f) => f.history([message('new', base + 10)]),
  ],
  [
    'a message with an older timestamp',
    (f) => f.upsert(message('late', base - 10), 'append'),
  ],
  [
    'a message in the same second',
    (f) => f.upsert(message('same-second', base), 'append'),
  ],
  ['an older placeholder', (f) => f.upsert(placeholder('late', base - 10))],
  [
    'a message without a timestamp',
    (f) => f.upsert(message('undated', 0), 'append'),
  ],
  [
    'a covered message delivered again with a newer timestamp',
    (f) => f.upsert(message('seen', base + 10), 'append'),
  ],
  [
    'a counted message whose content was never stored',
    (f) => f.count(message('lost', base + 10)),
  ],
  [
    'a placeholder still in the SDK buffer',
    (f) => {
      f.ev.buffer();
      f.upsert(placeholder('buffered', base + 10));
    },
  ],
  [
    'an older placeholder still in the SDK buffer',
    (f) => {
      f.ev.buffer();
      f.upsert(placeholder('buffered', base - 10));
    },
  ],
  [
    'a history message still in the SDK buffer',
    (f) => {
      f.ev.buffer();
      f.history([message('buffered', base + 10)]);
    },
  ],
  [
    'an unread count in a snapshot',
    (f) => f.ev.emit('chats.upsert', [{ id: jid, unreadCount: 3 }]),
  ],
  [
    'a manual marker',
    (f) => f.ev.emit('chats.update', [{ id: jid, unreadCount: -1 }]),
  ],
  [
    'markedAsUnread',
    (f) => f.ev.emit('chats.update', [{ id: jid, markedAsUnread: true }]),
  ],
  ['a synced unread whose counter never comes', (f) => f.synced(false)],
  [
    'a deletion before a new conversation',
    (f) => {
      f.ev.emit('chats.delete', [jid]);
      f.upsert(placeholder('new', base - 5));
    },
  ],
  [
    // The observed zero alone would still say read.
    'a deletion and a chat update without a count',
    (f) => {
      f.ev.emit('chats.delete', [jid]);
      f.ev.emit('chats.update', [{ id: jid, archived: false }]);
    },
  ],
];
for (const seed of [2, 0, null])
  for (const [name, event] of ends) {
    const state = seed === null ? 'unknown' : seed ? 'unread' : 'read';
    for (const when of ['before the response', 'after it'] as const)
      test(`a chat observed ${state} does not count as read by a CLI read after ${name}, ${when}`, async () => {
        const f = fixture(seed);
        const check = async (chat: Record<string, unknown>) => {
          assert.notEqual(chat.unread, false);
          assert.equal(chat.unreadBasis, undefined);
        };
        try {
          await f.mark(
            true,
            'fictional-read',
            when === 'after it' ? {} : { during: () => event(f) },
          );
          if (when === 'after it') {
            assert.equal((await f.chat()).unread, false);
            event(f);
          }
          await check(await f.chat());
          for (const row of await f.queue({ unread: false }))
            assert.deepEqual(row.matchedBy, { unread: 'pending-intent' });
        } finally {
          // A buffered message is lost here, as on a stop.
          await f.close();
        }
        const offline = createRuntime({ dataDir: f.directory, connect: false });
        try {
          await check(object(await offline.execute({ command: 'chat', jid })));
        } finally {
          await offline.close();
        }
      });
  }

for (const [name, before] of [
  [
    'a counted message that was never stored',
    (f: Live) => f.count(message('lost', base - 10)),
  ],
  [
    'a placeholder still in the SDK buffer',
    (f: Live) => {
      f.ev.buffer();
      f.upsert(placeholder('buffered', base + 10));
    },
  ],
  [
    'a stored message without a timestamp',
    (f: Live) => f.upsert(message('undated', 0), 'append'),
  ],
] as const)
  test(`an accepted read stays pending when its range left out ${name}`, async () => {
    const f = fixture();
    try {
      before(f);
      const result = await f.mark(true, 'fictional-read');
      assert.deepEqual(result.feedback, {
        serverResponse: 'version-matched',
        stateObservation: 'pending',
      });
      assert.equal((await f.chat()).unread, null);
    } finally {
      await f.close();
    }
  });

for (const [name, lose] of [
  [
    'a placeholder announced before a stop',
    (f: Live) => f.upsert(placeholder('lost', base + 10)),
  ],
  [
    'a counted message only the chat row names',
    (f: Live) =>
      f.history(
        [],
        [
          {
            id: jid,
            unreadCount: 1,
            messages: [{ message: message('lost', base + 10) }],
          },
        ],
      ),
  ],
] as const)
  test(`a read after a restart stays pending while ${name} is not stored`, async () => {
    let f = fixture();
    f.ev.buffer();
    lose(f);
    await f.close();
    f = connect(f.directory);
    try {
      await f.mark(true, 'fictional-read');
      assert.equal((await f.chat()).unread, null);
      // Delivered at last, and covered by the next read.
      f.upsert(placeholder('lost', base + 10));
      await f.mark(true, 'fictional-next');
      assert.equal((await f.chat()).unread, false);
    } finally {
      await f.close();
    }
  });

test('content for a placeholder the read covered makes the chat unknown again', async () => {
  const f = fixture();
  try {
    f.upsert(placeholder('cipher', base + 5));
    await f.mark(true, 'fictional-read');
    assert.equal((await f.chat()).unread, false);
    f.ev.emit('messages.update', [
      {
        key: { remoteJid: jid, id: 'cipher', fromMe: false },
        update: { message: { conversation: 'Fictional late content' } },
      },
    ]);
    assert.notEqual((await f.chat()).unread, false);
  } finally {
    await f.close();
  }
});

test('an own message stored between the range and the response keeps the read pending', async () => {
  const f = fixture();
  try {
    await f.mark(true, 'fictional-read', {
      during: () => f.upsert(own('phone-reply', base + 1), 'append'),
    });
    assert.equal((await f.chat()).unread, null);
  } finally {
    await f.close();
  }
});

test('an accepted read stands through what brings nothing unread', async () => {
  const f = fixture();
  try {
    f.upsert(own('reply', base + 1), 'append');
    f.upsert(message('receipted', base - 5), 'append');
    await f.mark(true, 'fictional-read', {
      // The delivery receipt rewrites a reply the range already lists.
      during: () =>
        f.ev.emit('messages.update', [
          { key: own('reply', base).key, update: { status: 3 } },
        ]),
    });
    f.upsert(own('later-reply', base + 30), 'append');
    f.upsert(message('seen', base));
    f.upsert(
      message('reaction', base + 40, {
        message: {
          reactionMessage: {
            text: '👍',
            key: { remoteJid: jid, id: 'reply', fromMe: true },
          },
        },
      }),
    );
    f.ev.emit('chats.update', [
      { id: jid, markedAsUnread: false, conversationTimestamp: base + 40 },
    ]);
    f.synced(true);
    assert.equal(object((await f.chat()).unreadBasis).key, 'fictional-read');
    // The account read this one on another device before the CLI stored it.
    f.receipt('receipted', base + 50);
    f.upsert(message('read-elsewhere', base - 8), 'append');
    const chat = await f.chat();
    assert.equal(chat.unread, false);
  } finally {
    await f.close();
  }
});

test('a message the own device already read does not end an accepted read', async () => {
  const f = fixture(0);
  try {
    f.receipt('seen', base + 5);
    await f.mark(true, 'fictional-read');
    f.upsert(message('older', base - 5), 'append');
    assert.equal(object((await f.chat()).unreadBasis).key, 'fictional-read');
  } finally {
    await f.close();
  }
});

test('a newer observed zero replaces an accepted read; a buffered older one does not', async () => {
  for (const older of [true, false]) {
    const f = fixture();
    try {
      f.ev.buffer();
      if (older)
        f.ev.emit('chats.update', [
          { id: jid, unreadCount: 0, conditional: onceUpserted },
        ]);
      await f.mark(true, 'fictional-read');
      // The SDK applies a held-back update once its chat arrives.
      f.ev.emit('chats.upsert', [{ id: jid }]);
      if (!older) f.ev.emit('chats.update', [{ id: jid, unreadCount: 0 }]);
      f.ev.flush();
      const chat = await f.chat();
      assert.equal(chat.unread, false);
      assert.equal('unreadBasis' in chat, older);
      assert.equal(chat.unreadCount, older ? null : 0);
    } finally {
      await f.close();
    }
  }
});

test('a held-back state never replaces one observed after it, and replaces one observed before it', async () => {
  const states = [
    { field: 'unread', on: { unreadCount: 3 }, off: { unreadCount: 0 } },
    { field: 'archived', on: { archived: true }, off: { archived: false } },
  ];
  for (const { field, on, off } of states)
    for (const latest of [true, false])
      for (const heldFirst of [true, false]) {
        const f = fixture(null);
        try {
          const [older, newer] = latest ? [off, on] : [on, off];
          const held = { conditional: onceUpserted };
          f.ev.buffer();
          f.ev.emit('chats.update', [
            { id: jid, ...older, ...(heldFirst ? held : {}) },
          ]);
          f.ev.emit('chats.update', [
            { id: jid, ...newer, ...(heldFirst ? {} : held) },
          ]);
          // The SDK applies the held-back update only now.
          f.ev.emit('chats.upsert', [{ id: jid }]);
          f.ev.flush();
          assert.equal((await f.chat())[field], latest);
        } finally {
          await f.close();
        }
      }
});

test('a marker captured before the read and applied after it ends the read', async () => {
  const f = fixture();
  try {
    f.ev.buffer();
    f.ev.emit('chats.update', [
      { id: jid, unreadCount: -1, conditional: onceUpserted },
    ]);
    await f.mark(true, 'fictional-read');
    assert.equal((await f.chat()).unread, false);
    f.ev.emit('chats.upsert', [{ id: jid }]);
    f.ev.flush();
    assert.equal((await f.chat()).unread, true);
  } finally {
    await f.close();
  }
});

test('a newer intent replaces an accepted read, and a late acceptance never revives an older one', async () => {
  const f = fixture();
  try {
    await f.mark(true, 'fictional-first');
    // Accepted, then superseded by a newer intent whose response is unusable.
    await f.mark(false, 'fictional-unread', { reply: 'unmatched' });
    const chat = await f.chat();
    assert.equal(chat.unread, null);
    assert.equal(chat.unreadBasis, undefined);
    let second: Promise<unknown> | undefined;
    const first = f.mark(true, 'fictional-old', {
      during: () => {
        if (!second)
          second = f.mark(false, 'fictional-new', { reply: 'unmatched' });
      },
    });
    await first;
    await second;
    assert.deepEqual(object((await f.chat()).pending).unread, {
      key: 'fictional-new',
      value: true,
    });
  } finally {
    await f.close();
  }
});

test('an unread observed on the linked LID during a PN read wins over its acceptance', async () => {
  const f = fixture();
  try {
    f.ev.emit('lid-mapping.update', { pn: jid, lid: peerLid });
    await f.mark(true, 'fictional-read', {
      during: () =>
        f.ev.emit('chats.update', [{ id: peerLid, unreadCount: 1 }]),
    });
    // The person has one answer, and the LID's is the newer one.
    const chat = await f.chat();
    assert.equal(chat.unread, true);
    assert.deepEqual(chat.pending, {});
    assert.equal(chat.unreadBasis, undefined);
  } finally {
    await f.close();
  }
});

/** A person with two JIDs; a read names `half`, which has the newest message. */
function person(half: string) {
  const f = fixture();
  f.ev.emit('lid-mapping.update', { pn: jid, lid: peerLid });
  if (half === peerLid) {
    f.ev.emit('chats.upsert', [{ id: peerLid, unreadCount: 1 }]);
    f.upsert(
      message('newest', base + 1, {
        key: { remoteJid: peerLid, id: 'newest', fromMe: false },
      }),
    );
  }
  return f;
}

for (const [read, arrival] of [
  [jid, peerLid],
  [peerLid, jid],
] as const)
  for (const [name, arrive] of [
    [
      'a message only history sync stored',
      (f: Live, late: WAMessage) => f.history([late]),
    ],
    [
      "a message still in the SDK's buffer",
      (f: Live, late: WAMessage) => {
        f.ev.buffer();
        f.upsert(late);
      },
    ],
  ] as const)
    for (const when of ['before the response', 'after it'] as const)
      test(`${name}, under the ${isLid(arrival) ? 'LID' : 'PN'}, ends a read of the ${isLid(read) ? 'LID' : 'PN'}, ${when}`, async () => {
        const f = person(read);
        const event = () =>
          arrive(
            f,
            message('other-half', base + 10, {
              key: { remoteJid: arrival, id: 'other-half', fromMe: false },
            }),
          );
        try {
          const { request } = await f.mark(
            true,
            'fictional-read',
            when === 'after it' ? {} : { during: event },
          );
          assert.equal(object(request).patchJid ?? jid, read);
          if (when === 'after it') {
            assert.equal((await f.chat()).unread, false);
            event();
          }
          for (const named of [jid, peerLid]) {
            const chat = await f.chat(named);
            assert.notEqual(chat.unread, false);
            assert.equal(chat.unreadBasis, undefined);
          }
        } finally {
          // A buffered message is lost here, as on a stop.
          await f.close();
        }
      });

for (const half of [jid, peerLid])
  test(`the number of unread messages starts again after an accepted read of the ${isLid(half) ? 'LID' : 'PN'}`, async () => {
    const f = person(half);
    const arrive = (id: string, timestamp: number, to: string) => {
      const live = message(id, timestamp, {
        key: { remoteJid: to, id, fromMe: false },
      });
      f.count(live, to);
      f.upsert(live);
    };
    try {
      arrive('first', base + 10, half);
      arrive('second', base + 20, half);
      const { request } = await f.mark(true, 'fictional-read');
      assert.equal(object(request).patchJid ?? jid, half);
      assert.equal((await f.chat()).unread, false);
      // Under either JID, only what came after the read counts.
      arrive('third', base + 30, half === jid ? peerLid : jid);
      assert.deepEqual((await f.chat()).unreadMessages, { count: 1 });
      arrive('fourth', base + 40, half);
      assert.deepEqual((await f.chat()).unreadMessages, { count: 2 });
    } finally {
      await f.close();
    }
  });

test('an accepted read, and its end, leave no empty state behind', async () => {
  const f = fixture(0);
  const left = (category: string) =>
    stored(f.directory, (store) => store.ids(category));
  try {
    await f.mark(true, 'fictional-read');
    assert.equal((await f.chat()).unread, false);
  } finally {
    await f.close();
  }
  assert.deepEqual(left('pending-chat'), []);
  assert.deepEqual(left('sdk-chat-state'), [jid]);
  const later = connect(f.directory);
  try {
    later.upsert(placeholder('new', base + 10));
    assert.equal((await later.chat()).unread, null);
  } finally {
    await later.close();
  }
  assert.deepEqual(left('sdk-chat-state'), []);
});

// Startup repair of reads the server accepted before they counted as read.

/** One live session as the builds before this rule: the response only stored. */
async function before(
  live: (f: Live) => unknown,
  edit: (store: Store) => void = () => undefined,
) {
  const old = CliReads.prototype as unknown as Record<string, () => unknown>;
  const { acceptRead } = old;
  old.acceptRead = () => false;
  const f = fixture();
  try {
    await live(f);
  } finally {
    await f.close();
    Object.assign(old, { acceptRead });
  }
  stored(f.directory, (store) => {
    store.db.exec(
      "DELETE FROM values_store WHERE category IN ('cli-read','store-repair')",
    );
    edit(store);
  });
  return f.directory;
}

/** One offline start of the upgraded build, then what it left stored. */
async function upgrade(directory: string) {
  const chat = stored(directory, (store) => store.chatView(jid) !== null);
  const runtime = createRuntime({ dataDir: directory, connect: false });
  try {
    const events = (
      (await runtime.execute({
        command: 'events',
        after: 0,
        tail: 100,
      })) as unknown[]
    ).map(object);
    const kind = (name: string) =>
      events.filter((event) => event.kind === name).map((event) => event.data);
    return {
      chat: chat
        ? object(await runtime.execute({ command: 'chat', jid }))
        : { unread: null },
      effective: kind('chat-read-effective'),
      repaired: kind('accepted-reads-repaired'),
      failed: kind('accepted-reads-repair-failed'),
    };
  } finally {
    await runtime.close();
  }
}

test('a read accepted by an older build takes effect once, on the next start', async () => {
  const directory = await before(async (f) => {
    f.upsert(own('reply', base + 1), 'append');
    await f.mark(true, 'fictional-old');
    f.upsert(own('later-reply', Math.floor(Date.now() / 1000) + 60), 'append');
    f.upsert(
      message('reaction', base + 40, {
        message: { reactionMessage: { text: '👍', key: { id: 'reply' } } },
      }),
    );
    assert.equal((await f.chat()).unread, null);
  });
  const response = stored(
    directory,
    (store) => store.request('fictional-old')!.appStateResponse!,
  );
  const basis = {
    source: 'server-accepted',
    key: 'fictional-old',
    serverVersion: response.serverVersion,
    at: response.receivedAt,
  };
  const first = await upgrade(directory);
  assert.equal(first.chat.unread, false);
  assert.deepEqual(first.chat.unreadBasis, basis);
  assert.deepEqual(first.chat.pending, {});
  assert.deepEqual(first.effective, [{ jid, ...basis }]);
  assert.deepEqual(first.repaired, [{ accepted: 1, skipped: {} }]);
  assert.deepEqual(await upgrade(directory), first);
  // From here on it is an ordinary accepted read.
  const f = connect(directory);
  try {
    f.upsert(message('late', base - 10), 'append');
    assert.notEqual((await f.chat()).unread, false);
  } finally {
    await f.close();
  }
});

test('the read repair leaves unmatched responses, unread intents and observed chats alone', async () => {
  for (const [value, reply, unread] of [
    [true, 'unmatched', null],
    [false, 'matched', null],
    [true, 'matched', true],
  ] as const) {
    const directory = await before(async (f) => {
      await f.mark(value, 'fictional-old', { reply });
      if (unread) f.ev.emit('chats.update', [{ id: jid, unreadCount: 2 }]);
    });
    const { chat, repaired } = await upgrade(directory);
    assert.equal(chat.unread, unread);
    assert.equal(chat.unreadBasis, undefined);
    assert.deepEqual(repaired, []);
  }
});

const now = () => Math.floor(Date.now() / 1000);
const mapped = (store: Store) =>
  store.observeMapping(jid, peerLid, 'lid-mapping.update');
/** Journals an event right after the read, as an older build that kept the intent. */
const journaled =
  (kind: string, value: unknown) =>
  (store: Store): void =>
    store.event(kind, value);
const linkedMessage = (timestamp: number): WAMessage => ({
  ...message('linked', timestamp),
  key: { remoteJid: peerLid, id: 'linked', fromMe: false },
});

const doubts: [
  string,
  string,
  {
    live?: (f: Live) => unknown;
    edit?: (store: Store) => void;
    /** The LID's own observation, which answers for the person. */
    unread?: boolean;
  },
][] = [
  [
    'a newer placeholder',
    'message-after',
    { live: (f) => f.upsert(placeholder('new', base + 10)) },
  ],
  [
    'a message with an older timestamp',
    'message-after',
    { live: (f) => f.upsert(message('late', base - 10), 'append') },
  ],
  [
    'late content for a covered placeholder',
    'message-after',
    {
      live: (f) =>
        f.ev.emit('messages.update', [
          {
            key: { remoteJid: jid, id: 'seen', fromMe: false },
            update: { message: { conversation: 'Fictional late content' } },
          },
        ]),
    },
  ],
  [
    'a journaled message that is not stored',
    'message-after',
    {
      edit: journaled('messages.upsert', {
        type: 'notify',
        keys: [{ remoteJid: jid, id: 'gone', fromMe: false }],
      }),
    },
  ],
  [
    'an older message only history sync stored',
    'history-after',
    { live: (f) => f.history([message('late', base - 10)]) },
  ],
  [
    'a newer message stored without a journal entry',
    'message-outside-range',
    { edit: (store) => store.observeMessage(message('new', base + 10)) },
  ],
  [
    'an equal-second message stored without a journal entry',
    'message-outside-range',
    { edit: (store) => store.observeMessage(message('same', base)) },
  ],
  [
    'an own reply its range left out',
    'own-message-outside-range',
    { edit: (store) => store.observeMessage(own('reply', base - 1)) },
  ],
  [
    'a stored message without a timestamp',
    'unknown-message',
    { edit: (store) => store.observeMessage(message('undated', 0)) },
  ],
  [
    'a counted message that was never stored',
    'unknown-message',
    {
      edit: (store) => {
        store.event('chats.update', [
          {
            id: jid,
            unreadCount: 1,
            messages: [{ message: message('lost', base - 10) }],
          },
        ]);
        // Before the read.
        store.db.exec(
          'UPDATE events SET sequence=-1 WHERE sequence=(SELECT MAX(sequence) FROM events)',
        );
      },
    },
  ],
  [
    'a counted message only the chat row names',
    'unknown-message',
    {
      edit: (store) =>
        store.observeChat({
          id: jid,
          messages: [{ message: message('lost', base - 10) }],
        }),
    },
  ],
  [
    'an unread count',
    'unread-count',
    { edit: journaled('chats.update', [{ id: jid, unreadCount: 2 }]) },
  ],
  [
    'a manual marker',
    'unread-count',
    { edit: journaled('chats.update', [{ id: jid, unreadCount: -1 }]) },
  ],
  [
    'a chat snapshot',
    'chat-snapshot',
    { live: (f) => f.ev.emit('chats.upsert', [{ id: jid, archived: false }]) },
  ],
  [
    'a deletion',
    'deletion',
    {
      live: (f) => {
        f.ev.emit('chats.delete', [jid]);
        f.ev.emit('chats.update', [{ id: jid, archived: false }]);
      },
    },
  ],
  [
    'a deletion that left no chat',
    'no-chat',
    { live: (f) => f.ev.emit('chats.delete', [jid]) },
  ],
  [
    'a synced unread',
    'unread-marker',
    {
      live: (f) => f.synced(false),
      edit: (store) => store.set('unread-marker', jid, null),
    },
  ],
  [
    'a receipt held back by a marker',
    'unread-marker',
    { edit: journaled('chat-read-insufficient', { jid }) },
  ],
  [
    'a stored marker',
    'unread-marker',
    {
      edit: (store) =>
        store.set('unread-marker', jid, { source: 'sdk-counter', at: 1 }),
    },
  ],
  [
    'a CLI unread on the linked LID',
    'unread-marker',
    {
      edit: (store) => {
        mapped(store);
        store.saveRequest({
          ...store.request('fictional-old')!,
          key: 'fictional-linked',
          operation: { kind: 'mark-read', jid: peerLid, value: false },
        });
        store.event('operation-attempt', {
          key: 'fictional-linked',
          kind: 'mark-read',
          jid: peerLid,
          messageId: null,
        });
      },
    },
  ],
  [
    'a message on the linked LID',
    'message-after',
    {
      live: (f) => f.upsert(linkedMessage(base)),
      edit: mapped,
    },
  ],
  [
    'a message on the linked LID without a journal entry',
    'message-after',
    {
      edit: (store) => {
        mapped(store);
        store.observeMessage(linkedMessage(now() + 5));
      },
    },
  ],
  [
    'an unread linked LID',
    'linked-chat-unread',
    {
      edit: (store) => {
        store.observeChat({ id: peerLid, unreadCount: 1 });
        mapped(store);
      },
      unread: true,
    },
  ],
  [
    'an observation on the linked LID',
    'linked-chat-observed',
    {
      edit: (store) => {
        mapped(store);
        store.observeChat({ id: peerLid, unreadCount: 0 });
      },
      unread: false,
    },
  ],
  [
    'a range that was never journaled',
    'no-journaled-range',
    {
      edit: (store) =>
        store.db.exec("DELETE FROM events WHERE kind='app-state.chat-action'"),
    },
  ],
  [
    'an attempt that was never journaled',
    'no-journaled-range',
    {
      edit: (store) =>
        store.db.exec("DELETE FROM events WHERE kind='operation-attempt'"),
    },
  ],
];
for (const [name, reason, { live, edit, unread = null }] of doubts)
  test(`a read accepted by an older build stays pending after ${name}`, async () => {
    const directory = await before(async (f) => {
      await f.mark(true, 'fictional-old');
      await live?.(f);
    }, edit);
    const { chat, effective, repaired, failed } = await upgrade(directory);
    assert.equal(chat.unread, unread);
    assert.equal(chat.unreadBasis, undefined);
    assert.deepEqual([effective, failed], [[], []]);
    assert.deepEqual(repaired, [{ accepted: 0, skipped: { [reason]: 1 } }]);
  });

test('a history sync after the read does not hide a message journaled before it', async () => {
  const directory = await before(async (f) => {
    f.upsert(message('seen', base));
    await f.mark(true, 'fictional-old');
    f.history([message('seen', base)]);
  });
  assert.equal((await upgrade(directory)).chat.unread, false);
});

test('a failed read repair applies nothing, does not block the start, and runs whole on the next one', async () => {
  const directory = await before(
    (f) => f.mark(true, 'fictional-old'),
    (store) =>
      store.db
        .exec(`CREATE TRIGGER fictional_failure BEFORE INSERT ON values_store
        WHEN NEW.id='accepted-reads' BEGIN SELECT RAISE(ABORT,'fictional'); END`),
  );
  const interrupted = await upgrade(directory);
  assert.equal(interrupted.chat.unread, null);
  assert.deepEqual(interrupted.failed, [{}]);
  assert.deepEqual(interrupted.effective, []);
  stored(directory, (store) => store.db.exec('DROP TRIGGER fictional_failure'));
  assert.equal((await upgrade(directory)).chat.unread, false);
});
