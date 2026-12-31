import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Curve, hmacSign, initAuthCreds, proto } from 'baileys';
import type { AuthenticationCreds, BinaryNode, WASocket } from 'baileys';
import { sqliteAuth } from '../src/auth.js';
import { commandOf } from '../src/cli-command.js';
import { dispatchRequest } from '../src/dispatch.js';
import { object } from '../src/protocol.js';
import { Relink } from '../src/relink.js';
import { formatResponse } from '../src/response.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { ManualClock } from './fixtures/clock.js';
import { eventually, stored, tempDir } from './helpers.js';
import { offlineSdk } from './sdk-shapes/harness.js';

const phone = '12025550199';
const other = '12025550198';
const ana = '12025550101@s.whatsapp.net';
const old = Buffer.from('FICTIONAL_OLD_ACCOUNT');
const fresh = Buffer.from('FICTIONAL_NEW_ACCOUNT');
const T = 1_700_000_000;

const message = (id: string, messageTimestamp: number) => ({
  key: { remoteJid: ana, id, fromMe: false },
  messageTimestamp,
  message: { conversation: id },
});
const loggedOut: BinaryNode = { tag: 'failure', attrs: { reason: '401' } };

/** An account with a conversation, which the phone linked before. */
function seed(directory: string): void {
  stored(directory, (store) => {
    store.set('auth', 'creds', {
      ...initAuthCreds(),
      me: { id: `${phone}:1@s.whatsapp.net` },
      account: { details: old },
    });
    store.set('session', 'fictional', Buffer.from('OLD_SESSION'));
    store.set('app-state-sync-version', 'regular_low', { version: 3 });
    store.set('message-secret', 'fictional', { secret: 'KEPT' });
    store.observeChat({
      id: ana,
      archived: false,
      unreadCount: 0,
      conversationTimestamp: T,
    });
    store.observeMessage(message('BEFORE', T), false);
    // Pinned once, and then unpinned.
    store.chatPins.history(ana, T);
    store.chatPins.changed(ana, false, 5, (T + 50) * 1000);
  });
}

function fixture(t: TestContext) {
  const directory = tempDir(t, 'relink-');
  seed(directory);
  const clock = new ManualClock();
  type Socket = {
    ev: EventEmitter;
    ws: EventEmitter & { isClosed: boolean };
    creds: AuthenticationCreds;
    sent: BinaryNode[];
    end: (error?: Error) => Promise<void>;
  };
  const sockets: Socket[] = [];
  const patches: unknown[] = [];
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      assert.ok(
        sockets.every(({ ws }) => ws.isClosed),
        'one connection at a time',
      );
      const ev = new EventEmitter();
      const ws = Object.assign(new EventEmitter(), { isClosed: false });
      const sent: BinaryNode[] = [];
      const end = async (error?: Error) => {
        if (ws.isClosed) return;
        ws.isClosed = true;
        ws.emit('close');
        ev.emit('connection.update', {
          connection: 'close',
          lastDisconnect: { error, date: new Date() },
        });
      };
      sockets.push({
        ev,
        ws,
        end,
        sent,
        creds: config.auth!.creds as AuthenticationCreds,
      });
      return {
        ev,
        ws,
        end,
        fetchPrivacySettings: async () => ({}),
        requestPairingCode: async () => 'ABCD1234',
        resyncAppState: async () => undefined,
        appPatches: async (all: unknown[]) => void patches.push(all),
        sendNode: async (node: BinaryNode) => void sent.push(node),
      } as unknown as WASocket;
    },
    clock,
  );
  t.after(() => runtime.close());
  const ask = async (command: object) => {
    const { response } = await dispatchRequest(
      runtime,
      JSON.stringify({ id: 'fictional', ...command }),
      { streamUntil: new AbortController().signal },
    );
    return response as Record<string, unknown> & {
      data?: Record<string, unknown>;
    };
  };
  const latest = () => sockets.at(-1)!;
  const closed = (statusCode: number) =>
    latest().end(Object.assign(new Error('End'), { output: { statusCode } }));
  runtime.start();
  return {
    ask,
    clock,
    closed,
    directory,
    latest,
    patches,
    runtime,
    sockets,
    /** WhatsApp says that the phone took this device out. */
    out: async () => {
      latest().ws.emit('CB:failure', loggedOut);
      await closed(401);
    },
    qr: () => latest().ev.emit('connection.update', { qr: 'FICTIONAL_QR' }),
    /** The phone with this number reads the QR. */
    reads: (id: string) => {
      latest().ws.emit('CB:iq,,pair-success', {
        tag: 'iq',
        attrs: { id: 'pairing-1' },
      });
      latest().ev.emit('creds.update', {
        me: { id },
        account: { details: fresh },
      });
    },
    relink: async () => (await ask({ command: 'status' })).data?.relink,
    /** What is in the database, from the runtime's own connection. */
    creds: async () => (await ask({ command: 'status' })).data?.accountJid,
  };
}

test('the same number links the account again, with its chats and without its old keys', async (t) => {
  const f = fixture(t);
  f.latest().ev.emit('connection.update', { connection: 'open' });
  await f.closed(428);
  // Without a connection it waits, and must not go with the new link.
  const queued = await f.ask({
    command: 'archive',
    jid: ana,
    key: 'waits',
    value: true,
    queued: true,
  });
  assert.equal(object(object(queued.data?.request).queue).status, 'queued');
  await f.ask({ command: 'reconnect' });
  await f.out();
  assert.deepEqual(await f.relink(), { state: 'available', ended: null });

  assert.deepEqual((await f.ask({ command: 'relink', phone })).data, {
    relink: { state: 'waiting' },
  });
  const pairing = f.latest();
  assert.equal(pairing.creds.me, undefined, 'the QR is of a new device');
  f.qr();
  const image = await f.ask({ command: 'pair-qr', inline: true });
  assert.equal(typeof image.data?.png, 'string');
  assert.equal(await f.creds(), `${phone}:1@s.whatsapp.net`);
  assert.equal(
    (await f.ask({ command: 'pair-code', phone: other })).code,
    'ACCOUNT_MISMATCH',
  );
  assert.equal(
    (await f.ask({ command: 'pair-code', phone })).data?.code,
    'ABCD1234',
  );
  // A code that waits has the number, and is not a link.
  pairing.ev.emit('creds.update', {
    me: { id: `${phone}@s.whatsapp.net`, name: '~' },
    pairingCode: 'ABCD1234',
  });
  assert.equal(await f.creds(), `${phone}:1@s.whatsapp.net`);
  for (const command of ['reconnect', 'unlink'])
    assert.equal(
      object((await f.ask({ command, phone })).details).reason,
      'relink-active',
    );

  f.reads(`${phone}:2@s.whatsapp.net`);
  assert.deepEqual(await f.relink(), { state: 'linking' });
  assert.equal(await f.creds(), `${phone}:2@s.whatsapp.net`);
  assert.equal(pairing.sent.length, 0);
  assert.deepEqual(
    (await f.ask({ command: 'relink', phone, cancel: true })).data,
    { cancelled: false, relink: { state: 'linking' } },
  );
  await f.closed(515);
  await eventually(() => f.latest() !== pairing);
  assert.equal(f.latest().creds.me?.id, `${phone}:2@s.whatsapp.net`);
  f.latest().ev.emit('connection.update', {
    connection: 'open',
    receivedPendingNotifications: true,
  });
  assert.equal(await f.relink(), null);
  const messages = await f.ask({ command: 'messages', jid: ana });
  assert.deepEqual(
    (messages.data as unknown as { id: string }[]).map(({ id }) => id),
    ['BEFORE'],
  );
  const request = await f.ask({ command: 'request', key: 'waits' });
  assert.deepEqual(request.data?.queue, {
    status: 'stopped',
    attempts: 0,
    reason: 'account-relinked',
  });
  assert.deepEqual(f.patches, []);
  // Nor is it tried by the next run.
  assert.deepEqual(
    (await f.ask({ command: 'chat', jid: ana })).data?.pending ?? {},
    {},
  );
  await f.runtime.close();
  stored(f.directory, (store) => {
    assert.equal(store.get('session', 'fictional'), undefined);
    assert.deepEqual(store.ids('app-state-sync-version'), []);
    assert.deepEqual(store.get('message-secret', 'fictional'), {
      secret: 'KEPT',
    });
  });
});

test('another number, or none, is refused before it is linked, and changes nothing', async (t) => {
  for (const id of [`${other}:3@s.whatsapp.net`, '200000000000100:3@lid']) {
    const f = fixture(t);
    await f.out();
    await f.ask({ command: 'relink', phone });
    f.qr();
    const pairing = f.latest();
    f.reads(id);
    assert.deepEqual(
      pairing.sent.map(({ attrs }) => [attrs.type, attrs.id]),
      [['error', 'pairing-1']],
    );
    await eventually(async () => object(await f.relink()).state !== 'waiting');
    assert.deepEqual(await f.relink(), {
      state: 'available',
      ended: 'other-number',
    });
    assert.equal(await f.creds(), `${phone}:1@s.whatsapp.net`);
    assert.equal(f.sockets.length, 2);
    // And it can be tried again.
    await f.ask({ command: 'relink', phone });
    f.qr();
    f.reads(`${phone}:2@s.whatsapp.net`);
    assert.equal(await f.creds(), `${phone}:2@s.whatsapp.net`);
    await f.runtime.close();
    stored(f.directory, (store) =>
      assert.doesNotMatch(
        JSON.stringify(store.db.prepare('SELECT * FROM values_store').all()) +
          JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
        new RegExp(`${other}|200000000000100`),
      ),
    );
  }
});

test('only the word of WhatsApp to this connection lets the account be linked again', async (t) => {
  const f = fixture(t);
  const refused = async () => {
    const answer = await f.ask({ command: 'relink', phone });
    assert.equal(object(answer.details).reason, 'not-logged-out');
    assert.equal(await f.relink(), null);
  };
  await refused();
  // What a proxy that answers HTTP 401 looks like.
  await f.closed(401);
  await refused();
  for (const code of [403, 440, 500, 411]) {
    await f.ask({ command: 'reconnect' });
    await f.closed(code);
    await refused();
  }
  assert.equal(
    (await f.ask({ command: 'relink', phone: other })).code,
    'ACCOUNT_MISMATCH',
  );
  await f.ask({ command: 'reconnect' });
  await f.out();
  assert.equal(object(await f.relink()).state, 'available');
  // The last connection says it, and not one before.
  await f.ask({ command: 'reconnect' });
  await f.closed(401);
  await refused();
  await f.ask({ command: 'reconnect' });
  f.latest().ws.emit('CB:stream:error', {
    tag: 'stream:error',
    attrs: { code: '401' },
    content: [{ tag: 'conflict', attrs: { type: 'device_removed' } }],
  });
  await f.closed(401);
  assert.equal(object(await f.relink()).state, 'available');
});

test('given up, or without WhatsApp, the account stays as it was', async (t) => {
  const f = fixture(t);
  await f.out();
  await f.ask({ command: 'relink', phone });
  f.qr();
  // The last QR ended: another connection brings the next ones.
  const first = f.latest();
  await f.closed(408);
  const next = async () => {
    const before = f.latest();
    await eventually(() => {
      const task = f.clock.tasks.findLast(
        ({ cancelled, delay }) => !cancelled && delay <= 30_000,
      );
      if (task && !task.cancelled) {
        task.cancelled = true;
        task.callback();
      }
      return f.latest() !== before;
    });
  };
  await next();
  assert.notEqual(f.latest().creds.noiseKey, first.creds.noiseKey);
  assert.deepEqual(await f.relink(), { state: 'waiting' });
  await f.closed(408);
  assert.deepEqual(await f.relink(), { state: 'offline' });
  await next();
  f.qr();
  assert.deepEqual(await f.relink(), { state: 'waiting' });
  assert.deepEqual(
    (await f.ask({ command: 'relink', phone, cancel: true })).data,
    { cancelled: true, relink: { state: 'available', ended: null } },
  );
  assert.equal(
    (await f.ask({ command: 'pair-qr' })).code,
    'PRECONDITION_FAILED',
  );
  // What comes late from a connection that was given up is nobody's.
  f.reads(`${phone}:2@s.whatsapp.net`);
  assert.equal(await f.creds(), `${phone}:1@s.whatsapp.net`);
  // WhatsApp refuses this version of the client.
  await f.ask({ command: 'relink', phone });
  await f.closed(405);
  await eventually(async () => object(await f.relink()).ended);
  assert.deepEqual(await f.relink(), {
    state: 'available',
    ended: 'client-version-rejected',
  });
  // Nobody looks at the QR any more.
  await f.ask({ command: 'relink', phone });
  f.qr();
  f.clock.time += 4 * 60_000;
  await f.ask({ command: 'pair-qr', inline: true });
  f.clock.time += 4 * 60_000;
  await f.closed(408);
  assert.deepEqual(await f.relink(), { state: 'waiting' });
  await next();
  f.qr();
  f.clock.time += 2 * 60_000;
  await f.closed(408);
  await eventually(async () => object(await f.relink()).ended);
  assert.equal(object(await f.relink()).ended, 'unattended');
  // The runtime ends in the middle.
  await f.ask({ command: 'relink', phone });
  f.qr();
  await f.runtime.close();
  stored(f.directory, (store) => {
    assert.equal(
      store.get<AuthenticationCreds>('auth', 'creds')?.me?.id,
      `${phone}:1@s.whatsapp.net`,
    );
    assert.ok(store.get('session', 'fictional'));
  });
});

test('status tells an agent of it only when the account is out', () => {
  const told = (relink: unknown) =>
    object(formatResponse('status', { ok: true, data: { relink } })).data;
  const available = { state: 'available', ended: null };
  assert.deepEqual(told(available), { relink: available });
  assert.deepEqual(told(null), {});
});

test('the command names the account, and is refused without its number', () => {
  const command = (values: Parameters<typeof commandOf>[2]) =>
    commandOf('relink', ['relink'], values);
  assert.deepEqual(command({ phone }), { command: 'relink', phone });
  assert.deepEqual(command({ phone, cancel: true }), {
    command: 'relink',
    phone,
    cancel: true,
  });
  assert.throws(() => command({}), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => command({ phone, jid: ana }), {
    code: 'INVALID_ARGUMENT',
  });
});

test('the credentials change whole, or not at all', (t) => {
  const directory = tempDir(t, 'relink-');
  seed(directory);
  const store = new Store(directory);
  t.after(() => store.close());
  const auth = sqliteAuth(store);
  const next = {
    ...initAuthCreds(),
    me: { id: `${phone}:2@s.whatsapp.net` },
  };
  assert.throws(
    () =>
      auth.replace(next, () => {
        store.event('relinked', {});
        throw new Error('FULL_DISK');
      }),
    /FULL_DISK/,
  );
  const durable = () => store.get<AuthenticationCreds>('auth', 'creds')?.me?.id;
  assert.equal(auth.state.creds.me?.id, `${phone}:1@s.whatsapp.net`);
  assert.equal(durable(), `${phone}:1@s.whatsapp.net`);
  assert.ok(store.get('session', 'fictional'));
  assert.ok(auth.state.creds.account);

  auth.replace(next, () => undefined);
  assert.equal(auth.state.creds.me?.id, `${phone}:2@s.whatsapp.net`);
  assert.equal(durable(), `${phone}:2@s.whatsapp.net`);
  assert.equal(auth.state.creds.account, undefined);
  assert.equal(store.get('session', 'fictional'), undefined);
});

test('the history that comes again does not go over what is newer here', async (t) => {
  const f = fixture(t);
  await f.out();
  await f.ask({ command: 'relink', phone });
  f.qr();
  f.reads(`${phone}:2@s.whatsapp.net`);
  await f.closed(515);
  await eventually(() => f.sockets.length === 3);
  const { ev } = f.latest();
  ev.emit('connection.update', { connection: 'open' });
  const history = (chat: object, messages: object[] = []) =>
    ev.emit('messaging-history.set', {
      chats: [{ id: ana, ...chat }],
      contacts: [],
      messages,
    });
  const chat = async () => {
    const { data } = await f.ask({ command: 'chat', jid: ana });
    return [data?.unread, data?.archived, 'pinnedAt' in data!];
  };
  // Made before the newest message that is here.
  history(
    {
      conversationTimestamp: T - 100,
      unreadCount: 4,
      archived: true,
      pinned: T,
    },
    [message('OLDER', T - 100)],
  );
  assert.deepEqual(await chat(), [false, false, false]);
  // What the phone knows now does count.
  history({ conversationTimestamp: T + 100, unreadCount: 2, archived: true }, [
    message('MISSED', T + 100),
  ]);
  assert.deepEqual(await chat(), [true, true, false]);
  // Changed on the phone since, and then a late piece of the history.
  ev.emit('chats.update', [{ id: ana, unreadCount: 0, archived: false }]);
  history({ conversationTimestamp: T + 100, unreadCount: 2, archived: true });
  assert.deepEqual(await chat(), [false, false, false]);
  const { data } = await f.ask({ command: 'messages', jid: ana });
  assert.deepEqual(
    (data as unknown as { id: string }[]).map(({ id }) => id).sort(),
    ['BEFORE', 'MISSED', 'OLDER'],
  );
});

test('the pinned SDK tells the number before it answers, so a refusal links nothing', async () => {
  for (const [id, links] of [
    [`${phone}:2@s.whatsapp.net`, true],
    [`${other}:2@s.whatsapp.net`, false],
  ] as const) {
    const sdk = await offlineSdk();
    try {
      const answers = () =>
        sdk.sent.filter(({ attrs }) => attrs.id === 'pairing-1');
      let adoptedAfter = -1;
      const relink = new Relink({
        clock: new ManualClock(),
        isOut: () => true,
        number: () => phone,
        connect: () => sdk.sock,
        adopt: () => (adoptedAfter = answers().length),
        reopen: async () => undefined,
        changed: () => undefined,
      });
      relink.start();
      await sdk.receive(pairSuccess(sdk.creds, id));
      const [answer, ...more] = answers();
      assert.equal(more.length, 0);
      const [inside] = answer!.content as BinaryNode[];
      assert.deepEqual(
        [answer!.attrs.type, inside!.tag, adoptedAfter],
        links ? ['result', 'pair-device-sign', 0] : ['error', 'error', -1],
      );
    } finally {
      await sdk.close();
    }
  }
});

/** What WhatsApp sends once a phone read the QR, signed by a fictional phone. */
function pairSuccess(creds: AuthenticationCreds, jid: string): BinaryNode {
  const account = Curve.generateKeyPair();
  const details = proto.ADVDeviceIdentity.encode({
    rawId: 1,
    timestamp: T,
    keyIndex: 2,
  }).finish();
  const accountSignature = Curve.sign(
    account.private,
    Buffer.concat([
      Buffer.from([6, 0]),
      details,
      creds.signedIdentityKey.public,
    ]),
  );
  const signed = proto.ADVSignedDeviceIdentity.encode({
    details,
    accountSignatureKey: account.public,
    accountSignature,
  }).finish();
  const content = proto.ADVSignedDeviceIdentityHMAC.encode({
    details: signed,
    hmac: hmacSign(signed, Buffer.from(creds.advSecretKey, 'base64')),
  }).finish();
  return {
    tag: 'iq',
    attrs: { id: 'pairing-1', type: 'set', from: 's.whatsapp.net' },
    content: [
      {
        tag: 'pair-success',
        attrs: {},
        content: [
          { tag: 'device-identity', attrs: {}, content },
          { tag: 'device', attrs: { jid, lid: '200000000000100:2@lid' } },
          { tag: 'platform', attrs: { name: 'fictional' } },
        ],
      },
    ],
  };
}
