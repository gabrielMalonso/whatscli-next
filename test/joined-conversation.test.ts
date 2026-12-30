import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateWAMessage, makeEventBuffer, proto } from 'baileys';
import type { ChatUpdate, WAMessage, WASocket } from 'baileys';
import { pino } from 'pino';
import { CommandError } from '../src/errors.js';
import { perform } from '../src/operations.js';
import { object } from '../src/protocol.js';
import type { ChatFilters, Command } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import { appStateSeam, patchIntent, patchReply } from './fixtures/app-state.js';

// One proven person is one conversation (docs/decisions.md, identity).

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'joined-'));
const logger = pino({ level: 'silent' });

// Fictional identities only.
const pn = '12025550101@s.whatsapp.net';
const lid = '123450001@lid';
const otherPn = '12025550102@s.whatsapp.net';
const me = '12025550199@s.whatsapp.net';
const base = 1700000000;

const message = (
  jid: string,
  id: string,
  timestamp: number,
  extra: Partial<WAMessage> & { fromMe?: boolean } = {},
): WAMessage => {
  const { fromMe = false, ...rest } = extra;
  return {
    key: { remoteJid: jid, id, fromMe },
    messageTimestamp: timestamp,
    message: { conversation: `Fictional ${id}` },
    ...rest,
  };
};
const known = (store: Store) =>
  store.observeMapping(pn, lid, 'lid-mapping.update', 1);
const conflict = (store: Store) =>
  store.observeMapping(otherPn, lid, 'message-key', 2);
const ids = (messages: WAMessage[]) => messages.map(({ key }) => key.id);
const row = (jid: string, unreadCount: number, archived: boolean) =>
  ({ id: jid, unreadCount, archived }) satisfies ChatUpdate;

function withStore(use: (store: Store) => void): void {
  const store = new Store(temporary());
  try {
    use(store);
  } finally {
    store.close();
  }
}

/** One conversation WhatsApp moved: p1..p3 under the PN, then l1..l3 under the LID. */
function moved(store: Store, mapping: (store: Store) => void = known): void {
  store.observeChat(row(pn, 0, true));
  for (const n of [1, 2, 3])
    store.observeMessage(message(pn, `p${n}`, base + n, { fromMe: n === 2 }));
  store.observeChat(row(lid, 2, false));
  for (const n of [1, 2, 3])
    store.observeMessage(
      message(lid, `l${n}`, base + 100 + n, { fromMe: n === 2 }),
    );
  mapping(store);
}

/** A runtime over a seeded directory whose patches the server accepts. */
function live(
  seed: ((store: Store) => void) | null,
  { allowedJid, directory = temporary() }: Record<string, string> = {},
) {
  if (seed) {
    const store = new Store(directory!);
    seed(store);
    store.close();
  }
  const ev = makeEventBuffer(logger);
  const appState = appStateSeam();
  const patches: ReturnType<typeof patchIntent>[] = [];
  let replies = true;
  let answer: (() => void) | undefined;
  const runtime = createRuntime(
    {
      dataDir: directory!,
      connect: true,
      ...(allowedJid ? { allowedJid } : {}),
    },
    (config) => {
      appState.connect(config);
      return {
        ev,
        ws: { isClosed: true },
        executeUSyncQuery: async () => ({
          list: [{ id: pn, lid }],
          sideList: [],
        }),
        sendMessage: async (
          ...[destination, content, options]: Parameters<
            WASocket['sendMessage']
          >
        ) =>
          generateWAMessage(destination, content, {
            userJid: me,
            ...options,
            upload: async () => assert.fail('No real uploads'),
          }),
        ...appState.one,
        appPatch: async (...[patch]: Parameters<WASocket['appPatch']>) => {
          const version = patches.push(patchIntent(patch));
          answer = () => appState.reply(patch, version, patchReply(version));
          if (replies) answer();
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  const mark = async (
    command: 'archive' | 'mark-read',
    jid: string,
    key: string,
    value = true,
    ifLatestIncoming?: string | null,
  ) =>
    (await runtime.execute({
      command,
      jid,
      key,
      value,
      ...(ifLatestIncoming === undefined ? {} : { ifLatestIncoming }),
    })) as { request: RequestRecord; feedback: Record<string, unknown> };
  return {
    directory: directory!,
    runtime,
    ev,
    patches,
    mark,
    answer: () => answer!(),
    silent: () => {
      replies = false;
    },
    receive: (value: WAMessage) =>
      ev.emit('messages.upsert', { messages: [value], type: 'notify' }),
    chat: async (jid: string) =>
      object(await runtime.execute({ command: 'chat', jid })),
    list: async (command: Partial<Command> & { command: 'chats' }) =>
      (await runtime.execute({
        limit: 100,
        offset: 0,
        ...command,
      } as Command)) as { jid: string }[],
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof CommandError, String(error));
    return error;
  }
  return assert.fail('Expected a refusal');
}

test('decision: a proven person is one conversation with one history, under either JID', () =>
  withStore((store) => {
    moved(store);
    const all = ['l3', 'l2', 'l1', 'p3', 'p2', 'p1'];
    const joined = { jid: lid, jids: [lid, pn] };
    assert.deepEqual(
      store.chats().map((chat) => [chat.jid, chat.joined]),
      [[lid, joined]],
    );
    for (const jid of [pn, lid]) {
      assert.deepEqual(ids(store.messages(jid)), all);
      // Pages cross the point where the conversation moved, with no gap or repeat.
      assert.deepEqual(
        [0, 2, 4, 6].flatMap((offset) => ids(store.messages(jid, 2, offset))),
        all,
      );
      // Each message keeps the JID it is stored under.
      assert.deepEqual(
        store.messages(jid).map(({ key }) => key.remoteJid),
        [lid, lid, lid, pn, pn, pn],
      );
      const after = store.messagesAfter(jid, 'p2', 3);
      assert.deepEqual(ids(after.messages), ['p3', 'l1', 'l2']);
      assert.equal(after.truncated, true);
      assert.equal(after.afterStored, true);
      assert.deepEqual(ids(store.messagesAfter(jid, 'l2', 3).messages), ['l3']);
      assert.deepEqual(
        ids(store.messagesAfter(jid, null, 100).messages),
        [...all].reverse(),
      );
      assert.deepEqual(ids(store.search('fictional', 4, 1, jid)), [
        'l2',
        'l1',
        'p3',
        'p2',
      ]);
      const incoming = store.incomingView(jid, 'p1', 2);
      assert.deepEqual(
        [incoming.messages.map(({ id }) => id), incoming.truncated],
        [['p3', 'l1'], true],
      );
      assert.equal(store.latestIncoming(jid)?.id, 'l3');
      assert.deepEqual(store.joined(jid), joined);
      const view = store.chatView(jid)!;
      assert.equal(view.jid, jid);
      assert.deepEqual(
        [view.unread, view.unreadCount, view.archived],
        [true, null, false],
      );
    }
  }));

test('decision: only a known mapping joins; a later conflict separates the halves with nothing lost', () => {
  const separate = (store: Store) => {
    assert.deepEqual(
      store
        .chats()
        .map((chat) => chat.jid)
        .sort(),
      [pn, lid].sort(),
    );
    for (const [jid, own, unread, archived] of [
      [pn, ['p3', 'p2', 'p1'], false, true],
      [lid, ['l3', 'l2', 'l1'], true, false],
    ] as const) {
      assert.deepEqual(ids(store.messages(jid)), own);
      assert.equal(store.latestIncoming(jid)?.id, own[0]);
      assert.equal(store.joined(jid), undefined);
      const view = store.chatView(jid)!;
      assert.equal('joined' in view, false);
      assert.deepEqual([view.unread, view.archived], [unread, archived]);
    }
  };
  withStore((store) => {
    moved(store, () => {});
    separate(store);
    const rows = () =>
      store.db.prepare('SELECT * FROM messages ORDER BY rowid').all();
    const before = rows();
    known(store);
    assert.equal(store.chats().length, 1);
    assert.deepEqual(rows(), before);
    conflict(store);
    separate(store);
    assert.deepEqual(rows(), before);
  });
});

/** Deterministic pseudo-random numbers, so a failure names its seed. */
function random(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % limit;
  };
}

test('chats equals chatView for every person, filter and page, over random pairs', async () => {
  const reached = new Set<string>();
  for (let seed = 1; seed <= 6; seed++) {
    const next = random(seed);
    const store = new Store(temporary());
    // Many small writes, none of which has to survive a crash.
    store.db.exec('PRAGMA synchronous=OFF');
    try {
      const people = 40;
      const jids = Array.from({ length: people }, (_, i) => [
        `120255${10000 + i}@s.whatsapp.net`,
        `${700000 + i}@lid`,
      ]).flat();
      for (let step = 0; step < 1100; step++) {
        const i = next(people);
        const jid = jids[i * 2 + next(2)]!;
        const at = base + next(12);
        const action = next(100);
        if (action < 14)
          store.observeMapping(jids[i * 2]!, jids[i * 2 + 1]!, 'message-key');
        else if (action < 15)
          store.observeMapping(
            jids[i * 2]!,
            jids[next(people) * 2 + 1]!,
            'contacts.update',
          );
        else if (action < 45)
          store.observeMessage(
            message(jid, `m${step}`, at, {
              fromMe: next(3) === 0,
              // Nobody wrote to every fourth person: only system notices.
              ...(i % 4 ? {} : { message: null, messageStubType: 1 }),
            }),
          );
        else if (action < 75)
          store.observeChat({
            id: jid,
            ...(next(2) ? { unreadCount: next(4) - 1 } : {}),
            ...(next(2) ? { archived: next(2) === 0 } : {}),
            ...(next(3) ? {} : { conversationTimestamp: at }),
          });
        else if (action < 79) store.observeChatDeletion(jid);
        else if (store.chat(store.activeHalf(jid))) {
          const kind = next(2) ? 'archive' : 'mark-read';
          // Older builds patched the JID named.
          const half = next(4) ? store.activeHalf(jid) : jid;
          const key = `k${step}`;
          const value = next(2) === 0;
          await perform(
            store,
            key,
            { kind, jid, value },
            () => {},
            async () => {
              if (kind === 'mark-read' && value)
                store.cliReads.trackReadRange(key, half, {
                  lastMessageTimestamp: base + 20,
                  ids: [],
                });
            },
            {
              pending: new Map(),
              route: () => assert.fail('A mark has no route'),
              patchJid: () => half,
            },
          );
          if (next(2))
            store.recordAppStateResponse({
              requestId: key,
              collection: 'regular_low',
              status: 'version-matched',
              version: step + 1,
              serverVersion: step + 1,
            });
        }
      }
      // Half the runs read what an older build stored: no change order.
      if (seed % 2)
        store.db.exec(
          "DELETE FROM values_store WHERE category LIKE 'state-order%'",
        );
      const named = new Map<string, string>();
      for (const jid of jids) {
        const view = store.chatView(jid);
        if (view) named.set(store.joined(jid)?.jid ?? jid, jid);
        const peer = store.linkedPeer(jid);
        if (!view || peer?.mapping !== 'known') continue;
        // Either JID gives the same answers.
        const strip = ({
          jid: _jid,
          existence: _existence,
          ...rest
        }: object & {
          jid?: string;
          existence?: unknown;
        }) => rest;
        assert.deepEqual(
          strip(store.chatView(peer.jid)!),
          strip(view),
          `seed ${seed} ${jid}`,
        );
      }
      const all = store.chats(1000);
      assert.deepEqual(
        all.map((chat) => chat.jid).sort(),
        [...named.keys()].sort(),
        `seed ${seed}`,
      );
      assert.ok(all.length > people && all.length < people * 2);
      const talked = new Set(
        all.map((chat) => chat.jid).filter((jid) => store.lastMessage(jid)),
      );
      assert.ok(talked.size > 10 && talked.size < all.length - 10);
      const views = new Map(
        all.map((chat) => [chat.jid, store.chatView(chat.jid)!]),
      );
      for (const chat of all) {
        const { matchedBy: _matchedBy, ...plain } = chat;
        assert.deepEqual(plain, views.get(chat.jid), `seed ${seed}`);
      }
      for (const { unreadBasis, archivedBasis, pending, joined } of all) {
        if (unreadBasis) reached.add('unreadBasis');
        if (archivedBasis) reached.add('archivedBasis');
        if (pending.unread) reached.add('pending.unread');
        if (pending.archived) reached.add('pending.archived');
        if (joined) reached.add('joined');
      }
      const values = [undefined, true, false, 'unknown', 'not-true'] as const;
      for (const unread of values)
        for (const archived of values)
          for (const observedOnly of [false, true]) {
            const filters: ChatFilters = {
              ...(unread === undefined ? {} : { unread }),
              ...(archived === undefined ? {} : { archived }),
              ...(observedOnly ? { observedOnly } : {}),
            };
            const matches = (
              field: 'unread' | 'archived',
              filter: (typeof values)[number],
              view: NonNullable<ReturnType<Store['chatView']>>,
            ) => {
              if (filter === undefined) return true;
              const basis =
                field === 'unread' ? view.unreadBasis : view.archivedBasis;
              const intent = view.pending[field];
              const value = observedOnly
                ? basis
                  ? null
                  : view[field]
                : filter !== 'unknown' && intent && !intent.superseded
                  ? intent.value
                  : view[field];
              return filter === 'unknown'
                ? value === null
                : filter === 'not-true'
                  ? value !== true
                  : value === filter;
            };
            const expected = [...views.values()]
              .filter(
                (view) =>
                  matches('unread', unread, view) &&
                  matches('archived', archived, view),
              )
              .map((view) => view.jid);
            const label = JSON.stringify({ seed, ...filters });
            assert.deepEqual(
              store.chats(1000, 0, filters).map((chat) => chat.jid),
              expected,
              label,
            );
            assert.deepEqual(
              [0, 25, 50, 75].flatMap((offset) =>
                store.chats(25, offset, filters).map((chat) => chat.jid),
              ),
              expected,
              label,
            );
            const written = expected.filter((jid) => talked.has(jid));
            const whole = { ...filters, withMessages: true };
            assert.deepEqual(
              store.chats(1000, 0, whole).map((chat) => chat.jid),
              written,
              label,
            );
          }
      const written = [...talked];
      for (const size of [1, 7]) {
        const listed: string[] = [];
        // One page more than there is, which must be empty.
        for (let at = 0; at < written.length + size; at += size)
          listed.push(
            ...store
              .chats(size, at, { withMessages: true })
              .map((chat) => chat.jid),
          );
        assert.deepEqual(listed, written, `seed ${seed} by ${size}`);
      }
    } finally {
      store.close();
    }
  }
  // The random runs reached every kind of answer.
  assert.equal(reached.size, 5);
});

test('decision: a new message in either half refuses a guarded mark naming either JID', async () => {
  for (const half of [pn, lid])
    for (const named of [pn, lid])
      for (const command of ['archive', 'mark-read'] as const) {
        const f = live(moved);
        try {
          // Older by timestamp than what the caller read, as a late arrival is.
          f.receive(message(half, 'late', base + 50));
          const error = await refusal(
            f.mark(command, named, 'guarded', true, 'l3'),
          );
          const details = object(error.details);
          assert.equal(details.reason, 'newer-incoming');
          assert.deepEqual(details.newerIncoming, [
            {
              id: 'late',
              timestamp: base + 50,
              available: true,
            },
          ]);
          assert.equal(f.patches.length, 0);
          // The latest arrival is the guard, though not the newest by
          // timestamp: marking with it works on the first try.
          const chat = await f.chat(named);
          const latest = object(chat.latestIncoming);
          assert.equal(latest.id, 'late');
          const done = await f.mark(command, named, 'retry', true, 'late');
          assert.equal(done.feedback.stateObservation, 'accepted');
          assert.equal(done.feedback.latestIncomingChanged, false);
          // The patch still goes to the half in use, citing its own keys.
          assert.equal(f.patches[0]!.jid, lid);
        } finally {
          await f.close();
        }
      }
});

test('a guard from the joined conversation succeeds at once when its last arrival is an old PN message', async () => {
  for (const named of [pn, lid]) {
    // The PN half was stored last, although every message in it is older.
    const f = live((store) => {
      store.observeChat(row(lid, 1, false));
      store.observeMessage(message(lid, 'l1', base + 100));
      store.observeChat(row(pn, 0, false));
      store.observeMessage(message(pn, 'p1', base));
      known(store);
    });
    try {
      const chat = await f.chat(named);
      assert.deepEqual(chat.latestIncoming, {
        id: 'p1',
        timestamp: base,
        available: true,
        notNewestByTimestamp: true,
      });
      for (const command of ['mark-read', 'archive'] as const) {
        const result = await f.mark(command, named, command, true, 'p1');
        assert.equal(result.feedback.stateObservation, 'accepted');
      }
      assert.deepEqual(
        f.patches.map(({ jid }) => jid),
        [lid, lid],
      );
      const after = await f.chat(named);
      assert.deepEqual([after.unread, after.archived], [false, true]);
    } finally {
      await f.close();
    }
  }
});

test('an unreadable message in the PN half blocks a guarded mark on the conversation', async () => {
  const f = live((store) => {
    moved(store);
    store.observeMessage(
      message(pn, 'waiting', base + 4, {
        message: null,
        // CIPHERTEXT: "Waiting for this message".
        messageStubType: 2,
      }),
    );
  });
  try {
    for (const named of [pn, lid]) {
      const error = await refusal(
        f.mark('archive', named, `blocked-${named}`, true, 'waiting'),
      );
      const details = object(error.details);
      assert.equal(details.reason, 'unavailable-incoming');
      assert.deepEqual(
        (details.unavailableIncoming as { id: string }[]).map(({ id }) => id),
        ['waiting'],
      );
    }
    assert.equal(f.patches.length, 0);
  } finally {
    await f.close();
  }
});

test('a counted incoming message in either half ends an accepted read', async () => {
  for (const half of [pn, lid]) {
    const f = live(moved);
    try {
      await f.mark('mark-read', pn, 'read', true, 'l3');
      for (const jid of [pn, lid])
        assert.equal((await f.chat(jid)).unread, false);
      f.receive(message(half, 'new', base + 200));
      for (const jid of [pn, lid])
        assert.notEqual((await f.chat(jid)).unread, false, `${half} ${jid}`);
      assert.deepEqual(await f.list({ command: 'chats', unread: false }), []);
    } finally {
      await f.close();
    }
  }
});

test('a person with messages only under the PN takes read and archive changes the phone sends under the LID', async () => {
  const f = live((store) => {
    known(store);
    store.observeChat(row(pn, 1, false));
    store.observeMessage(message(pn, 'p1', base));
  });
  const state = async () => {
    const chats = await f.list({ command: 'chats' });
    assert.deepEqual(
      chats.map(({ jid }) => jid),
      [pn],
    );
    const views = [await f.chat(pn), await f.chat(lid)];
    assert.deepEqual(views[0]!.unread, views[1]!.unread);
    assert.deepEqual(views[0]!.archived, views[1]!.archived);
    return [views[0]!.unread, views[0]!.archived];
  };
  try {
    assert.deepEqual(await state(), [true, false]);
    f.ev.emit('chats.update', [{ id: lid, archived: true }]);
    assert.deepEqual(await state(), [true, true]);
    f.ev.emit('chats.update', [{ id: lid, unreadCount: 0 }]);
    assert.deepEqual(await state(), [false, true]);
    // The CLI's own later mark still goes to the PN, and is the newer answer.
    await f.mark('archive', lid, 'back', false, 'p1');
    assert.equal(f.patches[0]!.jid, pn);
    assert.deepEqual(await state(), [false, false]);
    f.ev.emit('chats.update', [{ id: lid, archived: true }]);
    assert.deepEqual(await state(), [false, true]);
    // A new message under the PN is unread again.
    f.receive(message(pn, 'p2', base + 1));
    f.ev.emit('chats.update', [
      {
        id: pn,
        unreadCount: 1,
        messages: [{ message: message(pn, 'p2', base + 1) }],
      },
    ]);
    assert.deepEqual(await state(), [true, true]);
  } finally {
    await f.close();
  }
});

test('an agent that still marks each half with its own key and guard gets the same state twice', async () => {
  const f = live(moved);
  try {
    const envelope: Record<string, unknown> = {};
    const chat = object(
      await f.runtime.execute({ command: 'chat', jid: pn }, {}, envelope),
    );
    const peer = object(envelope.linkedPeer);
    assert.equal(peer.jid, lid);
    for (const [jid, latest] of [
      [pn, chat.latestIncoming],
      [peer.jid as string, peer.latestIncoming],
    ] as const)
      for (const command of ['mark-read', 'archive'] as const) {
        const { feedback } = await f.mark(
          command,
          jid,
          `${command}-${jid}`,
          true,
          object(latest).id as string,
        );
        assert.equal(feedback.stateObservation, 'accepted');
      }
    assert.deepEqual(
      f.patches.map(({ command, jid, value }) => [command, jid, value]),
      [
        ['mark-read', lid, true],
        ['archive', lid, true],
        ['mark-read', lid, true],
        ['archive', lid, true],
      ],
    );
    for (const jid of [pn, lid]) {
      const { unread, archived, pending } = await f.chat(jid);
      assert.deepEqual([unread, archived, pending], [false, true, {}]);
    }
  } finally {
    await f.close();
  }
});

test('a mark naming the PN saves the half it patches, and its key replays across a restart and a late response', async () => {
  const f = live(moved);
  let request: RequestRecord;
  try {
    f.silent();
    ({ request } = await f.mark('archive', pn, 'once', true, 'l3'));
    assert.equal(request.operation.jid, pn);
    assert.equal(request.patchJid, lid);
    assert.equal((await f.chat(pn)).archived, null);
    // The other half becomes the active one before the server answers.
    f.receive(message(pn, 'p-new', base + 300));
    f.answer();
    for (const jid of [pn, lid]) {
      const chat = await f.chat(jid);
      assert.equal(chat.archived, true);
      assert.equal(object(chat.archivedBasis).key, 'once');
    }
  } finally {
    await f.close();
  }
  const again = live(null, { directory: f.directory });
  try {
    const replay = await again.mark('archive', pn, 'once', true, 'l3');
    assert.equal(replay.request.patchJid, lid);
    assert.equal(replay.request.messageId, request.messageId);
    assert.equal(again.patches.length, 0);
    // Same key for the other JID is another request, as before.
    assert.equal(
      (await refusal(again.mark('archive', lid, 'once', true, 'l3'))).code,
      'KEY_CONFLICT',
    );
    assert.equal((await again.chat(lid)).archived, true);
  } finally {
    await again.close();
  }
});

test('an old pending intent on the PN half yields to the LID’s newer state and returns in conflict', async () => {
  const store = new Store(temporary());
  try {
    store.observeChat(row(pn, 0, true));
    store.observeMessage(message(pn, 'p1', base));
    // As an older build left it: on the JID named, without a change order.
    await perform(
      store,
      'old',
      { kind: 'archive', jid: pn, value: false },
      () => {},
      async () => {},
    );
    store.db.exec(
      "DELETE FROM values_store WHERE category LIKE 'state-order%'",
    );
    known(store);
    assert.deepEqual(store.chatView(lid)?.pending.archived, {
      key: 'old',
      value: false,
    });
    store.observeChat(row(lid, 1, true));
    store.observeMessage(message(lid, 'l1', base + 100));
    for (const jid of [pn, lid]) {
      assert.equal(store.chatView(jid)?.archived, true);
      assert.deepEqual(store.chatView(jid)?.pending, {});
    }
    assert.deepEqual(store.chats(100, 0, { archived: false }), []);
    const { attempt, operation } = store.request('old')!;
    assert.deepEqual([attempt, operation.jid], ['sdk-returned', pn]);
    conflict(store);
    assert.equal(store.chatView(pn)?.pending.archived?.key, 'old');
    assert.equal(store.chatView(lid)?.archived, true);
  } finally {
    store.close();
  }
});

test('an upgraded database never hides a person the other half shows as unread or not archived', () => {
  for (const [state, shown] of [
    [row(pn, 1, false), [true, false]],
    [row(pn, 0, true), [null, null]],
  ] as const)
    withStore((store) => {
      store.observeChat(state);
      store.observeMessage(message(pn, 'p1', base));
      // The LID half has only our reply, and no observed state.
      store.observeChat({ id: lid });
      store.observeMessage(message(lid, 'l1', base + 1, { fromMe: true }));
      known(store);
      store.db.exec(
        "DELETE FROM values_store WHERE category LIKE 'state-order%'",
      );
      for (const jid of [pn, lid]) {
        const view = store.chatView(jid)!;
        assert.deepEqual([view.unread, view.archived], shown);
      }
      assert.equal(
        store.chats(100, 0, { unread: true }).length,
        shown[0] ? 1 : 0,
      );
      assert.equal(store.chats(100, 0, { archived: 'not-true' }).length, 1);
    });
});

test('an unreadable first message under the LID does not hide the unread PN half', () =>
  withStore((store) => {
    known(store);
    store.observeChat(row(pn, 1, false));
    store.observeMessage(message(pn, 'p1', base));
    store.observeMessage(
      message(lid, 'l1', base + 1, { message: null, messageStubType: 2 }),
    );
    assert.equal(store.chatView(lid)?.unread, true);
    assert.equal(store.chats(100, 0, { unread: true }).length, 1);
  }));

test('replayed state of the old PN chat changes nothing once the conversation moved', () =>
  withStore((store) => {
    moved(store);
    const before = store.chatView(lid);
    store.observeChat(row(pn, -1, true));
    store.observeChat({ id: pn, unreadCount: 0, archived: true });
    const { observedAt: _a, ...after } = store.chatView(lid)!;
    const { observedAt: _b, ...expected } = before!;
    assert.deepEqual(after, expected);
    // The PN keeps what it observed, for a pair that stops being proven.
    conflict(store);
    assert.equal(store.chatView(pn)?.archived, true);
  }));

test('deleting the LID chat hides the older PN half until a new message arrives there', () =>
  withStore((store) => {
    moved(store);
    store.observeChatDeletion(lid);
    assert.deepEqual(store.chats(), []);
    for (const jid of [pn, lid]) assert.equal(store.chatView(jid), null);
    // Local history is kept.
    assert.equal(store.messages(lid).length, 6);
    store.observeMessage(message(pn, 'back', base + 200));
    assert.deepEqual(
      store.chats().map((chat) => chat.jid),
      [pn],
    );
    assert.equal(store.chatView(lid)?.latestIncoming?.id, 'back');
  }));

test('decision: --allow-jid checks the JID named: an allowed PN marks its LID chat, naming the LID stays refused', async () => {
  const f = live(moved, { allowedJid: pn });
  try {
    const { request } = await f.mark('archive', pn, 'allowed', true, 'l3');
    assert.equal(request.patchJid, lid);
    assert.equal(f.patches[0]!.jid, lid);
    const error = await refusal(f.mark('archive', lid, 'refused', true, 'l3'));
    assert.equal(object(error.details).reason, 'recipient-not-allowed');
    assert.equal(f.patches.length, 1);
  } finally {
    await f.close();
  }
});

test('quote and react act on one stored message; the number also reaches one under the LID, never the reverse', async () => {
  const f = live((store) => {
    moved(store);
    store.set('auth', 'creds', { me: { id: me } });
  });
  try {
    const quote = (jid: string, id: string, key: string) =>
      f.runtime.execute({
        command: 'send',
        jid,
        key,
        text: 'Fictional answer',
        quote: { id, fromMe: false },
      } as Command) as Promise<RequestRecord>;
    const react = (jid: string, id: string, key: string) =>
      f.runtime.execute({
        command: 'react',
        jid,
        key,
        emoji: '👍',
        target: { id, fromMe: false },
      } as Command) as Promise<RequestRecord>;
    for (const act of [quote, react]) {
      const error = await refusal(act(lid, 'p1', `${act.name}-p1`));
      assert.deepEqual(object(error.details), { storedIn: pn }, act.name);
      assert.equal(
        await f.runtime.execute({
          command: 'request',
          key: `${act.name}-p1`,
        }),
        null,
      );
      const sent = await act(pn, 'l1', `${act.name}-l1`);
      assert.equal(sent.route?.jid, lid);
      assert.equal((sent.quote?.reference ?? sent.target)?.jid, lid);
    }
    // Not stored in either half: nothing to name.
    assert.equal(
      (await refusal(quote(lid, 'gone', 'gone'))).details,
      undefined,
    );
    const quoted = await quote(lid, 'l1', 'exact-quote');
    assert.equal(quoted.quote?.reference.id, 'l1');
    const reacted = await react(lid, 'l1', 'exact-react');
    assert.equal(reacted.target?.id, 'l1');
  } finally {
    await f.close();
  }
});

test('download finds the exact stored message under either JID', () =>
  withStore((store) => {
    moved(store);
    for (const jid of [pn, lid])
      for (const [id, stored] of [
        ['p1', pn],
        ['l1', lid],
      ] as const)
        assert.equal(
          store.mediaMessage({ jid, id, fromMe: false }).key.remoteJid,
          stored,
        );
    conflict(store);
    assert.throws(
      () => store.mediaMessage({ jid: lid, id: 'p1', fromMe: false }),
      /not stored/,
    );
  }));

test('a proven person is one contacts result', () =>
  withStore((store) => {
    moved(store, () => {});
    store.observeContact(
      { id: pn, name: 'Fictional Person' },
      'contacts.upsert',
    );
    store.observeContact(
      { id: lid, notify: 'Fictional Push' },
      'contacts.update',
    );
    const found = (query: string) =>
      store.contactSearch(query, 20).map((result) => result.jid);
    assert.deepEqual(found('fictional').sort(), [pn, lid].sort());
    known(store);
    for (const query of ['fictional', 'person', 'push', '2025550101'])
      assert.deepEqual(found(query), [lid], query);
    conflict(store);
    assert.deepEqual(found('fictional').sort(), [pn, lid].sort());
  }));

const changes = (store: Store) =>
  (store.events(0) as { kind: string; data: unknown }[])
    .filter(({ kind }) => kind === 'message-joined-change')
    .map(({ data }) => data);
const protocol = proto.Message.ProtocolMessage.Type;
/** The author's "delete for everyone", as it arrives in `jid`. */
const revoke = (jid: string, id: string, fromMe = false): WAMessage =>
  message(jid, `revoke-${id}`, base + 200, {
    fromMe,
    message: {
      protocolMessage: { type: protocol.REVOKE, key: { id, fromMe: true } },
    },
  });
const body = (store: Store, jid: string, id: string) =>
  store.messageView(store.messages(jid).find(({ key }) => key.id === id)!).text;

test('decision: a deletion that arrives under the LID deletes its message stored under the PN, and stays after a conflict', () => {
  for (const [id, fromMe] of [
    ['p1', false],
    ['p2', true],
  ] as const)
    withStore((store) => {
      moved(store);
      store.observeMessage(
        message(lid, 'quoting', base + 150, {
          message: {
            extendedTextMessage: {
              text: 'Fictional reply',
              contextInfo: {
                stanzaId: id,
                participant: lid,
                quotedMessage: { conversation: `Quoted ${id}` },
              },
            },
          },
        }),
      );
      const quoted = () =>
        JSON.stringify(
          store.messageView(
            store.messages(lid).find(({ key }) => key.id === 'quoting')!,
          ).quote,
        );
      assert.match(quoted(), /Quoted/);
      const latest = store.latestIncoming(lid);
      const notification = revoke(lid, id, fromMe);
      store.observeMessage(notification);
      // The SDK also derives an update that names the notification's chat.
      store.updateMessage({
        key: { remoteJid: lid, id, fromMe },
        update: {
          message: null,
          messageStubType: proto.WebMessageInfo.StubType.REVOKE,
          key: notification.key,
        },
      });
      const deleted = () => {
        assert.equal(body(store, pn, id), null);
        assert.equal(
          store.deletion({ remoteJid: pn, id, fromMe })?.source,
          'revoke',
        );
        assert.deepEqual(store.search(`fictional ${id}`, 10, 0), []);
      };
      const hidden = () => {
        deleted();
        assert.doesNotMatch(quoted(), /Quoted/);
      };
      hidden();
      assert.deepEqual(store.latestIncoming(lid), latest);
      // Traceable: where it arrived, and the private copy of what it cleared.
      assert.deepEqual(changes(store), [
        {
          change: 'deletion',
          jid: pn,
          id,
          arrivedJid: lid,
          envelopeId: notification.key.id,
        },
      ]);
      const audit = store.db
        .prepare(
          'SELECT jid,audit_json FROM message_deletions WHERE id=? AND audit_json IS NOT NULL',
        )
        .all(id);
      assert.equal(audit.length, 1);
      assert.equal(audit[0]!.jid, pn);
      assert.match(String(audit[0]!.audit_json), new RegExp(`Fictional ${id}`));
      conflict(store);
      hidden();
    });
});

test('an edit whose message was then deleted stays hidden when the message is stored later under the PN', () =>
  withStore((store) => {
    known(store);
    store.observeMessage(
      message(lid, 'edit-p1', base + 100, {
        // Decoded by the SDK, so its enums are stored by name.
        message: proto.Message.fromObject({
          protocolMessage: {
            type: protocol.MESSAGE_EDIT,
            key: { id: 'p1', fromMe: true },
            editedMessage: { conversation: 'Fictional withdrawn text' },
            timestampMs: (base + 100) * 1000,
          },
        }),
      }),
    );
    assert.equal(store.search('withdrawn', 10, 0).length, 1);
    store.observeMessage(revoke(lid, 'p1'));
    const hidden = () => {
      assert.deepEqual(store.search('withdrawn', 10, 0), []);
      for (const jid of [pn, lid])
        assert.doesNotMatch(
          JSON.stringify(store.messageViews(store.messages(jid))),
          /withdrawn/,
        );
    };
    hidden();
    store.observeMessage(message(pn, 'p1', base));
    hidden();
    conflict(store);
    hidden();
  }));

test('a "delete for me" under the LID deletes its message stored under the PN', () =>
  withStore((store) => {
    moved(store);
    store.deleteMessages({
      keys: [{ remoteJid: lid, id: 'p1', fromMe: false }],
    });
    assert.equal(body(store, lid, 'p1'), null);
    assert.equal(body(store, lid, 'p3'), 'Fictional p3');
    assert.equal(changes(store).length, 1);
  }));

test('a deletion under the LID changes nothing in the PN half without one exact message of a known pair', () => {
  const cases: [string, (store: Store) => void, WAMessage][] = [
    ['unknown', () => {}, revoke(lid, 'p1')],
    [
      'conflict',
      (store) => {
        known(store);
        conflict(store);
      },
      revoke(lid, 'p1'),
    ],
    ['direction', known, revoke(lid, 'p1', true)],
    [
      'both halves',
      (store) => {
        known(store);
        store.observeMessage(message(lid, 'p1', base + 90));
      },
      revoke(lid, 'p1'),
    ],
  ];
  for (const [name, prepare, change] of cases)
    withStore((store) => {
      store.observeMessage(message(pn, 'p1', base));
      prepare(store);
      store.observeMessage(change);
      assert.equal(
        store.deletion({ remoteJid: pn, id: 'p1', fromMe: false }),
        undefined,
        name,
      );
      assert.deepEqual(changes(store), [], name);
    });
});

test('a reaction under either JID shows on the message of the other half, and separates on a conflict', () => {
  const reaction = (jid: string, id: string, target: string, text: string) =>
    message(jid, id, base + 200, {
      message: {
        reactionMessage: {
          key: { remoteJid: jid, id: target, fromMe: true },
          text,
          senderTimestampMs: (base + 200) * 1000 + text.length,
        },
      },
    });
  withStore((store) => {
    moved(store);
    const shown = (id: string) => {
      const row = store.messages(pn).concat(store.messages(lid));
      return store
        .messageView(row.find(({ key }) => key.id === id)!)
        .reactions.map(({ emoji }) => emoji);
    };
    store.observeMessage(reaction(lid, 'r1', 'p2', '👍'));
    store.observeMessage(reaction(pn, 'r2', 'l2', '🎉'));
    assert.deepEqual([shown('p2'), shown('l2')], [['👍'], ['🎉']]);
    // The same person's later reaction replaces the one under the other JID.
    store.observeMessage(reaction(pn, 'r3', 'p2', '❤️‍🔥'));
    assert.deepEqual(shown('p2'), ['❤️‍🔥']);
    conflict(store);
    assert.deepEqual([shown('p2'), shown('l2')], [['❤️‍🔥'], []]);
  });
});

test('a read receipt under the LID reads the person by the message stored under the PN', () => {
  const receipt = (store: Store, id: string) =>
    store.observeOwnReadReceipt(
      { remoteJid: lid, id, fromMe: false },
      base + 500,
    );
  const unread = (store: Store, expected: boolean) => {
    for (const jid of [pn, lid])
      assert.equal(store.chatView(jid)?.unread, expected);
    assert.equal(
      store.chats(100, 0, { unread: true }).length,
      Number(expected),
    );
  };
  const arrive = (store: Store, jid: string, id: string, at: number) => {
    const incoming = message(jid, id, at);
    store.observeMessage(incoming, true, 'notify');
    store.observeChat({
      id: jid,
      unreadCount: 1,
      messages: [{ message: incoming }],
    });
  };
  // Messages only under the PN.
  withStore((store) => {
    known(store);
    arrive(store, pn, 'p1', base);
    arrive(store, pn, 'p2', base + 1);
    receipt(store, 'p1');
    unread(store, true);
    receipt(store, 'p2');
    unread(store, false);
  });
  // Moved: only the newest message of both halves reads the person.
  for (const [first, second] of [
    [pn, lid],
    [lid, pn],
  ] as const)
    withStore((store) => {
      known(store);
      arrive(store, first, 'older', base);
      arrive(store, second, 'newer', base + 10);
      receipt(store, 'older');
      unread(store, true);
      receipt(store, 'newer');
      unread(store, false);
      // An older message delivered late to the other half is unread until read.
      arrive(store, first, 'late', base + 5);
      unread(store, true);
      receipt(store, 'late');
      unread(store, false);
    });
  // A newer count on the other half, for messages that were never stored, stays.
  withStore((store) => {
    known(store);
    arrive(store, pn, 'p1', base);
    store.observeChat({
      id: lid,
      unreadCount: 2,
      conversationTimestamp: base + 10,
    });
    receipt(store, 'p1');
    unread(store, true);
  });
  // A manual unread mark on the half that answers stays.
  withStore((store) => {
    known(store);
    arrive(store, lid, 'l1', base);
    arrive(store, pn, 'p1', base + 10);
    store.set('unread-marker', lid, { source: 'sdk-counter', at: base + 20 });
    store.observeChat({ id: lid, unreadCount: -1 });
    receipt(store, 'p1');
    unread(store, true);
    assert.equal(
      store.chatView(pn)?.readReconciliation?.reason,
      'manual-unread-marker-unconfirmed',
    );
  });
});

test('a list of 6,000 chats stays fast with every mapping known', () =>
  withStore((store) => {
    store.transaction(() => {
      for (let i = 0; i < 6000; i++) {
        const number = `1202${1000000 + i}@s.whatsapp.net`;
        const alias = `${900000 + i}@lid`;
        store.observeChat(row(number, i % 3, i % 2 === 0));
        store.observeChat(row(alias, i % 2, i % 5 === 0));
        store.observeMapping(number, alias, 'lid-mapping.update');
        store.observeMessage(
          message(i % 4 ? alias : number, `m${i}`, base + i),
        );
      }
    });
    const start = performance.now();
    assert.equal(store.chats(100).length, 100);
    assert.equal(store.chats(100, 5900, { unread: 'not-true' }).length, 0);
    assert.equal(store.contactSearch('12021000001').length, 1);
    // A plan that rescans all rows for each row takes many seconds.
    assert.ok(performance.now() - start < 2000);
  }));

test('an accepted read of a joined person starts the unread number after both halves', async () => {
  const { runtime, ev, mark, close } = live((store) => {
    known(store);
    store.observeMessage(message(pn, 'p1', base));
    store.observeChat(row(pn, 0, false));
    store.observeChat(row(lid, 0, false));
    for (const n of [1, 2])
      store.observeMessage(message(lid, `l${n}`, base + n));
    store.observeChat(row(lid, 2, false));
    // The newest stored row, so the patch goes to the PN half.
    store.observeMessage(message(pn, 'own', base + 5, { fromMe: true }));
  });
  try {
    await mark('mark-read', lid, 'fictional-read');
    const chat = async () =>
      object(await runtime.execute({ command: 'chat', jid: lid }));
    assert.equal((await chat()).unread, false);
    const next = message(lid, 'l3', base + 10);
    ev.emit('messages.upsert', { messages: [next], type: 'notify' });
    ev.emit('chats.update', [
      { id: lid, unreadCount: 1, messages: [{ message: next }] },
    ]);
    // The start gave a lower bound, which this read did not go past.
    assert.deepEqual((await chat()).unreadMessages, {
      count: 1,
      atLeast: true,
    });
  } finally {
    await close();
  }
});
