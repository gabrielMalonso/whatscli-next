import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { WAMessage } from 'baileys';
import { latestReactions, messageOutput } from '../src/output.js';
import { object, parseCommand, wireCommand } from '../src/protocol.js';
import type { Command } from '../src/protocol.js';
import { prepareQuote } from '../src/quoted-text.js';
import { formatResponse } from '../src/response.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { REACTION_TARGET } from '../src/store-schema.js';

process.umask(0o077);
const runFile = promisify(execFile);
const temporary = (): string => mkdtempSync(join(tmpdir(), 'group-reading-'));
// Fictional identities only.
const group = '120363000000000077@g.us';
const pn = '12025550101@s.whatsapp.net';
const alice = '900000000000201@lid';
const bob = '900000000000202@lid';
const bobPn = '12025550102@s.whatsapp.net';
const self = '12025550199@s.whatsapp.net';
const base = 1700000000;

/** A group message as history sync stores it: the author only on the message. */
function historyMessage(
  id: string,
  text: string,
  participant: string,
  at = base,
): WAMessage {
  return {
    key: { remoteJid: group, id, fromMe: false },
    participant,
    messageTimestamp: at,
    message: { conversation: text },
  };
}

function ownMessage(id: string, text: string, at: number): WAMessage {
  return {
    key: { remoteJid: group, id, fromMe: true },
    messageTimestamp: at,
    message: { conversation: text },
  };
}

/** A live reaction envelope as the SDK upserts it, target key already normalized. */
function reaction(
  id: string,
  target: WAMessage,
  text: string,
  author: { fromMe: boolean; participant?: string },
  atMs: number,
): WAMessage {
  return {
    key: {
      remoteJid: group,
      id,
      fromMe: author.fromMe,
      ...(author.participant ? { participant: author.participant } : {}),
    },
    messageTimestamp: Math.floor(atMs / 1000),
    message: {
      reactionMessage: {
        key: {
          ...target.key,
          ...(target.participant ? { participant: target.participant } : {}),
        },
        text,
        senderTimestampMs: atMs,
      },
    },
  };
}

function rows(value: unknown): Record<string, unknown>[] {
  assert.ok(Array.isArray(value));
  return value.map(object);
}

test('group history authors come from the message when its key has none, never from alternate addressing', () => {
  const directory = temporary();
  const store = new Store(directory);
  try {
    const synced = historyMessage('history-1', 'Fictional history', alice);
    const live: WAMessage = {
      key: {
        remoteJid: group,
        id: 'live-1',
        fromMe: false,
        participant: bob,
        participantAlt: bobPn,
      },
      participant: alice,
      messageTimestamp: base + 1,
      message: { conversation: 'Fictional live' },
    };
    // Only the alternate addressing: not an author for this projection.
    const altOnly: WAMessage = {
      key: {
        remoteJid: group,
        id: 'alt-only',
        fromMe: false,
        participantAlt: bobPn,
      },
      messageTimestamp: base + 2,
      message: { conversation: 'Fictional alt' },
    };
    const direct: WAMessage = {
      key: { remoteJid: pn, id: 'direct-1', fromMe: false, participant: '' },
      messageTimestamp: base,
      message: { conversation: 'Fictional direct' },
    };
    for (const message of [synced, live, altOnly, direct])
      store.observeMessage(message);
    const view = (jid: string) =>
      Object.fromEntries(
        store
          .messages(jid, 10)
          .map((message) => store.messageView(message))
          .map((row) => [row.id, row.participant]),
      );
    assert.deepEqual(view(group), {
      'history-1': alice,
      'live-1': bob,
      'alt-only': null,
    });
    // An empty key participant stays exactly as stored.
    assert.deepEqual(view(pn), { 'direct-1': '' });
    const compact = rows(
      formatResponse(
        'messages',
        {
          ok: true,
          data: store
            .messages(group, 10)
            .map((message) => store.messageView(message)),
        },
        'compact',
      ).data,
    );
    assert.deepEqual(
      compact.map((row) => [row.id, row.participant]),
      [
        ['alt-only', undefined],
        ['live-1', bob],
        ['history-1', alice],
      ],
    );

    // The listed author also selects the message for an exact group quote.
    const located = store.locateMessage({
      jid: group,
      id: 'history-1',
      fromMe: false,
      participant: alice,
    });
    assert.equal(located.key.id, 'history-1');
    assert.throws(
      () =>
        store.locateMessage({
          jid: group,
          id: 'history-1',
          fromMe: false,
          participant: bob,
        }),
      /not stored/,
    );
    const quote = prepareQuote(
      store,
      group,
      { id: 'history-1', fromMe: false, participant: alice },
      self,
    );
    assert.equal(quote.author, alice);
    assert.equal(quote.reference.participant, alice);
  } finally {
    store.close();
  }
});

test('reactions merge embedded and live evidence, keep each sender latest and drop removals', () => {
  const directory = temporary();
  let store = new Store(directory);
  try {
    const target: WAMessage = {
      ...historyMessage('target-1', 'Fictional question', alice),
      reactions: [
        // History sync: Bob's older reaction, the account's own, and an
        // unattributed one that is never merged with another sender.
        {
          key: { remoteJid: group, id: 'r-hist-bob', participant: bob },
          text: '👍',
          senderTimestampMs: (base + 10) * 1000,
        },
        {
          key: { remoteJid: group, id: 'r-hist-self', fromMe: true },
          text: '🎉',
          // Stored protobuf JSON spells a Long as a decimal string.
          senderTimestampMs: String((base + 11) * 1000) as unknown as number,
        },
        {
          key: { remoteJid: group, id: 'r-hist-unknown' },
          text: '👀',
          senderTimestampMs: (base + 12) * 1000,
        },
      ],
    };
    const other = historyMessage('target-2', 'Fictional other', bob, base + 1);
    store.observeMessage(target);
    store.observeMessage(other);
    const envelopes = [
      // Bob changes his reaction live; his PN reaction stays a separate sender.
      reaction(
        'r-live-bob',
        target,
        '❤️',
        { fromMe: false, participant: bob },
        (base + 20) * 1000,
      ),
      reaction(
        'r-live-bob-pn',
        target,
        '😮',
        { fromMe: false, participant: bobPn },
        (base + 21) * 1000,
      ),
      // Alice reacts and then removes it.
      reaction(
        'r-live-alice',
        target,
        '😂',
        { fromMe: false, participant: alice },
        (base + 22) * 1000,
      ),
      reaction(
        'r-live-alice-off',
        target,
        '',
        { fromMe: false, participant: alice },
        (base + 23) * 1000,
      ),
      // An older live reaction never overrides a newer embedded one.
      reaction(
        'r-live-self-old',
        target,
        '😢',
        { fromMe: true },
        (base + 5) * 1000,
      ),
      reaction(
        'r-other',
        other,
        '🔥',
        { fromMe: false, participant: alice },
        (base + 30) * 1000,
      ),
    ];
    for (const envelope of envelopes) store.observeMessage(envelope);
    store.observeMessage({
      key: {
        remoteJid: group,
        id: 'r-enc',
        fromMe: false,
        participant: '900000000000203@lid',
      },
      messageTimestamp: base + 40,
      message: {
        encReactionMessage: {
          targetMessageKey: { remoteJid: group, id: 'target-1', fromMe: false },
          encPayload: Buffer.from('fictional-ciphertext'),
          encIv: Buffer.from('fictional-iv'),
        },
      },
    });
    const expected = [
      { emoji: '🎉', fromMe: true, sender: null, timestamp: base + 11 },
      { emoji: '👀', fromMe: null, sender: null, timestamp: base + 12 },
      { emoji: '❤️', fromMe: false, sender: bob, timestamp: base + 20 },
      { emoji: '😮', fromMe: false, sender: bobPn, timestamp: base + 21 },
      {
        emoji: null,
        fromMe: false,
        sender: '900000000000203@lid',
        timestamp: base + 40,
      },
    ];
    const reactionsOf = (id: string) =>
      store
        .messages(group, 50)
        .map((message) => store.messageView(message))
        .find((row) => row.id === id)?.reactions;
    assert.deepEqual(reactionsOf('target-1'), expected);
    assert.deepEqual(reactionsOf('target-2'), [
      { emoji: '🔥', fromMe: false, sender: alice, timestamp: base + 30 },
    ]);
    // Reaction rows keep their place in messages, as before, with no reactions of their own.
    assert.equal(
      store
        .messages(group, 50)
        .map((message) => store.messageView(message))
        .find((row) => row.id === 'r-live-bob')?.contentType,
      'reactionMessage',
    );
    assert.deepEqual(reactionsOf('r-live-bob'), []);
    // The same projection in search and incoming; reaction rows stay out of incoming.
    assert.deepEqual(
      store.messageView(store.search('question', 10, 0, group)[0]!).reactions,
      expected,
    );
    const incoming = store.incomingView(group, null, 50);
    assert.deepEqual(
      incoming.messages.map((row) => row.id),
      ['target-1', 'target-2'],
    );
    assert.deepEqual(incoming.messages[0]?.reactions, expected);

    // A deleted reaction envelope stops counting.
    store.deleteMessages({ keys: [envelopes[5]!.key] });
    assert.deepEqual(reactionsOf('target-2'), []);
    // A deleted target lists no reactions, like its other content.
    const live: WAMessage = {
      key: {
        remoteJid: group,
        id: 'target-3',
        fromMe: false,
        participant: bob,
      },
      messageTimestamp: base + 50,
      message: { conversation: 'Fictional live target' },
    };
    store.observeMessage(live);
    store.observeMessage(
      reaction(
        'r-live-target',
        live,
        '👍',
        { fromMe: false, participant: alice },
        (base + 51) * 1000,
      ),
    );
    assert.equal(reactionsOf('target-3')?.length, 1);
    store.deleteMessages({ keys: [live.key] });
    assert.deepEqual(reactionsOf('target-3'), []);

    // Indexed lookup, and the same result after a restart.
    const plan = store.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT json FROM messages WHERE jid=? AND ${REACTION_TARGET}=? AND ${REACTION_TARGET} IS NOT NULL ORDER BY rowid`,
      )
      .all(group, 'target-1')
      .map((row) => String(row.detail))
      .join('\n');
    assert.match(plan, /message_reaction_target/);
    store.close();
    store = new Store(directory);
    assert.deepEqual(reactionsOf('target-1'), expected);
  } finally {
    store.close();
  }
});

test('a colliding target ID attaches reactions only to the matching direction and author', () => {
  const store = new Store(temporary());
  try {
    const theirs = historyMessage('same-id', 'Fictional theirs', alice);
    const mine = ownMessage('same-id', 'Fictional mine', base);
    store.observeMessage(theirs);
    store.observeMessage(mine);
    store.observeMessage(
      reaction(
        'r-to-theirs',
        theirs,
        '👍',
        { fromMe: false, participant: bob },
        (base + 1) * 1000,
      ),
    );
    store.observeMessage(
      reaction(
        'r-to-mine',
        mine,
        '❤️',
        { fromMe: false, participant: bob },
        (base + 2) * 1000,
      ),
    );
    const byDirection = Object.fromEntries(
      store
        .messages(group, 10)
        .map((message) => store.messageView(message))
        .filter((row) => row.id === 'same-id')
        .map((row) => [String(row.fromMe), row.reactions.map((r) => r.emoji)]),
    );
    assert.deepEqual(byDirection, { false: ['👍'], true: ['❤️'] });
  } finally {
    store.close();
  }
});

test('latestReactions is pure: unknown times fall back to storage order, direct peers merge', () => {
  const target: WAMessage = {
    key: { remoteJid: pn, id: 'direct-target', fromMe: true },
    reactions: [
      { key: { remoteJid: pn, id: 'a', fromMe: false }, text: '👍' },
      {
        key: { remoteJid: pn, id: 'b', fromMe: false },
        text: '❤️',
        senderTimestampMs: 5000,
      },
    ],
  };
  // In a direct chat an unattributed incoming reaction is the peer's.
  assert.deepEqual(latestReactions(target), [
    { emoji: '❤️', fromMe: false, sender: null, timestamp: 5 },
  ]);
  assert.deepEqual(messageOutput({ key: target.key }).reactions, []);
});

test('messages --after lists later messages oldest first, own included, and pages with truncated', async () => {
  const directory = temporary();
  const seed = new Store(directory);
  const ids: string[] = [];
  try {
    for (let i = 0; i < 5; i++) {
      const id = `m-${i}`;
      ids.push(id);
      seed.observeMessage(
        i % 2
          ? ownMessage(id, `Fictional own ${i}`, base + i)
          : historyMessage(id, `Fictional ${i}`, alice, base + i),
      );
    }
    // A same-second pair: a stable order across rewrites.
    seed.observeMessage(
      historyMessage('tie-b', 'Fictional tie', bob, base + 5),
    );
    seed.observeMessage(
      historyMessage('tie-a', 'Fictional tie', alice, base + 5),
    );
    seed.observeMessage(
      reaction(
        'r-1',
        historyMessage('m-0', '', alice, base),
        '👍',
        { fromMe: false, participant: bob },
        (base + 6) * 1000,
      ),
    );
    // A receipt rewrite of an earlier row must not move it after the anchor.
    seed.updateMessage({
      key: { remoteJid: group, id: 'm-1', fromMe: true },
      update: { status: 3 },
    });
  } finally {
    seed.close();
  }
  const runtime = createRuntime({ dataDir: directory, connect: false });
  try {
    const page = async (after: string | null, limit: number) =>
      object(
        await runtime.execute(
          parseCommand({
            command: 'messages-after',
            jid: group,
            afterId: after,
            limit,
          }),
        ),
      );
    const first = await page('m-1', 3);
    assert.equal(first.jid, group);
    assert.equal(first.after, 'm-1');
    assert.equal(first.afterStored, true);
    assert.equal(first.coverage, 'local');
    assert.equal(first.truncated, true);
    const listed = rows(first.messages);
    assert.deepEqual(
      listed.map((row) => [row.id, row.fromMe, row.participant]),
      [
        ['m-2', false, alice],
        ['m-3', true, null],
        ['m-4', false, alice],
      ],
    );
    const second = await page('m-4', 3);
    assert.equal(second.truncated, false);
    assert.deepEqual(
      rows(second.messages).map((row) => row.id),
      ['tie-a', 'tie-b', 'r-1'],
    );
    assert.deepEqual(rows(second.messages)[2]?.contentType, 'reactionMessage');
    const all = await page(null, 100);
    assert.equal(all.afterStored, false);
    assert.deepEqual(
      rows(all.messages).map((row) => row.id),
      [...ids, 'tie-a', 'tie-b', 'r-1'],
    );
    assert.deepEqual(rows(all.messages)[0]?.reactions, [
      { emoji: '👍', fromMe: false, sender: bob, timestamp: base + 6 },
    ]);
    const unknown = await page('not-stored', 2);
    assert.equal(unknown.afterStored, false);
    assert.deepEqual(
      rows(unknown.messages).map((row) => row.id),
      ['m-0', 'm-1'],
    );
    assert.equal((await page('r-1', 5)).truncated, false);
    assert.deepEqual(rows((await page('r-1', 5)).messages), []);

    // The plain listing keeps its array, newest first.
    const plain = await runtime.execute(
      parseCommand({ command: 'messages', jid: group, limit: 2, offset: 0 }),
    );
    assert.ok(Array.isArray(plain));

    // Compact keeps the listing envelope and omits only empty reactions.
    const compact = object(
      formatResponse('messages', { ok: true, data: all }, 'compact').data,
    );
    assert.equal(compact.truncated, false);
    const compactRows = rows(compact.messages);
    assert.equal('reactions' in compactRows[1]!, false);
    assert.deepEqual(compactRows[0]?.reactions, [
      { emoji: '👍', fromMe: false, sender: bob, timestamp: base + 6 },
    ]);
  } finally {
    await runtime.close();
  }
});

test('messages --after needs its own socket name, rejects offset and never mixes with a plain listing', () => {
  const after: Command = {
    command: 'messages',
    jid: group,
    limit: 5,
    offset: 0,
    afterId: 'm-1',
  };
  assert.equal(wireCommand(after).command, 'messages-after');
  assert.deepEqual(parseCommand(wireCommand(after)), after);
  assert.equal(
    wireCommand({ command: 'messages', jid: group, limit: 5, offset: 0 })
      .command,
    'messages',
  );
  assert.deepEqual(
    parseCommand({ command: 'messages-after', jid: group, afterId: null }),
    { command: 'messages', jid: group, limit: 20, offset: 0, afterId: null },
  );
  for (const value of [
    { command: 'messages', jid: group, afterId: 'm-1' },
    { command: 'messages-after', jid: group },
    { command: 'messages-after', jid: group, afterId: 'm-1', offset: 3 },
    { command: 'messages-after', jid: group, afterId: '' },
  ])
    assert.throws(
      () => parseCommand(value),
      (error: Error & { code?: string }) => error.code === 'INVALID_ARGUMENT',
    );
});

async function cli(
  directory: string,
  ...args: string[]
): Promise<{ result: Record<string, unknown>; exit: number }> {
  try {
    const { stdout } = await runFile(
      process.execPath,
      ['dist/src/cli.js', '--data-dir', directory, ...args],
      { timeout: 15000 },
    );
    return { result: object(JSON.parse(stdout)), exit: 0 };
  } catch (error) {
    const stdout = (error as { stdout?: unknown }).stdout;
    if (typeof stdout === 'string' && stdout.trim())
      return {
        result: object(JSON.parse(stdout)),
        exit: (error as { code?: number }).code ?? 1,
      };
    throw error;
  }
}

test('CLI messages --after sends messages-after and refuses an older daemon as PROTOCOL', async (t) => {
  const directory = temporary();
  const requests: Record<string, unknown>[] = [];
  let legacy = false;
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      const request = object(JSON.parse(buffer.trim()));
      requests.push(request);
      const response =
        legacy && request.command === 'messages-after'
          ? { ok: false, error: 'Unknown command', code: 'INVALID_ARGUMENT' }
          : legacy
            ? { ok: true, data: [] }
            : {
                ok: true,
                data: {
                  jid: group,
                  after: request.afterId,
                  afterStored: false,
                  messages: [],
                  truncated: false,
                  coverage: 'local',
                },
              };
      socket.end(JSON.stringify({ ...response, id: request.id }) + '\n');
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(join(directory, 'control.sock'), resolve),
  );
  t.after(() => server.close());

  const listed = await cli(
    directory,
    'messages',
    '--jid',
    group,
    '--after',
    'none',
    '--limit',
    '7',
    '--output',
    'compact',
  );
  assert.equal(listed.exit, 0);
  assert.equal(object(listed.result.data).truncated, false);
  const { id: _id, ...sent } = requests[0]!;
  assert.deepEqual(sent, {
    command: 'messages-after',
    jid: group,
    limit: 7,
    offset: 0,
    afterId: null,
  });

  const mixed = await cli(
    directory,
    'messages',
    '--jid',
    group,
    '--after',
    'm-1',
    '--offset',
    '2',
  );
  assert.equal(mixed.result.code, 'INVALID_ARGUMENT');
  assert.equal(requests.length, 1, 'refused before I/O');

  legacy = true;
  const refused = await cli(
    directory,
    'messages',
    '--jid',
    group,
    '--after',
    'm-1',
  );
  assert.equal(refused.exit, 1);
  assert.equal(refused.result.code, 'PROTOCOL');
  assert.match(String(refused.result.error), /messages --after/);
});
