import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import {
  generateWAMessage,
  initAuthCreds,
  makeEventBuffer,
  proto,
} from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import { pino } from 'pino';
import { CommandError } from '../src/errors.js';
import { parseCommand } from '../src/protocol.js';
import type { Command } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import { fakeDaemon, runCli, tempDir } from './helpers.js';

process.umask(0o077);
// Fictional identities only.
const me = '12025550199:7@s.whatsapp.net';
const pn = '12025550101@s.whatsapp.net';
const lid = '900000000000201@lid';
const group = '120363000000000077@g.us';
const bob = '900000000000202@lid';
const base = 1700000000;
const { ERROR, SERVER_ACK, DELIVERY_ACK, READ } = proto.WebMessageInfo.Status;

const text = (
  jid: string,
  id: string,
  key: Partial<WAMessage['key']> = {},
  extra: Partial<WAMessage> = {},
): WAMessage => ({
  key: { remoteJid: jid, id, fromMe: false, ...key },
  messageTimestamp: base,
  message: { conversation: `Fictional ${id}` },
  ...extra,
});
const react = (
  overrides: Partial<Extract<Command, { command: 'react' }>> = {},
): Command =>
  ({
    command: 'react',
    key: 'react-1',
    jid: lid,
    target: { id: 'theirs', fromMe: false },
    emoji: '👍',
    ...overrides,
  }) as Command;
const refusal = (reason?: string) => (error: unknown) => {
  assert.ok(error instanceof CommandError);
  assert.equal(error.code, 'PRECONDITION_FAILED');
  if (reason)
    assert.equal((error.details as { reason?: string }).reason, reason);
  return true;
};

function fixture(
  options: {
    directory?: string;
    seed?: (store: Store) => void;
    /** The LID the server answers for the PN. */
    route?: string;
    allowedJid?: string;
    connect?: boolean;
    group?: { isCommunityAnnounce?: boolean } | null;
    send?: (messageId: string) => Promise<void> | void;
    onRoute?: () => void;
  } = {},
) {
  const directory =
    options.directory ?? mkdtempSync(join(tmpdir(), 'whatscli-react-'));
  if (!options.directory) {
    const seed = new Store(directory);
    const creds = initAuthCreds();
    creds.me = { id: me, lid: '900000000000299:7@lid' };
    creds.accountSettings.unarchiveChats = true;
    seed.set('auth', 'creds', creds);
    for (const id of [pn, lid, group])
      seed.observeChat({
        id,
        unreadCount: 0,
        archived: true,
        conversationTimestamp: base,
      });
    for (const message of [
      text(pn, 'theirs'),
      text(lid, 'theirs'),
      text(lid, 'mine', { fromMe: true }),
      text(group, 'theirs', { participant: bob }),
      text(group, 'mine', { fromMe: true }),
    ])
      seed.observeMessage(message, false);
    options.seed?.(seed);
    seed.close();
  }
  const ev = makeEventBuffer(pino({ level: 'silent' }));
  const ws = Object.assign(new EventEmitter(), { isClosed: true });
  const sends: Parameters<WASocket['sendMessage']>[] = [];
  let groupQueries = 0;
  const runtime = createRuntime(
    {
      dataDir: directory,
      connect: options.connect ?? true,
      ...(options.allowedJid ? { allowedJid: options.allowedJid } : {}),
    },
    () =>
      ({
        ev,
        ws,
        executeUSyncQuery: async () => {
          options.onRoute?.();
          return {
            list: options.route ? [{ id: pn, lid: options.route }] : [],
            sideList: [],
          };
        },
        groupMetadata: async (id: string) => {
          groupQueries++;
          if (options.group === null) throw new Error('PRIVATE_SDK_ERROR');
          return { id, participants: [], ...options.group };
        },
        sendMessage: async (...args: Parameters<WASocket['sendMessage']>) => {
          sends.push(args);
          await options.send?.(args[2]!.messageId!);
          return generateWAMessage(args[0], args[1], {
            userJid: me,
            ...args[2],
            upload: async () => assert.fail('No uploads'),
          });
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      }) as unknown as WASocket,
  );
  runtime.start();
  if (options.connect !== false)
    ev.emit('connection.update', { connection: 'open' });
  const request = async (key = 'react-1') =>
    (await runtime.execute({
      command: 'request',
      key,
    })) as RequestRecord | null;
  const rows = async (jid: string) =>
    (await runtime.execute({
      command: 'messages',
      jid,
      limit: 100,
      offset: 0,
    })) as {
      id: string;
      status: number | null;
      receipts?: { delivered: number; read: number };
      reactions: { emoji: string | null; fromMe: boolean | null }[];
    }[];
  return {
    directory,
    runtime,
    ev,
    sends,
    request,
    rows,
    groupQueries: () => groupQueries,
    send: async (command: Command) =>
      (await runtime.execute(command)) as RequestRecord,
    emoji: async (jid = lid, id = 'theirs') =>
      (await rows(jid))
        .find((row) => row.id === id)
        ?.reactions.map(({ emoji }) => emoji),
    status(jid: string, id: string, status: number) {
      ev.emit('messages.update', [
        { key: { remoteJid: jid, id, fromMe: true }, update: { status } },
      ]);
    },
    /** The server's own answer to a message, as the SDK's socket announces it. */
    ack(from: string, id: string, extra: object = {}, content?: object[]) {
      const attrs = { class: 'message', from, id, ...extra };
      ws.emit('CB:ack,class:message', { tag: 'ack', attrs, content });
    },
    async close() {
      await runtime.close();
      ev.destroy();
    },
  };
}

test('exactly one emoji is accepted; text, several emoji and implicit removal are refused', () => {
  const emoji = (value: unknown) =>
    (
      parseCommand({ ...react(), emoji: value } as Record<string, unknown>) as {
        emoji: string;
      }
    ).emoji;
  for (const value of ['👍', '👍🏽', '❤️', '👩‍👩‍👧‍👦', '🏳️‍🌈', '🇧🇷', '🏴󠁧󠁢󠁥󠁮󠁧󠁿', '1️⃣', '❤️‍🔥'])
    assert.equal(emoji(value), value);
  // The same emoji without its presentation selector.
  assert.equal(emoji('\u2764'), '\u2764\uFE0F');
  for (const value of [
    '',
    ' ',
    'ok',
    '1',
    '👍👍',
    '👍 ',
    '👍a',
    '🇧🇷🇧🇷',
    '🇧',
    null,
    1,
    ['👍'],
  ])
    assert.throws(() => emoji(value), /exactly one emoji/, String(value));
  const bare = { ...react() } as Record<string, unknown>;
  delete bare.emoji;
  assert.throws(() => parseCommand(bare), /exactly one of emoji or remove/);
  assert.throws(
    () => parseCommand({ ...react(), remove: true }),
    /exactly one of emoji or remove/,
  );
  assert.throws(() => parseCommand({ ...bare, remove: false }), /must be true/);
  assert.deepEqual(parseCommand({ ...bare, remove: true }), {
    ...bare,
    remove: true,
  });
  for (const target of [undefined, {}, { id: 'x' }, { id: '', fromMe: true }])
    assert.throws(
      () => parseCommand({ ...react(), target } as Record<string, unknown>),
      /target/,
    );
});

test('the CLI sends the documented socket command and requires one explicit choice', async (t: TestContext) => {
  const directory = tempDir(t);
  const { requests } = await fakeDaemon(t, directory, () => ({
    ok: true,
    data: {},
  }));
  const args = ['react', '--jid', group, '--key', 'k', '--id', 'ID'];
  const run = (...rest: string[]) => runCli(directory, [...args, ...rest]);
  await run(
    ...['--from-me', 'false', '--participant', bob],
    ...['--emoji', '👍', '--wait-ack-ms', '5000'],
  );
  await run('--from-me', 'true', '--remove');
  assert.deepEqual(
    requests.map(({ id: _, ...request }) => request),
    [
      {
        command: 'react',
        jid: group,
        key: 'k',
        target: { id: 'ID', fromMe: false, participant: bob },
        emoji: '👍',
        waitAckMs: 5000,
      },
      {
        command: 'react',
        jid: group,
        key: 'k',
        target: { id: 'ID', fromMe: true },
        remove: true,
      },
    ],
  );
  for (const rest of [
    ['--from-me', 'true'],
    ['--from-me', 'true', '--emoji', ''],
    ['--from-me', 'true', '--emoji', '👍', '--remove'],
    ['--emoji', '👍'],
    ['--from-me', 'yes', '--emoji', '👍'],
  ])
    assert.equal((await run(...rest)).result.code, 'INVALID_ARGUMENT');
  assert.equal(requests.length, 2);
});

test('a reaction commits its intent first, shows only once accepted, and is removed explicitly', async () => {
  const f = fixture({
    send: async (messageId) => {
      const intent = await f.request(`react-${f.sends.length}`);
      assert.equal(intent?.messageId, messageId);
      assert.equal(intent?.attempt, 'uncertain');
    },
  });
  try {
    const first = await f.send(react());
    assert.deepEqual(first.operation, {
      kind: 'react',
      jid: lid,
      target: { id: 'theirs', fromMe: false },
      emoji: '👍',
    });
    assert.deepEqual(first.target, {
      jid: lid,
      id: 'theirs',
      fromMe: false,
      participant: null,
    });
    const [destination, content, sendOptions] = f.sends[0]!;
    assert.equal(destination, lid);
    assert.deepEqual((content as { react: { key: unknown } }).react.key, {
      remoteJid: lid,
      id: 'theirs',
      fromMe: false,
    });
    assert.deepEqual(sendOptions, { messageId: first.messageId });
    assert.equal(first.attempt, 'sdk-returned');
    assert.equal(first.acceptance, 'unknown');
    assert.deepEqual(await f.emoji(), []);
    f.status(lid, first.messageId!, DELIVERY_ACK);
    assert.deepEqual(await f.emoji(), ['👍']);
    const accepted = await f.request();
    assert.equal(accepted?.acceptance, 'server-ack');
    assert.equal(accepted?.delivery, 'delivered');
    assert.equal(accepted?.read, 'unknown');

    // A refused change leaves the accepted reaction in place.
    const second = await f.send(react({ key: 'react-2', emoji: '😂' }));
    f.status(lid, second.messageId!, ERROR);
    assert.deepEqual(await f.emoji(), ['👍']);
    assert.equal((await f.request('react-2'))?.errorObserved, true);

    const removal = parseCommand({
      command: 'react',
      key: 'react-3',
      jid: lid,
      target: { id: 'theirs', fromMe: false },
      remove: true,
    });
    const third = await f.send(removal);
    assert.equal(
      (f.sends[2]![1] as { react: { text: string } }).react.text,
      '',
    );
    assert.deepEqual(await f.emoji(), ['👍'], 'a removal waits too');
    f.status(lid, third.messageId!, SERVER_ACK);
    assert.deepEqual(await f.emoji(), []);

    // Replays never send; any changed argument conflicts.
    assert.equal((await f.send(react())).messageId, first.messageId);
    assert.equal((await f.send(removal)).messageId, third.messageId);
    for (const changed of [
      react({ emoji: '😂' }),
      react({ target: { id: 'mine', fromMe: true } }),
      react({ key: 'react-3' }),
    ])
      await assert.rejects(
        f.send(changed),
        (error: CommandError) => error.code === 'KEY_CONFLICT',
      );
    assert.equal(f.sends.length, 3);
  } finally {
    await f.close();
  }
});

test('an uncertain reaction is never resent: concurrency, error, crash and restart', async () => {
  const f = fixture({
    send: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      throw new Error('PRIVATE_SDK_ERROR');
    },
  });
  const [first, second] = await Promise.all([f.send(react()), f.send(react())]);
  assert.equal(first.messageId, second.messageId);
  assert.equal(f.sends.length, 1);
  assert.equal((await f.request())?.attempt, 'uncertain');
  assert.equal((await f.request())?.errorObserved, true);
  assert.deepEqual(await f.emoji(), []);
  await f.close();
  const again = fixture({ directory: f.directory });
  try {
    assert.equal((await again.send(react())).messageId, first.messageId);
    assert.equal(again.sends.length, 0);
  } finally {
    await again.close();
  }
});

test('targets a person cannot react to are refused before anything is persisted', async () => {
  const key = (id: string, fromMe = false) => ({ remoteJid: lid, id, fromMe });
  const at = { messageTimestamp: base };
  const f = fixture({
    seed: (store) => {
      for (const message of [
        {
          key: key('reaction'),
          message: { reactionMessage: { key: key('theirs'), text: '👍' } },
        },
        { key: key('stub'), messageStubType: 68 },
        {
          key: key('waiting'),
          messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
        },
        {
          key: key('protocol'),
          message: { protocolMessage: { type: 3, ephemeralExpiration: 86400 } },
        },
        {
          key: key('vote'),
          message: { pollUpdateMessage: { pollCreationMessageKey: key('p') } },
        },
        { ...text(lid, 'refused', { fromMe: true }), status: ERROR },
        text(lid, 'deleted'),
        text(group, 'anonymous'),
        text(group, 'twice', { participant: bob }),
        text(group, 'twice', { participant: lid }),
      ] as WAMessage[])
        store.observeMessage({ ...at, ...message }, false);
      store.deleteMessages({ keys: [key('deleted')] });
    },
  });
  try {
    for (const [jid, id, fromMe, reason] of [
      [lid, 'missing', false],
      [lid, 'theirs', true],
      [lid, 'deleted', false],
      [group, 'twice', false],
      [lid, 'reaction', false, 'target-not-reactable'],
      [lid, 'stub', false, 'target-not-reactable'],
      [lid, 'waiting', false, 'target-not-reactable'],
      [lid, 'protocol', false, 'target-not-reactable'],
      [lid, 'vote', false, 'target-not-reactable'],
      [lid, 'refused', true, 'target-not-reactable'],
      [group, 'anonymous', false, 'incomplete-message-key'],
    ] as const)
      await assert.rejects(
        f.send(react({ jid, target: { id, fromMe } })),
        refusal(reason),
        id,
      );
    assert.equal(f.sends.length, 0);
    assert.equal(f.groupQueries(), 0);
    assert.equal(await f.request(), null);
    // The author settles an ambiguous ID and goes into the key.
    const { target } = await f.send(
      react({
        jid: group,
        target: { id: 'twice', fromMe: false, participant: bob },
      }),
    );
    assert.equal(target?.participant, bob);
  } finally {
    await f.close();
  }
});

test('a phone-number chat reacts only while the send stays on that number', async () => {
  const proven = fixture({ route: lid });
  try {
    await assert.rejects(
      proven.send(react({ jid: pn })),
      refusal('cross-domain-route'),
    );
    assert.equal(proven.sends.length, 0);
    assert.equal(await proven.request(), null);
  } finally {
    await proven.close();
  }
  const unproven = fixture();
  try {
    const record = await unproven.send(react({ jid: pn }));
    assert.equal(record.route?.status, 'unproven');
    assert.equal(unproven.sends[0]![0], pn);
  } finally {
    await unproven.close();
  }
  // Deleted while the route was looked up.
  const deleted = fixture({
    onRoute: () =>
      deleted.ev.emit('messages.delete', {
        keys: [{ remoteJid: pn, id: 'theirs', fromMe: false }],
      }),
  });
  try {
    await assert.rejects(deleted.send(react({ jid: pn })), refusal());
    assert.equal(deleted.sends.length, 0);
    assert.equal(await deleted.request(), null);
  } finally {
    await deleted.close();
  }
});

test('the number reaches a message stored under its LID, only on the proven route to that LID', async () => {
  const known = (store: Store) =>
    store.observeMapping(pn, lid, 'lid-mapping.update');
  const target = { id: 'mine', fromMe: true };
  const quote = {
    command: 'send',
    key: 'react-1',
    jid: pn,
    text: 'Fictional answer',
    quote: target,
  } as Command;
  for (const command of [react({ jid: pn, target }), quote]) {
    const proven = fixture({ route: lid, seed: known, allowedJid: pn });
    try {
      const record = await proven.send(command);
      assert.equal(record.operation.jid, pn);
      const [to, content, options] = proven.sends[0]!;
      assert.equal(to, lid);
      assert.equal((record.target ?? record.quote?.reference)?.jid, lid);
      assert.deepEqual(options?.additionalAttributes, {
        peer_recipient_pn: pn,
      });
      if ('react' in content)
        assert.deepEqual(content.react.key, { remoteJid: lid, ...target });
      else assert.equal(options?.quoted?.key.remoteJid, lid);
      // The allowlist still checks the JID named.
      await assert.rejects(
        proven.send({ ...command, jid: lid, key: 'react-2' } as Command),
        refusal('recipient-not-allowed'),
      );
    } finally {
      await proven.close();
    }
    let later: ReturnType<typeof fixture>;
    for (const options of [
      { seed: known },
      { route: lid },
      // Another LID now, from the server's answer or meanwhile: the chats separate.
      { seed: known, route: bob },
      {
        seed: known,
        route: lid,
        onRoute: () => later.ev.emit('lid-mapping.update', { pn, lid: bob }),
      },
    ]) {
      const f = (later = fixture(options));
      try {
        // No answer about the route, or no proof that both are one person.
        await assert.rejects(f.send(command), (error: unknown) => {
          assert.ok(refusal()(error));
          assert.deepEqual(
            (error as CommandError).details,
            'seed' in options ? { storedIn: lid } : undefined,
          );
          return true;
        });
        assert.equal(f.sends.length, 0);
        assert.equal(await f.request(), null);
      } finally {
        await f.close();
      }
    }
  }
});

test('the allowlist, first contact and connection checks are those of any send', async () => {
  const stranger = '900000000000209@lid';
  const closed = fixture({ connect: false });
  const other = fixture({ allowedJid: pn });
  const unknown = fixture({
    seed: (store) => store.observeMessage(text(stranger, 'theirs'), false),
  });
  try {
    await assert.rejects(closed.send(react()), refusal('connection-not-open'));
    await assert.rejects(other.send(react()), refusal('recipient-not-allowed'));
    await assert.rejects(
      unknown.send(react({ jid: stranger })),
      refusal('recipient-not-observed'),
    );
    for (const f of [closed, other, unknown]) {
      assert.equal(f.sends.length, 0);
      assert.equal(await f.request(), null);
    }
  } finally {
    for (const f of [closed, other, unknown]) await f.close();
  }
});

test('a group reaction shows at the first participant receipt, and announcement groups are refused', async () => {
  for (const [metadata, reason] of [
    [{ isCommunityAnnounce: true }, 'community-announcement-group'],
    [null, 'group-not-verified'],
  ] as const) {
    const f = fixture({ group: metadata });
    try {
      await assert.rejects(f.send(react({ jid: group })), refusal(reason));
      assert.equal(f.sends.length, 0);
      assert.equal(await f.request(), null);
    } finally {
      await f.close();
    }
  }
  const receipt = (id: string, remoteJid = group) =>
    f.ev.emit('message-receipt.update', [
      {
        key: { remoteJid, id, fromMe: true, participant: bob },
        receipt: { userJid: bob, receiptTimestamp: base + 1 },
      },
    ]);
  let early = false;
  const f = fixture({
    send: (id) => {
      if (early) receipt(id);
    },
  });
  try {
    const mine = react({ jid: group, target: { id: 'mine', fromMe: true } });
    const first = await f.send(mine);
    receipt(first.messageId!, '120363000000000078@g.us');
    assert.deepEqual(await f.emoji(group, 'mine'), []);
    receipt(first.messageId!);
    assert.deepEqual(await f.emoji(group, 'mine'), ['👍']);
    const accepted = await f.request();
    assert.equal(accepted?.acceptance, 'server-ack');
    assert.equal(accepted?.delivery, 'unknown');
    // A receipt that outruns the SDK's return counts the same.
    early = true;
    await f.send(react({ key: 'react-2', jid: group, emoji: '🎉' }));
    assert.deepEqual(await f.emoji(group), ['🎉']);
    // A message waits for the server's own answer.
    const sent = await f.send({
      command: 'send',
      key: 'text-1',
      jid: group,
      text: 'Fictional text',
    });
    assert.equal(
      (await f.request('text-1'))?.acceptance,
      'unknown',
      sent.messageId!,
    );
    receipt(sent.messageId!);
    assert.equal((await f.request('text-1'))?.acceptance, 'unknown');
    f.ack(group, sent.messageId!);
    assert.partialDeepStrictEqual(await f.request('text-1'), {
      acceptance: 'server-ack',
      delivery: 'unknown',
      read: 'unknown',
    });
  } finally {
    await f.close();
  }
});

test("the server's answer accepts a send in any chat, before anyone receives it", async () => {
  let answer: ((id: string) => void) | undefined;
  const f = fixture({ send: (id) => answer?.(id) });
  const row = async (jid: string, id: string) =>
    (await f.rows(jid)).find((message) => message.id === id);
  const words = (jid: string, key: string): Command =>
    ({ command: 'send', key, jid, text: 'Fictional text' }) as Command;
  try {
    for (const jid of [group, lid]) {
      const { messageId } = await f.send(words(jid, `late ${jid}`));
      // An error, another chat or another message is no acceptance.
      f.ack(jid, messageId!, { error: '479' });
      f.ack(jid, messageId!, {}, [{ tag: 'error', attrs: { code: '479' } }]);
      f.ack(jid === lid ? pn : lid, messageId!);
      f.ack(jid, 'other');
      assert.equal((await f.request(`late ${jid}`))?.acceptance, 'unknown');
      assert.equal((await row(jid, messageId!))?.status, 1);
      f.ack(jid, messageId!);
      assert.equal((await f.request(`late ${jid}`))?.acceptance, 'server-ack');
      assert.equal((await row(jid, messageId!))?.status, 2);
      // As in a direct chat, a message that was sent brings its chat back.
      assert.partialDeepStrictEqual(
        await f.runtime.execute({ command: 'chat', jid }),
        { archived: false, archivedBasis: { source: 'own-send' } },
      );

      // Before the SDK returns, which then says pending.
      answer = (id) => f.ack(jid, id);
      const early = await f.send(words(jid, `early ${jid}`));
      answer = undefined;
      assert.equal(early.acceptance, 'server-ack');
      assert.equal((await row(jid, early.messageId!))?.status, 2);
    }
    for (const status of [DELIVERY_ACK, READ]) {
      answer = (id) => f.status(lid, id, status);
      const { messageId } = await f.send(words(lid, `early ${status}`));
      answer = undefined;
      assert.equal((await row(lid, messageId!))?.status, status);
    }
    // A quiet phone sends no receipt for a reaction, so this answer can be its only evidence.
    for (const jid of [group, lid]) {
      const key = `react ${jid}`;
      const { messageId } = await f.send(
        react({ key, jid, target: { id: 'mine', fromMe: true } }),
      );
      assert.deepEqual(await f.emoji(jid, 'mine'), []);
      f.ack(jid, messageId!);
      assert.deepEqual(await f.emoji(jid, 'mine'), ['👍']);
      assert.equal((await f.request(key))?.acceptance, 'server-ack');
    }
  } finally {
    await f.close();
  }
});

test('an own message in a group counts who was seen to receive and to read it, once each', async () => {
  const number = '12025550102@s.whatsapp.net';
  const carol = '900000000000203@lid';
  const seed = (store: Store) =>
    store.observeMapping(number, bob, 'lid-mapping.update');
  const f = fixture({ seed });
  const at = base + 60;
  const receipt = (id: string, userJid: string, times: object) => ({
    key: { remoteJid: group, id, fromMe: true, participant: userJid },
    receipt: { userJid, ...times },
  });
  const seen = (...receipts: ReturnType<typeof receipt>[]) =>
    f.ev.emit('message-receipt.update', receipts);
  const receipts = async (id: string) =>
    (await f.rows(group)).find((row) => row.id === id)?.receipts;
  try {
    // The account's other devices are not members.
    seen(
      receipt('mine', '900000000000299@lid', { readTimestamp: at }),
      receipt('mine', '12025550199@s.whatsapp.net', { receiptTimestamp: at }),
    );
    assert.equal(await receipts('mine'), undefined);
    // A number is the same person as its LID, and a second device reads nothing.
    seen(
      receipt('mine', bob, { receiptTimestamp: at }),
      receipt('mine', bob, { receiptTimestamp: at + 1 }),
      receipt('mine', number, { receiptTimestamp: at }),
      receipt('theirs', carol, { receiptTimestamp: at }),
    );
    assert.deepEqual(await receipts('mine'), { delivered: 1, read: 0 });
    assert.equal(await receipts('theirs'), undefined);
    // Read under the number alone; a late delivery takes no reading back.
    seen(receipt('mine', number, { readTimestamp: at }));
    seen(
      receipt('mine', number, { receiptTimestamp: at }),
      receipt('mine', carol, { receiptTimestamp: at }),
    );
    assert.deepEqual(await receipts('mine'), { delivered: 2, read: 1 });
    seen(receipt('mine', carol, { readTimestamp: at }));
    assert.deepEqual(await receipts('mine'), { delivered: 2, read: 2 });
    f.ev.emit('messages.delete', {
      keys: [{ remoteJid: group, id: 'mine', fromMe: true }],
    });
    assert.equal(await receipts('mine'), undefined);

    // Sent from the phone: the SDK's buffer puts the receipt inside the message.
    f.ev.emit('messages.upsert', {
      type: 'append',
      messages: [
        text(
          group,
          'phone',
          { fromMe: true },
          { userReceipt: [{ userJid: bob, receiptTimestamp: at }] },
        ),
      ],
    });
    assert.deepEqual(await receipts('phone'), { delivered: 1, read: 0 });
  } finally {
    await f.close();
  }
  // Without the account's own LID, a receipt from a LID may be its own.
  const partial = fixture({
    seed: (store) => {
      const creds = initAuthCreds();
      creds.me = { id: me };
      store.set('auth', 'creds', creds);
    },
  });
  try {
    partial.ev.emit('message-receipt.update', [
      receipt('mine', bob, { readTimestamp: at }),
    ]);
    const rows = await partial.rows(group);
    assert.equal(rows.find(({ id }) => id === 'mine')?.receipts, undefined);
  } finally {
    await partial.close();
  }
});

test('an accepted reaction changes no read, archive, activity or guard state', async () => {
  const f = fixture();
  let accepted: string;
  const state = async () => ({
    chat: await f.runtime.execute({ command: 'chat', jid: lid }),
    list: await f.runtime.execute({
      command: 'chats',
      limit: 100,
      offset: 0,
      include: ['last-message'],
    }),
    incoming: await f.runtime.execute({
      command: 'incoming',
      jid: lid,
      afterId: null,
      limit: 100,
    }),
  });
  const ranges = (exclude?: string) => {
    const store = new Store(f.directory);
    try {
      const archive = store.chatArchiveRange(lid);
      return {
        read: store.chatReadRange(lid),
        // The archive range cites the newest second, whatever its kind.
        archive: archive.messages?.map(({ key }) => key?.id === exclude),
      };
    } finally {
      store.close();
    }
  };
  try {
    const before = await state();
    const { messageId } = await f.send(
      react({ target: { id: 'mine', fromMe: true } }),
    );
    accepted = messageId!;
    f.status(lid, accepted, DELIVERY_ACK);
    assert.deepEqual(await f.emoji(lid, 'mine'), ['👍']);
    const after = await state();
    assert.deepEqual(after.chat, before.chat);
    assert.deepEqual(
      (after.chat as { archived: boolean }).archived,
      true,
      'unarchiveChats is on, and a reaction is not a message',
    );
    assert.deepEqual(after.list, before.list);
    assert.deepEqual(
      (after.incoming as { messages: { id: string }[] }).messages.map(
        ({ id }) => id,
      ),
      ['theirs'],
    );
  } finally {
    await f.close();
  }
  const own = ranges(accepted!);
  assert.deepEqual(own.read?.messages?.map(({ key }) => key?.id).sort(), [
    'mine',
    'theirs',
  ]);
  assert.deepEqual(own.archive, [true]);

  // The same reaction observed from the phone leaves the same ranges.
  const phone = fixture({
    seed: (store) =>
      store.observeMessage({
        key: { remoteJid: lid, id: 'phone', fromMe: true },
        messageTimestamp: base + 60,
        status: SERVER_ACK,
        message: {
          reactionMessage: {
            key: { remoteJid: lid, id: 'mine', fromMe: true },
            text: '👍',
          },
        },
      }),
  });
  try {
    assert.deepEqual(await phone.emoji(lid, 'mine'), ['👍']);
  } finally {
    await phone.close();
  }
  const store = new Store(phone.directory);
  try {
    assert.deepEqual(store.chatReadRange(lid), own.read);
    assert.deepEqual(
      store.chatArchiveRange(lid).messages?.map(({ key }) => key?.id),
      ['phone'],
    );
  } finally {
    store.close();
  }
});
