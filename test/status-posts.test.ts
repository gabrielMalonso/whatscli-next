import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { initAuthCreds, proto } from 'baileys';
import type {
  BinaryNode,
  UserFacingSocketConfig,
  WAMessage,
  WAMessageKey,
  WASocket,
} from 'baileys';
import { MessageSecretStore } from 'baileys/lib/Utils/message-secret-store.js';
import processMessage from 'baileys/lib/Utils/process-message.js';
import { pino } from 'pino';
import { join } from 'node:path';
import { object } from '../src/protocol.js';
import { Store } from '../src/store.js';
import { connected } from './fixtures/connected.js';
import { revocation, tempDir } from './helpers.js';
import { jids, offlineSdk, stanza } from './sdk-shapes/harness.js';

process.umask(0o077);
const status = 'status@broadcast';
const me = { id: '12025550100:7@s.whatsapp.net', lid: '200000000000100:7@lid' };
const pn = '12025550101@s.whatsapp.net';
const lid = '200000000000101@lid';
const at = 1700000000;
const {
  REVOKE,
  MESSAGE_EDIT,
  HISTORY_SYNC_NOTIFICATION,
  PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE,
} = proto.Message.ProtocolMessage.Type;

const message = (
  key: WAMessageKey,
  content: proto.IMessage | string,
  seconds = 0,
): WAMessage => ({
  key: { fromMe: false, ...key },
  messageTimestamp: at + seconds,
  message: proto.Message.fromObject(
    typeof content === 'string' ? { conversation: content } : content,
  ),
});
const post = (
  id: string,
  content: proto.IMessage | string = `FICTIONAL_STATUS_${id}`,
  key: Partial<WAMessageKey> = { participant: lid, participantAlt: pn },
) => message({ remoteJid: status, id, ...key }, content);
const chatText = (id: string, seconds = 0) =>
  message({ remoteJid: pn, id }, `Fictional text ${id}`, seconds);
const secret = { messageContextInfo: { messageSecret: Buffer.alloc(32, 2) } };
const picture: proto.IMessage = {
  imageMessage: {
    caption: 'FICTIONAL_STATUS_CAPTION',
    mediaKey: Buffer.alloc(32, 1),
    directPath: '/fictional',
    mimetype: 'image/jpeg',
  },
};

function live(t: TestContext, seed: (store: Store) => void = () => undefined) {
  const directory = tempDir(t, 'status-posts-');
  const store = new Store(directory);
  const creds = { ...initAuthCreds(), me };
  store.set('auth', 'creds', creds);
  seed(store);
  store.close();
  let config!: UserFacingSocketConfig;
  const cli = connected(directory, (_, given) => {
    config = given;
    return {};
  });
  t.after(cli.close);
  const secrets = new MessageSecretStore(config.auth.keys, () => me.id);
  return {
    ...cli,
    secrets,
    logger: () => config.logger!,
    /** What the SDK does with each message it receives, buffered together. */
    receive: async (
      messages: WAMessage[],
      type: 'notify' | 'append' = 'notify',
    ) => {
      cli.ev.buffer();
      for (const one of messages) {
        secrets.rememberMessages([one]);
        cli.ev.emit('messages.upsert', { type, messages: [one] });
        await processMessage(one, {
          ev: cli.ev,
          creds,
          logger: pino({ level: 'silent' }),
          shouldProcessHistoryMsg: false,
          messageSecretStore: secrets,
        } as unknown as Parameters<typeof processMessage>[1]);
      }
      cli.ev.flush();
      await secrets.flush();
    },
    ids: async (jid: string) =>
      (
        (await cli.runtime.execute({
          command: 'messages',
          jid,
          limit: 100,
          offset: 0,
        })) as { id: string }[]
      ).map(({ id }) => id),
    kinds: () =>
      rows(directory, 'SELECT kind FROM events ORDER BY sequence').map(
        ({ kind }) => String(kind),
      ),
  };
}

function rows(directory: string, sql: string) {
  const db = new DatabaseSync(join(directory, 'probe.sqlite'), {
    readOnly: true,
  });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

/** With what is in base64 beside it, as the bytes inside a message are stored. */
const opened = (row: string) =>
  [
    row,
    ...(row.match(/[A-Za-z0-9+/]{24,}/g) ?? []).map((bytes) =>
      Buffer.from(bytes, 'base64').toString('latin1'),
    ),
  ].join(' ');

/** What the phone sends to the account itself, with messages packed inside. */
const fromPhone = (
  id: string,
  protocolMessage: proto.Message.IProtocolMessage,
) =>
  message(
    { remoteJid: '12025550100@s.whatsapp.net', id, fromMe: true },
    { protocolMessage },
  );
const sentAgain = (id: string, ...messages: WAMessage[]) =>
  fromPhone(id, {
    type: PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE,
    peerDataOperationRequestResponseMessage: {
      // Without it, this is taken as the answer about a sticker.
      peerDataOperationRequestType:
        proto.Message.PeerDataOperationRequestType.PLACEHOLDER_MESSAGE_RESEND,
      stanzaId: `request-${id}`,
      peerDataOperationResult: messages.map((one) => ({
        placeholderMessageResendResponse: {
          webMessageInfoBytes: proto.WebMessageInfo.encode(
            proto.WebMessageInfo.fromObject(one),
          ).finish(),
        },
      })),
    },
  });

const contact = async (f: ReturnType<typeof live>) => {
  const { mapping, contacts } = object(
    await f.runtime.execute({ command: 'contact', jid: lid }),
  ) as { mapping: { status: string; pn: string }; contacts: unknown[] };
  return [mapping.status, mapping.pn, contacts.length];
};

/** Every row of the database that names the statuses or has the content of one. */
function traces(directory: string): string[] {
  return rows(directory, "SELECT name FROM sqlite_schema WHERE type='table'")
    .map(({ name }) => String(name))
    .flatMap((table) =>
      rows(directory, `SELECT * FROM "${table}"`)
        .map((row) => `${table} ${opened(JSON.stringify(row))}`)
        .filter((row) => /status@broadcast|fictional_status/i.test(row)),
    );
}

test('a status leaves nothing, and the chat messages beside it stay in order', async (t) => {
  const f = live(t);
  await f.receive([
    post('TEXT'),
    chatText('chat-1', 1),
    post('PICTURE', { ...picture, ...secret }),
    message(
      { remoteJid: pn, id: 'chat-secret' },
      { conversation: 'Fictional', ...secret },
      1,
    ),
    // Posted by the account on its phone.
    post('OWN', picture, { participant: me.lid, fromMe: true }),
    chatText('chat-2', 2),
    // Undecryptable, then what the phone sends for it.
    {
      ...post('LATE'),
      message: null,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    },
  ]);
  await f.receive([
    sentAgain('again-status', post('LATE'), chatText('chat-2b', 2)),
    sentAgain('again-chat', chatText('chat-2c', 2)),
    fromPhone('history', {
      type: HISTORY_SYNC_NOTIFICATION,
      historySyncNotification: {
        initialHistBootstrapInlinePayload: Buffer.from(
          'FICTIONAL_STATUS_IN_HISTORY',
        ),
      },
    }),
  ]);
  const reactionTo = { remoteJid: status, id: 'TEXT', participant: lid };
  await f.receive(
    [
      post('EDIT', {
        protocolMessage: {
          type: MESSAGE_EDIT,
          key: reactionTo,
          editedMessage: { conversation: 'FICTIONAL_STATUS_EDITED' },
        },
      }),
      post('REACTION', { reactionMessage: { key: reactionTo, text: '👍' } }),
      post('REVOKE', { protocolMessage: { type: REVOKE, key: reactionTo } }),
    ],
    'append',
  );
  // Together in one event, too.
  f.ev.emit('chats.upsert', [{ id: status }, { id: lid }]);
  f.ev.emit('chats.update', [
    { id: status, unreadCount: 1, messages: [{ message: post('MIXED') }] },
    { id: pn, name: 'Fictional name' },
  ]);
  f.ev.emit('messages.upsert', {
    type: 'notify',
    messages: [chatText('chat-3', 3), post('MIXED'), chatText('chat-4', 4)],
  });
  f.ev.emit('messages.delete', { keys: [post('MIXED').key] });
  f.ev.emit('messages.delete', { jid: status, all: true });
  f.ev.emit('chats.delete', [status]);

  assert.deepEqual(traces(f.directory), []);
  assert.deepEqual(await f.ids(pn), [
    'chat-4',
    'chat-3',
    'chat-2c',
    'chat-2b',
    'chat-2',
    'chat-secret',
    'chat-1',
  ]);
  assert.equal(
    rows(
      f.directory,
      "SELECT 1 FROM values_store WHERE id LIKE '%_chat-secret'",
    ).length,
    1,
  );
  // The answer of the phone with no status in it is stored as before.
  assert.deepEqual(
    rows(
      f.directory,
      "SELECT id FROM messages WHERE jid='12025550100@s.whatsapp.net'",
    ).map(({ id }) => id),
    ['again-chat'],
  );
  const chat = object(await f.runtime.execute({ command: 'chat', jid: pn }));
  assert.equal(chat.unread, true);
  assert.deepEqual(
    rows(f.directory, 'SELECT count(*) AS n FROM media_messages')[0]?.n,
    0,
  );
  // What had only statuses is not announced to who waits for a change.
  for (const kind of ['messages.delete', 'chats.delete', 'messages.update'])
    assert.ok(!f.kinds().includes(kind), kind);
});

test('history without its statuses keeps its chats, contacts and progress', async (t) => {
  const f = live(t);
  const last = post('HISTORY');
  f.ev.emit('messaging-history.set', {
    chats: [
      { id: status, messages: [{ message: last }] },
      { id: pn, unreadCount: 1, messages: [{ message: chatText('chat-1') }] },
    ],
    contacts: [{ id: pn, name: 'Fictional name' }],
    messages: [last, chatText('chat-1'), post('HISTORY-2', picture)],
    progress: 40,
    isLatest: false,
  });
  f.ev.emit('messaging-history.set', {
    chats: [{ id: status }],
    contacts: [],
    messages: [last],
    progress: 100,
  });
  assert.deepEqual(traces(f.directory), []);
  assert.deepEqual(await f.ids(pn), ['chat-1']);
  assert.deepEqual(
    rows(f.directory, "SELECT json FROM events WHERE kind='history-chunk'").map(
      ({ json }) => {
        const chunk = object(JSON.parse(String(json)));
        return [chunk.chats, chunk.messages, chunk.progress];
      },
    ),
    [
      [1, 1, 40],
      [0, 0, 100],
    ],
  );
  // Only the statuses said it.
  assert.deepEqual(await contact(f), ['known', pn, 1]);
});

test('a status still shows which number is which LID, and who its author is', async (t) => {
  const f = live(t);
  await f.receive([post('TEXT')]);
  // The SDK tells the name apart, with every message.
  f.ev.emit('contacts.update', [{ id: lid, notify: 'Ana Fictícia' }]);
  assert.deepEqual(await contact(f), ['known', pn, 1]);
});

test('receipts of a status and the count of its failures stay as they were', async (t) => {
  const f = live(t);
  const key = { remoteJid: status, id: 'OWN', fromMe: true, participant: pn };
  const receipts = [{ key, receipt: { userJid: pn, readTimestamp: at } }];
  f.ev.emit('message-receipt.update', receipts);
  f.logger().error({ key: post('TEXT').key }, 'failed to decrypt message');
  await new Promise<void>((resolve) => setImmediate(resolve));
  await f.receive([
    {
      ...post('TEXT'),
      message: null,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    },
  ]);
  const [issue] = f.runtime.snapshot().activeIssues;
  assert.equal(issue?.code, 'decryption-or-integrity-failure');
  assert.deepEqual(issue.last24h, {
    count: 1,
    conversations: 0,
    status: 1,
    other: 0,
    unknown: 0,
  });
  // The receipt is in the journal, as before, and nowhere else.
  const [receipt, ...more] = traces(f.directory);
  assert.match(receipt ?? '', /^events .*participant-receipts/);
  assert.deepEqual(more, []);
});

test('other broadcasts, a status of a group and a reply to a status are chats', async (t) => {
  const f = live(t);
  const list = '1700000000@broadcast';
  const newsletter = '120363000000000002@newsletter';
  const group = '120363000000000001@g.us';
  await f.receive([
    message({ remoteJid: list, id: 'list', fromMe: true }, 'To a list'),
    message({ remoteJid: newsletter, id: 'channel' }, 'In a channel'),
    message(
      { remoteJid: group, id: 'group', participant: lid },
      { groupStatusMessageV2: { message: { conversation: 'In a group' } } },
    ),
    message(
      { remoteJid: pn, id: 'reply' },
      {
        extendedTextMessage: {
          text: 'Fictional reply',
          contextInfo: {
            stanzaId: 'OWN',
            remoteJid: status,
            participant: '12025550100@s.whatsapp.net',
            quotedMessage: { conversation: 'My fictional post' },
          },
        },
      },
    ),
  ]);
  for (const [jid, id] of [
    [list, 'list'],
    [newsletter, 'channel'],
    [group, 'group'],
  ] as const)
    assert.deepEqual(await f.ids(jid), [id]);
  // The quote is part of the reply: the end of the status does not hide it.
  f.ev.emit('messages.delete', {
    keys: [{ remoteJid: status, id: 'OWN', fromMe: true }],
  });
  const [reply] = (await f.runtime.execute({
    command: 'messages',
    jid: pn,
    limit: 1,
    offset: 0,
  })) as { quote: unknown }[];
  assert.match(JSON.stringify(reply?.quote), /My fictional post/);
});

test('the statuses an older build stored stay as they are', async (t) => {
  const f = live(t, (store) => {
    store.observeChat({ id: status, unreadCount: 2 });
    store.observeMessage(post('OLD'));
  });
  const before = traces(f.directory);
  const { update } = revocation(post('OLD').key);
  f.ev.emit('messages.update', [update]);
  f.ev.emit('messages.upsert', { type: 'append', messages: [post('OLD')] });
  f.ev.emit('messages.delete', { keys: [post('OLD').key] });
  f.ev.emit('chats.delete', [status]);
  assert.deepEqual(traces(f.directory), before);
  assert.deepEqual(await f.ids(status), ['OLD']);
});

test(
  'WhatsApp gets the same answers for a status as from the SDK alone',
  { timeout: 30_000 },
  async (t) => {
    /** What the SDK sends back for each stanza, with or without the runtime listening. */
    const answers = async (listening: boolean): Promise<unknown[]> => {
      const sdk = await offlineSdk();
      const f = listening
        ? connected(tempDir(t, 'status-answers-'), () => ({
            ev: sdk.sock.ev,
            ws: {
              isClosed: true,
              on: sdk.sock.ws.on.bind(sdk.sock.ws),
            } as unknown as WASocket['ws'],
            end: async () => {
              sdk.sock.ev.emit('connection.update', { connection: 'close' });
            },
          }))
        : undefined;
      try {
        const ana = await sdk.device(jids.meDeviceLid);
        const from = async (
          id: string,
          attrs: Record<string, string>,
          tag = 'message',
        ): Promise<BinaryNode> => ({
          ...(await stanza(
            ana,
            jids.meDeviceLid,
            { id, addressing_mode: 'lid', notify: 'Ana Fictícia', ...attrs },
            { conversation: `Fictional ${id}` },
          )),
          tag,
        });
        const author = { participant: jids.anaLid, participant_pn: jids.anaPn };
        const posted = { from: status, ...author };
        const broken = await from('BROKEN', posted, 'status');
        (broken.content as BinaryNode[])[0]!.content = Buffer.from('damaged');
        for (const node of [
          await from('LIVE', posted, 'status'),
          await from('OFFLINE', { ...posted, offline: '1' }, 'status'),
          broken,
          await from('CHAT', {
            from: jids.anaLid,
            sender_pn: jids.anaPn,
            offline: '1',
          }),
        ])
          await sdk.receive(node);
        if (f) {
          assert.deepEqual(traces(f.directory), []);
          assert.equal(
            rows(f.directory, "SELECT 1 FROM messages WHERE id='CHAT'").length,
            1,
          );
        }
        return sdk.sent
          .filter(({ tag }) => tag === 'receipt' || tag === 'ack')
          .map(({ tag, attrs }) => ({ tag, ...attrs }));
      } finally {
        // Its waits are on the mocked clock too.
        if (f) await sdk.run(f.close);
        await sdk.close();
      }
    };
    const alone = await answers(false);
    assert.deepEqual(await answers(true), alone);
    const answered = JSON.stringify(alone);
    assert.match(answered, /"tag":"receipt"[^}]*"class":"status"/);
    for (const id of ['LIVE', 'OFFLINE', 'BROKEN', 'CHAT'])
      assert.ok(answered.includes(`"id":"${id}"`), id);
  },
);
