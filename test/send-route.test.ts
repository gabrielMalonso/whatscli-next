import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  areJidsSameUser,
  generateWAMessage,
  generateWAMessageFromContent,
  getBinaryNodeChild,
  getBinaryNodeChildren,
  getStatusFromReceiptType,
  isJidBroadcast,
  isJidGroup,
  isJidStatusBroadcast,
  jidNormalizedUser,
  proto,
  toNumber,
  USyncQuery,
} from 'baileys';
import type {
  BaileysEventMap,
  BinaryNode,
  WAMessage,
  WAMessageKey,
  WASocket,
} from 'baileys';
import { CommandError } from '../src/errors.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import { formatResponse } from '../src/response.js';

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'send-route-'));
const pn = '12025550101@s.whatsapp.net';
const lid = '123450001@lid';
const otherPn = '12025550102@s.whatsapp.net';
const otherLid = '123450002@lid';
const group = '120363000000000001@g.us';
const me = '12025550199@s.whatsapp.net';
const command = {
  command: 'send' as const,
  key: 'k',
  jid: pn,
  text: 'Fictional route test',
};
const gate = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

function fixture(
  options: { directory?: string; allowedJid?: string; observed?: boolean } = {},
) {
  const directory = options.directory ?? temporary();
  const seed = new Store(directory);
  if (options.observed !== false) seed.observeChat({ id: pn });
  seed.close();
  const events = new EventEmitter();
  let result: unknown = { list: [{ id: pn, lid }], sideList: [] };
  let queryWait: Promise<void> | undefined;
  let sendWait: Promise<void> | undefined;
  let queryError = false;
  let sendError = false;
  let queries = 0;
  const queryStarted = gate();
  const sendStarted = gate();
  const sends: Parameters<WASocket['sendMessage']>[] = [];
  const modifies: Parameters<WASocket['chatModify']>[] = [];
  const runtime = createRuntime(
    {
      dataDir: directory,
      connect: true,
      ...(options.allowedJid ? { allowedJid: options.allowedJid } : {}),
    },
    () =>
      ({
        ev: events,
        ws: { isClosed: true },
        end: async () => {
          events.emit('connection.update', { connection: 'close' });
        },
        onWhatsApp: async () => [{ jid: pn, exists: true }],
        chatModify: async (...args: Parameters<WASocket['chatModify']>) => {
          modifies.push(args);
        },
        signalRepository: {
          lidMapping: {
            getLIDForPN: () =>
              assert.fail('Historical SDK cache is not route proof'),
          },
        },
        executeUSyncQuery: async (query: USyncQuery) => {
          queries++;
          queryStarted.release();
          assert.deepEqual(
            query.users.map((user) => user.id),
            [pn],
          );
          assert.deepEqual(
            query.protocols.map((protocol) => protocol.name),
            ['lid'],
          );
          assert.equal(query.context, 'background');
          await queryWait;
          if (queryError) throw new Error('PRIVATE_QUERY_SECRET');
          return result;
        },
        sendMessage: async (...args: Parameters<WASocket['sendMessage']>) => {
          sends.push(args);
          sendStarted.release();
          await sendWait;
          if (sendError) throw new Error('PRIVATE_SEND_SECRET');
          const [destination, content, config] = args;
          if ('document' in content)
            return generateWAMessageFromContent(
              destination,
              { documentMessage: { fileName: content.fileName ?? null } },
              { userJid: me, ...config },
            );
          return generateWAMessage(destination, content, {
            userJid: me,
            ...config,
            upload: async () => {
              throw new Error('No real uploads');
            },
          });
        },
      }) as unknown as WASocket,
  ); // Only the deliberately partial injected SDK boundary is erased.
  runtime.start();
  const emit = <K extends keyof BaileysEventMap>(
    name: K,
    value: BaileysEventMap[K],
  ) => {
    events.emit(name, value);
  };
  emit('connection.update', { connection: 'open' });
  return {
    runtime,
    directory,
    events,
    sends,
    modifies,
    emit,
    queryStarted: queryStarted.promise,
    sendStarted: sendStarted.promise,
    queries: () => queries,
    response(value: unknown) {
      result = value;
    },
    waitQuery(value: Promise<void>) {
      queryWait = value;
    },
    waitSend(value: Promise<void>) {
      sendWait = value;
    },
    failQuery() {
      queryError = true;
    },
    failSend() {
      sendError = true;
    },
    request: async () =>
      (await runtime.execute({
        command: 'request',
        key: 'k',
      })) as RequestRecord,
  };
}

const source = readFileSync(
  new URL(import.meta.resolve('baileys/lib/Socket/messages-recv.js')),
  'utf8',
);
function installedReceipt(
  events: EventEmitter,
): (node: BinaryNode) => Promise<void> {
  const start = source.indexOf('    const handleReceipt = async (node) => {');
  const end = source.indexOf('    const handleNotification', start);
  assert.ok(start > 0 && end > start);
  return runInNewContext(
    `(() => { ${source.slice(start, end)} return handleReceipt; })()`,
    {
      areJidsSameUser,
      isJidBroadcast,
      isJidGroup,
      isJidStatusBroadcast,
      getBinaryNodeChildren,
      getBinaryNodeChild,
      getStatusFromReceiptType,
      jidNormalizedUser,
      toNumber,
      proto,
      ev: events,
      authState: { creds: { me: { id: me, lid: '123450099@lid' } } },
      receiptMutex: {
        mutex: (_key: string, work: () => Promise<void>) => work(),
      },
      sendMessageAck: async () => {},
    },
  ) as (node: BinaryNode) => Promise<void>;
}

test('new PN text/file/card sends persist server route before invocation, preserving original intent and native history', async () => {
  for (const kind of ['send', 'send-file', 'send-contact'] as const) {
    const f = fixture({ observed: false, allowedJid: pn });
    const wait = gate();
    f.waitSend(wait.promise);
    const path = join(f.directory, 'fictional.txt');
    writeFileSync(path, 'Fictional bytes');
    const input =
      kind === 'send'
        ? command
        : kind === 'send-file'
          ? {
              command: kind,
              key: 'k',
              jid: pn,
              path,
              mime: 'text/plain',
              caption: 'Fictional file',
            }
          : {
              command: kind,
              key: 'k',
              jid: pn,
              name: 'Fictional Card',
              phone: '+12025550103',
            };
    let sending: Promise<unknown> | undefined;
    try {
      assert.equal(
        (
          (await f.runtime.execute({
            command: 'resolve',
            phone: '+12025550101',
          })) as { status: string }
        ).status,
        'confirmed',
      );
      sending = f.runtime.execute(input);
      await f.sendStarted;
      const pending = await f.request();
      assert.equal(pending.attempt, 'uncertain');
      assert.equal(pending.operation.jid, pn);
      assert.equal(pending.route?.status, 'proven');
      assert.equal(pending.route?.jid, lid);
      assert.equal(pending.route?.source, 'baileys.executeUSyncQuery/lid');
      assert.equal(pending.route?.limit, 'server-association-at-query-time');
      assert.ok(
        pending.route && Number.isSafeInteger(pending.route.observedAt),
      );
      assert.equal(f.sends[0]?.[0], lid);
      assert.equal(f.sends[0]?.[2]?.messageId, pending.messageId);
      assert.deepEqual(f.sends[0]?.[2]?.additionalAttributes, {
        peer_recipient_pn: pn,
      });
      assert.equal(f.queries(), 1);
      if (kind === 'send-file') {
        const content = f.sends[0]![1];
        assert.ok('document' in content);
        assert.deepEqual(content.document, Buffer.from('Fictional bytes'));
      }
      assert.deepEqual(
        formatResponse('request', { ok: true, data: pending }).data,
        pending,
      );
      wait.release();
      const final = (await sending) as RequestRecord;
      assert.equal(final.attempt, 'sdk-returned');
      assert.equal(final.acceptance, 'unknown');
      assert.deepEqual(final.route, pending.route);
      assert.deepEqual(
        await f.runtime.execute({
          command: 'messages',
          jid: pn,
          limit: 20,
          offset: 0,
        }),
        [],
      );
      const history = (await f.runtime.execute({
        command: 'messages',
        jid: lid,
        limit: 20,
        offset: 0,
      })) as { jid: string; id: string }[];
      assert.equal(history.length, 1);
      assert.equal(history[0]?.jid, lid);
      assert.equal(history[0]?.id, pending.messageId);
      assert.deepEqual(
        await f.runtime.execute({ command: 'chats', limit: 100, offset: 0 }),
        [],
      );
    } finally {
      wait.release();
      await sending;
      await f.runtime.close();
    }
  }
});

test('rc14 USync result parsing accepts one exact pair; missing, malformed, ambiguous and failed queries fall back visibly', async () => {
  const query = new USyncQuery().withLIDProtocol();
  const parsed = query.parseUSyncQueryResult({
    tag: 'iq',
    attrs: { type: 'result' },
    content: [
      {
        tag: 'usync',
        attrs: {},
        content: [
          {
            tag: 'list',
            attrs: {},
            content: [
              {
                tag: 'user',
                attrs: { jid: pn },
                content: [{ tag: 'lid', attrs: { val: lid } }],
              },
            ],
          },
        ],
      },
    ],
  });
  for (const response of [
    parsed,
    undefined,
    {},
    { list: [] },
    { list: [null] },
    { list: [{ id: otherPn, lid }] },
    { list: [{ id: pn }] },
    { list: [{ id: pn, lid: 123 }] },
    { list: [{ id: pn, lid: `${lid.split('@')[0]}:29@lid` }] },
    { list: [{ id: pn, lid: '123450001@hosted.lid' }] },
    {
      list: [
        { id: pn, lid },
        { id: pn, lid },
      ],
    },
    'throw',
  ]) {
    const f = fixture();
    f.response(response);
    if (response === 'throw') f.failQuery();
    try {
      const result = (await f.runtime.execute(command)) as RequestRecord;
      assert.equal(
        result.route?.status,
        response === parsed ? 'proven' : 'unproven',
      );
      assert.equal(f.sends[0]?.[0], response === parsed ? lid : pn);
      assert.equal(result.route?.jid, f.sends[0]?.[0]);
      assert.doesNotMatch(JSON.stringify(result), /PRIVATE_QUERY_SECRET/);
      if (result.route?.status === 'unproven')
        assert.equal(result.route.limit, 'exact-original-destination-only');
    } finally {
      await f.runtime.close();
    }
  }
});

test('forward/reverse conflicts, including an edge arriving during lookup, never authorize an alternative route', async () => {
  for (const mapping of [
    { pn, lid: otherLid },
    { pn: otherPn, lid },
  ]) {
    const f = fixture();
    const wait = gate();
    f.waitQuery(wait.promise);
    try {
      const sending = f.runtime.execute(command);
      f.emit('lid-mapping.update', mapping);
      wait.release();
      const result = (await sending) as RequestRecord;
      assert.equal(result.route?.status, 'unproven');
      assert.equal(
        result.route?.status === 'unproven' && result.route.reason,
        'conflicting-identities',
      );
      assert.equal(f.sends[0]?.[0], pn);
      f.emit('messages.update', [
        {
          key: { remoteJid: lid, id: result.messageId, fromMe: true },
          update: { status: 4 },
        },
      ]);
      assert.equal((await f.request()).read, 'unknown');
    } finally {
      wait.release();
      await f.runtime.close();
    }
  }
});

test('a connection lost during route lookup refuses the send with the documented reason and next step', async () => {
  const f = fixture();
  const wait = gate();
  f.waitQuery(wait.promise);
  try {
    const sending = f.runtime.execute(command);
    await f.queryStarted;
    f.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: undefined, date: new Date() },
    });
    wait.release();
    await assert.rejects(sending, (error: unknown) => {
      assert.ok(error instanceof CommandError);
      assert.equal(error.code, 'PRECONDITION_FAILED');
      assert.equal(error.details?.reason, 'connection-not-open');
      assert.equal(error.details?.next, 'status');
      return true;
    });
    assert.equal(f.sends.length, 0);
    assert.equal(await f.request(), null);
  } finally {
    wait.release();
    await f.runtime.close();
  }
});

test('allowed recipient is the original PN; SDK cache cannot authorize a PN/LID substitution', async () => {
  const f = fixture({ allowedJid: lid });
  try {
    await assert.rejects(f.runtime.execute(command), /exact/);
    assert.equal(f.queries(), 0);
    assert.equal(f.sends.length, 0);
  } finally {
    await f.runtime.close();
  }
  const cached = fixture();
  cached.emit('lid-mapping.update', { pn, lid });
  cached.response({ list: [] });
  try {
    const result = (await cached.runtime.execute(command)) as RequestRecord;
    assert.equal(result.route?.status, 'unproven');
    assert.equal(cached.sends[0]?.[0], pn);
  } finally {
    await cached.runtime.close();
  }
});

test('installed SDK direct receipts correlate the pinned route before/after SDK return and remain monotonic', async () => {
  const f = fixture();
  const wait = gate();
  f.waitSend(wait.promise);
  try {
    const sending = f.runtime.execute(command);
    await f.sendStarted;
    const pending = await f.request();
    const receipt = installedReceipt(f.events);
    await receipt({
      tag: 'receipt',
      attrs: { from: lid, id: pending.messageId!, t: '1700000000' },
    });
    assert.equal((await f.request()).delivery, 'delivered');
    assert.equal((await f.request()).attempt, 'uncertain');
    wait.release();
    await sending;
    await receipt({
      tag: 'receipt',
      attrs: {
        from: lid.replace('@', ':29@'),
        id: pending.messageId!,
        type: 'read',
        t: '1700000001',
      },
    });
    const read = await f.request();
    assert.equal(read.acceptance, 'server-ack');
    assert.equal(read.delivery, 'delivered');
    assert.equal(read.read, 'read');
    f.emit('lid-mapping.update', { pn, lid: otherLid });
    f.emit('messages.update', [
      {
        key: { remoteJid: lid, id: pending.messageId, fromMe: true },
        update: { status: 2 },
      },
    ]);
    assert.deepEqual(
      await f.request(),
      read,
      'later mapping changes and old statuses cannot retract observed receipts',
    );
  } finally {
    wait.release();
    await f.runtime.close();
  }
});

test('a stored message status never goes back to an older one', async () => {
  const f = fixture();
  const wait = gate();
  f.waitSend(wait.promise);
  const status = async () =>
    (
      (await f.runtime.execute({
        command: 'messages',
        jid: lid,
        limit: 10,
        offset: 0,
      })) as { status: number | null }[]
    ).map((row) => row.status);
  try {
    const sending = f.runtime.execute(command);
    await f.sendStarted;
    const key = {
      remoteJid: lid,
      id: (await f.request()).messageId!,
      fromMe: true,
    };
    const copy = (value?: number): WAMessage => ({
      key,
      messageTimestamp: 1700000000,
      message: { conversation: 'Fictional echo' },
      ...(value === undefined ? {} : { status: value }),
    });
    f.emit('messages.upsert', { type: 'append', messages: [copy()] });
    f.emit('messages.update', [{ key, update: { status: 1 } }]);
    f.emit('messages.update', [{ key, update: { status: 0 } }]);
    assert.deepEqual(await status(), [0], 'an error still replaces pending');
    f.emit('messages.update', [{ key, update: { status: 4 } }]);
    // The SDK's return for the CLI's own send always carries PENDING.
    wait.release();
    await sending;
    assert.deepEqual(await status(), [4], 'after the SDK return');
    for (const older of [3, 2, 1, 0]) {
      f.emit('messages.update', [{ key, update: { status: older } }]);
      assert.deepEqual(await status(), [4], `after an update to ${older}`);
      f.emit('messages.upsert', { type: 'append', messages: [copy(older)] });
      assert.deepEqual(await status(), [4], `after a copy with ${older}`);
    }
    f.emit('messages.update', [{ key, update: { status: 5 } }]);
    assert.deepEqual(await status(), [5]);
  } finally {
    wait.release();
    await f.runtime.close();
  }
});

test('route receipts reject other IDs, domains, users, participants and directions without alias merging', async () => {
  const f = fixture();
  try {
    const result = (await f.runtime.execute(command)) as RequestRecord;
    const key = { remoteJid: lid, id: result.messageId, fromMe: true };
    const wrong: WAMessageKey[] = [
      { ...key, id: 'other-id' },
      { ...key, remoteJid: pn },
      { ...key, remoteJid: otherLid },
      { ...key, remoteJid: '123450001@s.whatsapp.net' },
      { ...key, remoteJid: '123450001@hosted.lid' },
      { ...key, remoteJid: '123450001:garbage@lid' },
      { ...key, remoteJid: '123450001:99@lid' },
      { ...key, fromMe: false },
      { remoteJid: lid, id: key.id },
      { ...key, participant: otherLid },
    ];
    for (const identity of wrong)
      f.emit('messages.update', [{ key: identity, update: { status: 4 } }]);
    assert.deepEqual(await f.request(), result);
    f.emit('messages.update', [
      { key: { ...key, remoteJid: '123450001:29@lid' }, update: { status: 2 } },
    ]);
    assert.equal((await f.request()).acceptance, 'server-ack');
    assert.equal((await f.request()).delivery, 'unknown');
    assert.equal((await f.request()).read, 'unknown');
  } finally {
    await f.runtime.close();
  }
});

test('same-key concurrency performs one lookup/send, conflicting arguments fail, and uncertainty survives offline restart', async () => {
  const f = fixture();
  const queryWait = gate();
  const sendWait = gate();
  f.waitQuery(queryWait.promise);
  f.waitSend(sendWait.promise);
  f.failSend();
  let a: Promise<unknown> | undefined;
  try {
    a = f.runtime.execute(command);
    const b = f.runtime.execute(command);
    const conflict = assert.rejects(
      f.runtime.execute({ ...command, text: 'Different' }),
      /different arguments/,
    );
    const wrongKind = assert.rejects(
      f.runtime.execute({ command: 'archive', key: 'k', jid: pn, value: true }),
      /different arguments/,
    );
    const wrongTarget = assert.rejects(
      f.runtime.execute({ ...command, jid: group }),
      /different arguments/,
    );
    assert.equal(f.queries(), 1);
    queryWait.release();
    const pending = (await b) as RequestRecord;
    assert.equal(pending.attempt, 'uncertain');
    assert.equal(f.sends.length, 1);
    assert.deepEqual(await f.runtime.execute(command), pending);
    await conflict;
    await wrongKind;
    await wrongTarget;
    sendWait.release();
    const uncertain = (await a) as RequestRecord;
    assert.equal(uncertain.errorObserved, true);
    assert.equal(f.queries(), 1);
    await f.runtime.close();
    const offline = createRuntime({ dataDir: f.directory, connect: false });
    try {
      assert.deepEqual(await offline.execute(command), uncertain);
    } finally {
      await offline.close();
    }
  } finally {
    queryWait.release();
    sendWait.release();
    await a;
    await f.runtime.close();
  }
});

test('legacy intents are never backfilled and groups/explicit LIDs do not acquire PN route lookups', async () => {
  const directory = temporary();
  const seed = new Store(directory);
  const old: RequestRecord = {
    key: 'k',
    operation: { kind: 'send', jid: pn, text: command.text },
    messageId: 'LEGACY_TEST',
    attempt: 'sdk-returned',
    acceptance: 'unknown',
    delivery: 'unknown',
    read: 'unknown',
    errorObserved: false,
  };
  seed.saveRequest(old);
  seed.observeMapping(pn, lid, 'baileys.key-store', null);
  seed.close();
  const f = fixture({ directory });
  try {
    assert.deepEqual(await f.runtime.execute(command), old);
    f.emit('lid-mapping.update', { pn, lid });
    f.emit('messages.update', [
      {
        key: {
          remoteJid: lid,
          id: old.messageId,
          fromMe: true,
          remoteJidAlt: pn,
        },
        update: { status: 4 },
      },
    ]);
    assert.deepEqual(await f.request(), old);
    assert.equal(f.queries(), 0);
    assert.equal(f.sends.length, 0);
  } finally {
    await f.runtime.close();
  }
  for (const jid of [group, lid]) {
    const directory = temporary();
    const seed = new Store(directory);
    seed.observeChat({ id: jid });
    seed.close();
    const f = fixture({ directory });
    try {
      const result = (await f.runtime.execute({
        ...command,
        jid,
      })) as RequestRecord;
      assert.equal(result.route, undefined);
      assert.equal(f.queries(), 0);
      f.emit('message-receipt.update', [
        {
          key: { remoteJid: jid, id: result.messageId, fromMe: true },
          receipt: { userJid: otherLid, readTimestamp: 123 },
        },
      ]);
      assert.equal((await f.request()).read, 'unknown');
    } finally {
      await f.runtime.close();
    }
  }
});

test('a crash inside the only invocation retains the pinned route and uncertain intent without a retry', async () => {
  const directory = temporary();
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { EventEmitter } from 'node:events';
    import { createRuntime } from './dist/src/runtime.js';
    import { Store } from './dist/src/store.js';
    const directory = process.argv[1];
    const pn = '12025550101@s.whatsapp.net'; const lid = '123450001@lid';
    const store = new Store(directory); store.observeChat({id:pn}); store.close();
    const events = new EventEmitter();
    const runtime = createRuntime({dataDir:directory,connect:true}, () => ({
      ev:events, ws:{isClosed:true},
      executeUSyncQuery:async () => ({list:[{id:pn,lid}],sideList:[]}),
      sendMessage:async (jid, _content, options) => {
        const intent = await runtime.execute({command:'request',key:'k'});
        if(jid !== lid || intent.route.jid !== lid || intent.messageId !== options.messageId) process.exit(32);
        process.exit(31);
      }
    }));
    runtime.start(); events.emit('connection.update',{connection:'open'});
    await runtime.execute({command:'send',key:'k',jid:pn,text:'Fictional route test'});
  `,
      directory,
    ],
    { encoding: 'utf8', timeout: 5000 },
  );
  assert.equal(child.status, 31, child.stderr);
  const offline = createRuntime({ dataDir: directory, connect: false }, () =>
    assert.fail('No socket after crash'),
  );
  let prior: RequestRecord;
  try {
    prior = (await offline.execute(command)) as RequestRecord;
    assert.equal(prior.attempt, 'uncertain');
    assert.equal(prior.errorObserved, false);
    assert.equal(prior.route?.jid, lid);
    assert.equal(prior.operation.jid, pn);
  } finally {
    await offline.close();
  }
  const reopened = new Store(directory);
  try {
    reopened.receipt({ remoteJid: lid, fromMe: true, id: prior.messageId }, 4);
    assert.equal(reopened.request('k')?.read, 'read');
    assert.deepEqual(reopened.request('k')?.route, prior.route);
    assert.equal(
      reopened
        .events(0)
        .filter(
          (event) => (event as { kind: string }).kind === 'operation-attempt',
        ).length,
      1,
    );
  } finally {
    reopened.close();
  }
  const cli = (...args: string[]) => {
    const result = spawnSync(
      process.execPath,
      ['dist/src/cli.js', '--data-dir', directory, ...args],
      { encoding: 'utf8', timeout: 5000 },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout) as { data: RequestRecord };
  };
  try {
    cli('start', '--offline');
    const record = cli('request', '--key', 'k').data;
    assert.deepEqual(record.route, prior.route);
    assert.equal(record.messageId, prior.messageId);
    assert.equal(record.operation.jid, pn);
    assert.equal(record.read, 'read');
  } finally {
    cli('stop');
  }
});

test('concurrent file keys keep the original manifest even if the input path changes while route lookup is pending', async () => {
  const f = fixture();
  const wait = gate();
  const path = join(f.directory, 'fictional.txt');
  writeFileSync(path, 'Original bytes');
  f.waitQuery(wait.promise);
  const input = {
    command: 'send-file' as const,
    jid: pn,
    key: 'k',
    path,
    mime: 'text/plain',
    caption: '',
  };
  let first: Promise<unknown> | undefined;
  try {
    first = f.runtime.execute(input);
    await f.queryStarted;
    assert.equal(f.queries(), 1);
    writeFileSync(path, 'Changed bytes');
    const second = f.runtime.execute(input);
    renameSync(path, path + '.moved');
    const third = f.runtime.execute(input);
    wait.release();
    const original = (await first) as RequestRecord;
    const repeated = (await second) as RequestRecord;
    assert.equal(original.messageId, repeated.messageId);
    assert.deepEqual(original.operation, repeated.operation);
    assert.deepEqual(
      ((await third) as RequestRecord).operation,
      original.operation,
    );
    assert.equal(f.queries(), 1);
    assert.equal(f.sends.length, 1);
    assert.deepEqual(await f.runtime.execute(input), original);
  } finally {
    wait.release();
    await first;
    await f.runtime.close();
  }
});

type ChatRow = {
  jid: string;
  archived: unknown;
  unread: unknown;
  pending: Record<string, { key: string; value: boolean } | undefined>;
  existence?: Record<string, unknown>;
};
const ack = (
  f: ReturnType<typeof fixture>,
  id: string | null,
  status = proto.WebMessageInfo.Status.SERVER_ACK,
) =>
  f.emit('messages.update', [
    { key: { remoteJid: lid, id, fromMe: true }, update: { status } },
  ]);
const chat = async (
  f: Pick<ReturnType<typeof fixture>, 'runtime'>,
  jid: string,
) => {
  const envelope: Record<string, unknown> = {};
  const data = (await f.runtime.execute(
    { command: 'chat', jid },
    {},
    envelope,
  )) as ChatRow | null;
  return { data, envelope };
};
const routeEvents = async (f: ReturnType<typeof fixture>) =>
  (
    (await f.runtime.execute({ command: 'events', after: 0 })) as {
      at: number;
      kind: string;
      data: unknown;
    }[]
  )
    .filter(({ kind }) => /^route-chat|^messages\.update$/.test(kind))
    .map(({ at, kind, data }) => {
      assert.ok(Number.isSafeInteger(at));
      return { kind, data };
    });
const mark = (
  command: 'archive' | 'mark-read',
  key: string,
  jid = lid,
): Parameters<ReturnType<typeof fixture>['runtime']['execute']>[0] => ({
  command,
  jid,
  key,
  value: true,
  ifLatestIncoming: null,
});

test('a server-acknowledged send on a proven route establishes the LID conversation for chat and marks, without inventing its state', async () => {
  const f = fixture();
  try {
    const sent = (await f.runtime.execute(command)) as RequestRecord;
    assert.equal(sent.route?.status, 'proven');
    // SDK return alone is local evidence, not the conversation.
    assert.equal((await chat(f, lid)).data, null);
    await assert.rejects(
      f.runtime.execute(mark('archive', 'early')),
      /observed conversation/,
    );
    assert.equal(f.modifies.length, 0);
    ack(f, sent.messageId);
    assert.deepEqual(await routeEvents(f), [
      {
        kind: 'route-chat-established',
        data: { jid: lid, key: 'k', messageId: sent.messageId },
      },
      {
        kind: 'messages.update',
        data: [
          {
            key: { remoteJid: lid, id: sent.messageId, fromMe: true },
            status: proto.WebMessageInfo.Status.SERVER_ACK,
          },
        ],
      },
    ]);
    const established = await chat(f, lid);
    const existence = {
      source: 'send-route-server-ack',
      key: 'k',
      messageId: sent.messageId,
      routeFrom: pn,
      routeSource: 'baileys.executeUSyncQuery/lid',
    };
    assert.equal(established.data?.jid, lid);
    assert.equal(established.data?.archived, null);
    assert.equal(established.data?.unread, null);
    assert.deepEqual(established.data?.pending, {});
    const { establishedAt, ...rest } = established.data!.existence!;
    assert.ok(Number.isSafeInteger(establishedAt));
    assert.deepEqual(rest, existence);
    const peer = (await chat(f, pn)).envelope.linkedPeer as Record<
      string,
      unknown
    >;
    assert.equal(peer.jid, lid);
    assert.equal(peer.observedChat, true);
    assert.deepEqual(peer.existence, established.data!.existence);
    // Histories stay under their own JIDs.
    assert.deepEqual(
      await f.runtime.execute({
        command: 'messages',
        jid: pn,
        limit: 20,
        offset: 0,
      }),
      [],
    );
    const archived = (await f.runtime.execute(
      mark('archive', 'archive-lid'),
    )) as { localChat: ChatRow };
    const [mod, target] = f.modifies[0]!;
    assert.equal(target, lid);
    assert.ok('archive' in mod && mod.archive === true);
    assert.deepEqual(
      (mod as { lastMessages: { key: WAMessageKey }[] }).lastMessages.map(
        ({ key }) => key.remoteJid,
      ),
      [lid],
    );
    assert.equal(archived.localChat.archived, null);
    assert.deepEqual(archived.localChat.pending.archived, {
      key: 'archive-lid',
      value: true,
    });
    await f.runtime.execute(mark('mark-read', 'read-lid'));
    assert.equal(f.modifies[1]?.[1], lid);
    // Markable is not a new send target: sends keep going to the PN.
    await assert.rejects(
      f.runtime.execute({ ...command, key: 'direct-lid', jid: lid }),
      /observed conversation/,
    );
    assert.equal(f.sends.length, 1);
    // Later receipts do not rewrite provenance.
    ack(f, sent.messageId, proto.WebMessageInfo.Status.READ);
    assert.deepEqual(
      (await chat(f, lid)).data?.existence,
      established.data!.existence,
    );
    // An SDK-observed message establishes the conversation independently.
    f.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: lid, id: 'FICTIONAL-IN-1', fromMe: false },
          message: { conversation: 'Fictional reply' },
          messageTimestamp: 1700000100,
        },
      ],
    });
    const observed = await chat(f, lid);
    assert.equal(observed.data?.existence, undefined);
    assert.equal(observed.data?.pending.archived?.key, 'archive-lid');
  } finally {
    await f.runtime.close();
  }
});

test('route-established conversations refuse conflicts, deleted chats, unproven routes and loosened allowlists', async () => {
  // Conflict before the acknowledgment: nothing is established.
  const early = fixture();
  try {
    const sent = (await early.runtime.execute(command)) as RequestRecord;
    early.emit('lid-mapping.update', { pn: otherPn, lid });
    ack(early, sent.messageId);
    assert.equal((await early.request()).acceptance, 'server-ack');
    assert.equal((await chat(early, lid)).data, null);
    assert.deepEqual((await routeEvents(early))[0], {
      kind: 'route-chat-not-established',
      data: { key: 'k', jid: lid, reason: 'conflicting-identities' },
    });
    await assert.rejects(
      early.runtime.execute(mark('archive', 'a')),
      /observed conversation/,
    );
  } finally {
    await early.runtime.close();
  }
  // Conflict after it: marks are refused while existence rests on the route.
  const late = fixture();
  try {
    const sent = (await late.runtime.execute(command)) as RequestRecord;
    ack(late, sent.messageId);
    assert.ok((await chat(late, lid)).data?.existence);
    late.emit('lid-mapping.update', { pn, lid: otherLid });
    for (const kind of ['archive', 'mark-read'] as const)
      await assert.rejects(
        late.runtime.execute(mark(kind, `late-${kind}`)),
        /conflicting/,
      );
    assert.equal(late.modifies.length, 0);
  } finally {
    await late.runtime.close();
  }
  // A conversation the SDK already observed keeps its own state and provenance.
  const observed = fixture();
  try {
    observed.emit('chats.upsert', [{ id: lid, archived: true }]);
    const sent = (await observed.runtime.execute(command)) as RequestRecord;
    ack(observed, sent.messageId);
    assert.equal((await observed.request()).acceptance, 'server-ack');
    const { data } = await chat(observed, lid);
    assert.equal(data?.archived, true);
    assert.equal(data?.existence, undefined);
    assert.deepEqual(
      (await routeEvents(observed)).map(({ kind }) => kind),
      ['messages.update'],
    );
  } finally {
    await observed.runtime.close();
  }
  // An observed deletion is not undone by a later receipt.
  const deleted = fixture();
  try {
    const sent = (await deleted.runtime.execute(command)) as RequestRecord;
    ack(deleted, sent.messageId);
    deleted.emit('chats.delete', [lid]);
    ack(deleted, sent.messageId, proto.WebMessageInfo.Status.READ);
    assert.equal((await chat(deleted, lid)).data, null);
  } finally {
    await deleted.runtime.close();
  }
  // An unproven route acknowledges the PN itself and establishes nothing else.
  const unproven = fixture();
  unproven.response({ list: [] });
  try {
    const sent = (await unproven.runtime.execute(command)) as RequestRecord;
    assert.equal(sent.route?.status, 'unproven');
    unproven.emit('messages.update', [
      {
        key: { remoteJid: pn, id: sent.messageId, fromMe: true },
        update: { status: proto.WebMessageInfo.Status.SERVER_ACK },
      },
    ]);
    assert.equal((await unproven.request()).acceptance, 'server-ack');
    assert.deepEqual(
      (
        (await unproven.runtime.execute({
          command: 'chats',
          limit: 100,
          offset: 0,
        })) as ChatRow[]
      ).map(({ jid, existence }) => [jid, existence]),
      [[pn, undefined]],
    );
  } finally {
    await unproven.runtime.close();
  }
  // The allowlist still names the exact PN: the routed LID is not authorized.
  const allowed = fixture({ allowedJid: pn });
  try {
    const sent = (await allowed.runtime.execute(command)) as RequestRecord;
    ack(allowed, sent.messageId);
    assert.ok((await chat(allowed, lid)).data?.existence);
    await assert.rejects(
      allowed.runtime.execute(mark('archive', 'allowed')),
      /exact/,
    );
    assert.equal(allowed.modifies.length, 0);
  } finally {
    await allowed.runtime.close();
  }
});

// Decision (docs/decisions.md, identity): after a proven-route send the PN and
// LID conversations stay separate, and so do their marks (#81). A PN patch
// names only PN keys and never stands in for the LID conversation, and the
// reverse.
test('decision: PN and LID marks stay separate after a proven-route send', async () => {
  const f = fixture();
  try {
    const sent = (await f.runtime.execute(command)) as RequestRecord;
    ack(f, sent.messageId);
    f.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: pn, id: 'FICTIONAL-PN-IN-1', fromMe: false },
          message: { conversation: 'Fictional PN question' },
          messageTimestamp: 1700000100,
        },
      ],
    });
    // Archive sends a message list, read a ready range (docs/decisions.md).
    const lastKeys = (index: number) => {
      const { lastMessages } = f.modifies[index]![0] as {
        lastMessages:
          { key: WAMessageKey }[] | { messages: { key: WAMessageKey }[] };
      };
      return (
        Array.isArray(lastMessages) ? lastMessages : lastMessages.messages
      ).map(({ key }) => [key.remoteJid, key.id]);
    };

    for (const [kind, field] of [
      ['archive', 'archived'],
      ['mark-read', 'unread'],
    ] as const) {
      const first = f.modifies.length;
      await f.runtime.execute({
        command: kind,
        jid: pn,
        key: `${kind}-pn`,
        value: true,
        ifLatestIncoming: 'FICTIONAL-PN-IN-1',
      });
      assert.equal(f.modifies[first]![1], pn, kind);
      assert.deepEqual(lastKeys(first), [[pn, 'FICTIONAL-PN-IN-1']], kind);
      // The PN intent does not touch the LID conversation.
      const lidAfterPn = (await chat(f, lid)).data!;
      assert.equal(lidAfterPn[field], null, kind);
      assert.equal(lidAfterPn.pending[field], undefined, kind);

      await f.runtime.execute(mark(kind, `${kind}-lid`));
      assert.equal(f.modifies[first + 1]![1], lid, kind);
      assert.deepEqual(lastKeys(first + 1), [[lid, sent.messageId]], kind);
      // Each conversation keeps only its own intent.
      assert.equal(
        (await chat(f, pn)).data?.pending[field]?.key,
        `${kind}-pn`,
        kind,
      );
      assert.equal(
        (await chat(f, lid)).data?.pending[field]?.key,
        `${kind}-lid`,
        kind,
      );
    }
    assert.equal(f.modifies.length, 4);
  } finally {
    await f.runtime.close();
  }
});

/** A pre-#81 send acknowledged on its proven route, with the runtime closed. */
async function ackedBefore81(
  setup: (f: ReturnType<typeof fixture>) => void = () => {},
  after: (f: ReturnType<typeof fixture>, messageId: string) => void = () => {},
  acknowledge: (f: ReturnType<typeof fixture>, messageId: string) => void = ack,
) {
  // A build without #81's hook (acknowledgments establish nothing) or this repair.
  const prototype = Store.prototype as unknown as Record<
    'establishRouteChat' | 'repairRouteChatExistence',
    (this: Store, ...args: unknown[]) => unknown
  >;
  const { establishRouteChat, repairRouteChatExistence } = prototype;
  prototype.establishRouteChat = () => 'existing';
  prototype.repairRouteChatExistence = () => {};
  const f = fixture();
  try {
    setup(f);
    const sent = (await f.runtime.execute(command)) as RequestRecord;
    assert.equal(sent.route?.status, 'proven');
    acknowledge(f, sent.messageId!);
    assert.equal((await f.request()).acceptance, 'server-ack');
    // Nothing established: no row, or only the SDK-observed one.
    assert.equal((await chat(f, lid)).data?.existence, undefined);
    after(f, sent.messageId!);
    return { directory: f.directory, sent };
  } finally {
    await f.runtime.close();
    Object.assign(prototype, { establishRouteChat, repairRouteChatExistence });
  }
}
const offline = (dataDir: string) =>
  createRuntime({ dataDir, connect: false }, () =>
    assert.fail('the repair must not connect'),
  );
type Event = { sequence: number; at: number; kind: string; data: unknown };
const repairEvents = (events: Event[]) =>
  events
    .filter(({ kind }) => kind.startsWith('route-chat'))
    .map(({ kind, data }) => ({ kind, data }));

test('a proven-route send acknowledged before #81 establishes its LID conversation once when the runtime starts', async () => {
  const { directory, sent } = await ackedBefore81();
  const seed = new Store(directory);
  assert.ok(!seed.chat(lid));
  const request = seed.request('k');
  const ackAt = (seed.events(0, { tail: 100 }) as Event[]).find(
    ({ kind }) => kind === 'messages.update',
  )!.at;
  seed.close();
  // Offline start: the repair needs no socket and never sends or marks.
  let runtime = offline(directory);
  let events: Event[];
  try {
    const { data } = await chat({ runtime }, lid);
    assert.equal(data?.jid, lid);
    assert.equal(data?.archived, null);
    assert.equal(data?.unread, null);
    assert.deepEqual(data?.pending, {});
    // Same provenance the live hook records, dated at the recorded acknowledgment.
    assert.deepEqual(data?.existence, {
      source: 'send-route-server-ack',
      key: 'k',
      messageId: sent.messageId,
      routeFrom: pn,
      routeSource: 'baileys.executeUSyncQuery/lid',
      establishedAt: ackAt,
    });
    events = (await runtime.execute({
      command: 'events',
      after: 0,
    })) as Event[];
    assert.deepEqual(repairEvents(events), [
      {
        kind: 'route-chat-established',
        data: { jid: lid, key: 'k', messageId: sent.messageId },
      },
      {
        kind: 'route-chats-repaired',
        data: { established: 1, conflicting: 0, deleted: 0, existing: 0 },
      },
    ]);
  } finally {
    await runtime.close();
  }
  const reopened = new Store(directory);
  // The request and its evidence are untouched.
  assert.deepEqual(reopened.request('k'), request);
  reopened.close();
  // Runs once per data directory.
  runtime = offline(directory);
  try {
    assert.deepEqual(
      await runtime.execute({ command: 'events', after: 0 }),
      events,
    );
  } finally {
    await runtime.close();
  }
  // Connected again, the LID is markable like a live-established one, not a send target.
  const f = fixture({ directory });
  try {
    await f.runtime.execute(mark('archive', 'archive-lid'));
    assert.equal(f.modifies.length, 1);
    assert.equal(f.modifies[0]![1], lid);
    await assert.rejects(
      f.runtime.execute({ ...command, key: 'direct-lid', jid: lid }),
      /observed conversation/,
    );
    assert.equal(f.sends.length, 0);
  } finally {
    await f.runtime.close();
  }
});

test('the startup repair keeps #81 rules: conflicts, later deletions and observed chats are left as they are', async () => {
  const outcome = async (directory: string) => {
    const runtime = offline(directory);
    try {
      return {
        chat: (await chat({ runtime }, lid)).data,
        events: repairEvents(
          (await runtime.execute({ command: 'events', after: 0 })) as Event[],
        ),
      };
    } finally {
      await runtime.close();
    }
  };
  const counts = (changes: Record<string, number>) => ({
    kind: 'route-chats-repaired',
    data: {
      established: 0,
      conflicting: 0,
      deleted: 0,
      existing: 0,
      ...changes,
    },
  });
  // The pair is conflicting now: nothing is established.
  const conflict = await ackedBefore81(undefined, (f) =>
    f.emit('lid-mapping.update', { pn: otherPn, lid }),
  );
  assert.deepEqual(await outcome(conflict.directory), {
    chat: null,
    events: [
      {
        kind: 'route-chat-not-established',
        data: { key: 'k', jid: lid, reason: 'conflicting-identities' },
      },
      counts({ conflicting: 1 }),
    ],
  });
  // A deletion recorded after the acknowledgment is not undone.
  const deleted = await ackedBefore81(undefined, (f) =>
    f.emit('chats.delete', [lid]),
  );
  assert.deepEqual(await outcome(deleted.directory), {
    chat: null,
    events: [counts({ deleted: 1 })],
  });
  // An own-message upsert can carry the first ack without its status in the
  // journal: a deletion after the send stays final even when a later receipt is recorded.
  const upserted = await ackedBefore81(
    undefined,
    (f, messageId) => {
      f.emit('chats.delete', [lid]);
      ack(f, messageId, proto.WebMessageInfo.Status.READ);
    },
    (f, messageId) =>
      f.emit('messages.upsert', {
        type: 'append',
        messages: [
          {
            key: { remoteJid: lid, id: messageId, fromMe: true },
            message: { conversation: 'Fictional route test' },
            messageTimestamp: 1700000050,
            status: proto.WebMessageInfo.Status.SERVER_ACK,
          },
        ],
      }),
  );
  assert.deepEqual(await outcome(upserted.directory), {
    chat: null,
    events: [counts({ deleted: 1 })],
  });
  // A deletion before the send did not stop the live hook either.
  const earlier = await ackedBefore81((f) => f.emit('chats.delete', [lid]));
  const reestablished = await outcome(earlier.directory);
  assert.equal(
    reestablished.chat?.existence?.messageId,
    earlier.sent.messageId,
  );
  assert.deepEqual(reestablished.events.at(-1), counts({ established: 1 }));
  // An SDK-observed LID chat keeps its row and gains no existence.
  const observed = await ackedBefore81((f) =>
    f.emit('chats.upsert', [{ id: lid, archived: true, unreadCount: 0 }]),
  );
  const before = new Store(observed.directory);
  const row = before.db.prepare('SELECT * FROM chats WHERE jid=?').get(lid);
  before.close();
  const kept = await outcome(observed.directory);
  assert.equal(kept.chat?.existence, undefined);
  assert.equal(kept.chat?.archived, true);
  assert.deepEqual(kept.events, [counts({ existing: 1 })]);
  const after = new Store(observed.directory);
  assert.deepEqual(
    after.db.prepare('SELECT * FROM chats WHERE jid=?').get(lid),
    row,
  );
  after.close();
});

test('without a recorded acknowledgment the startup repair dates existence at the repair and yields to any deletion', async () => {
  const forget = (directory: string) => {
    const store = new Store(directory);
    store.db
      .prepare(
        "DELETE FROM events WHERE kind IN ('messages.update','operation-attempt')",
      )
      .run();
    store.close();
  };
  const unrecorded = await ackedBefore81();
  forget(unrecorded.directory);
  const start = Date.now();
  let runtime = offline(unrecorded.directory);
  try {
    const { data } = await chat({ runtime }, lid);
    const establishedAt = data!.existence!.establishedAt as number;
    assert.ok(establishedAt >= start && establishedAt <= Date.now());
  } finally {
    await runtime.close();
  }
  // Without the acknowledgment's place in the journal, any deletion may have followed it.
  const deleted = await ackedBefore81((f) => f.emit('chats.delete', [lid]));
  forget(deleted.directory);
  runtime = offline(deleted.directory);
  try {
    assert.equal((await chat({ runtime }, lid)).data, null);
  } finally {
    await runtime.close();
  }
});

test('an interrupted route-chat repair leaves nothing applied, does not block startup and runs again whole', async () => {
  const { directory } = await ackedBefore81();
  const prototype = Store.prototype as unknown as {
    establishRouteChat: (this: Store, ...args: unknown[]) => unknown;
  };
  const hook = prototype.establishRouteChat;
  const snapshot = () => {
    const store = new Store(directory);
    try {
      return JSON.stringify(
        [
          'SELECT * FROM chats ORDER BY jid',
          'SELECT * FROM requests ORDER BY key',
          'SELECT * FROM values_store ORDER BY category,id',
          "SELECT kind,json FROM events WHERE kind LIKE 'route-chat%' AND kind<>'route-chats-repair-failed' ORDER BY sequence",
        ].map((sql) => store.db.prepare(sql).all()),
      );
    } finally {
      store.close();
    }
  };
  const before = snapshot();
  prototype.establishRouteChat = function (...args) {
    hook.apply(this, args);
    throw new Error('fictional crash');
  };
  let runtime = offline(directory);
  try {
    assert.deepEqual(
      repairEvents(
        (await runtime.execute({ command: 'events', after: 0 })) as Event[],
      ),
      [{ kind: 'route-chats-repair-failed', data: {} }],
    );
    assert.equal((await chat({ runtime }, lid)).data, null);
  } finally {
    prototype.establishRouteChat = hook;
    await runtime.close();
  }
  // Only the failure event was added; the next start applies it whole.
  assert.equal(snapshot(), before);
  runtime = offline(directory);
  try {
    assert.ok((await chat({ runtime }, lid)).data?.existence);
  } finally {
    await runtime.close();
  }
});

test('decision: a proven-route send tells the account’s other devices the PN, as WhatsApp Web does', async () => {
  const attributes = (f: ReturnType<typeof fixture>) =>
    f.sends.map(([, , config]) => config?.additionalAttributes);
  // A proven route carries the exact PN the operator named (files and cards:
  // 'new PN text/file/card sends...'), and a replay sends nothing again.
  const proven = fixture();
  try {
    const sent = await proven.runtime.execute(command);
    assert.deepEqual(await proven.runtime.execute(command), sent);
    assert.equal(proven.sends[0]?.[0], lid);
    assert.deepEqual(attributes(proven), [{ peer_recipient_pn: pn }]);
  } finally {
    await proven.runtime.close();
  }
  // An unproven route stays on the PN without the attribute; so does a
  // conflicting pair, which leaves the route unproven.
  const unproven = fixture();
  unproven.response({ list: [] });
  try {
    await unproven.runtime.execute(command);
    assert.equal(unproven.sends[0]?.[0], pn);
    assert.deepEqual(attributes(unproven), [undefined]);
  } finally {
    await unproven.runtime.close();
  }
  const conflict = fixture();
  conflict.emit('lid-mapping.update', { pn: otherPn, lid });
  try {
    const sent = (await conflict.runtime.execute(command)) as RequestRecord;
    assert.equal(
      sent.route?.status === 'unproven' && sent.route.reason,
      'conflicting-identities',
    );
    assert.deepEqual(attributes(conflict), [undefined]);
  } finally {
    await conflict.runtime.close();
  }
  // A direct send to an observed LID or to a group names no PN, even when the
  // pair is known.
  for (const jid of [lid, group]) {
    const directory = temporary();
    const seed = new Store(directory);
    seed.observeChat({ id: jid });
    seed.observeMapping(pn, lid, 'baileys.key-store', null);
    seed.close();
    const f = fixture({ directory });
    try {
      await f.runtime.execute({ ...command, jid });
      assert.equal(f.sends[0]?.[0], jid);
      assert.deepEqual(attributes(f), [undefined]);
      assert.equal(f.queries(), 0);
    } finally {
      await f.runtime.close();
    }
  }
});
