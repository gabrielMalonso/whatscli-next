import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  chatModificationToAppPatch,
  generateWAMessage,
  getChatAppStateAction,
  initAuthCreds,
  makeEventBuffer,
} from 'baileys';
import type { AuthenticationCreds, WAMessage, WASocket } from 'baileys';
import processMessage from 'baileys/lib/Utils/process-message.js';
import { pino } from 'pino';
import { createRuntime } from '../src/runtime.js';
import { object } from '../src/protocol.js';
import { formatResponse } from '../src/response.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';

process.umask(0o077);
const group = '120363000000000001@g.us';
const member = '12025550101@s.whatsapp.net';
const me = '12025550199:1@s.whatsapp.net';
const logger = pino({ level: 'silent' });

function creds(unarchiveChats: boolean): AuthenticationCreds {
  const initial = initAuthCreds();
  initial.me = { id: me, name: 'Fictional owner' };
  initial.accountSettings.unarchiveChats = unarchiveChats;
  return initial;
}

function fixture(unarchiveChats: boolean) {
  const directory = mkdtempSync(join(tmpdir(), 'effective-archive-'));
  const seed = new Store(directory);
  seed.set('auth', 'creds', creds(unarchiveChats));
  seed.observeChat({ id: group, archived: false, unreadCount: 0 });
  seed.observeMessage({
    key: {
      remoteJid: group,
      id: 'fictional-in-001',
      fromMe: false,
      participant: member,
    },
    messageTimestamp: 1700000000,
    message: { conversation: 'Fictional question' },
  });
  seed.close();
  const ev = makeEventBuffer(logger);
  let version = 0;
  let socketCreds: AuthenticationCreds | undefined;
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      socketCreds = config.auth!.creds;
      return {
        ev,
        ws: { isClosed: true },
        chatModify: async (
          ...[mod, target, options]: Parameters<WASocket['chatModify']>
        ) => {
          version++;
          ev.emit('app-state.update', {
            kind: 'patch-response',
            collection: 'regular_low',
            version,
            requestId: options!.requestId!,
            status: 'version-matched',
            serverVersion: version,
          });
          const patch = chatModificationToAppPatch(mod, target);
          const echo = getChatAppStateAction(
            { index: patch.index, syncAction: { value: patch.syncAction } },
            {
              source: 'local-echo',
              collection: 'regular_low',
              version,
              requestId: options!.requestId!,
            },
          );
          if (echo) ev.emit('app-state.update', echo);
        },
        sendMessage: async (
          ...[destination, content, config]: Parameters<WASocket['sendMessage']>
        ) =>
          generateWAMessage(destination, content as { text: string }, {
            userJid: me,
            ...config,
            upload: async () => {
              throw new Error('No real uploads');
            },
          }),
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  const chat = async () =>
    object(await runtime.execute({ command: 'chat', jid: group }));
  const queue = async (
    filters: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]> =>
    (
      (await runtime.execute({
        command: 'chats',
        limit: 100,
        offset: 0,
        ...filters,
      } as never)) as unknown[]
    ).map(object);
  return {
    directory,
    runtime,
    ev,
    chat,
    queue,
    creds: () => socketCreds!,
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
}

const archive = (key: string, value = true) =>
  ({ command: 'archive', jid: group, value, key }) as const;

test('an accepted CLI archive is the answer in chat, chats filters and feedback, and survives restart', async () => {
  const f = fixture(true);
  try {
    const result = object(await f.runtime.execute(archive('fictional-arch')));
    assert.deepEqual(result.feedback, {
      serverResponse: 'version-matched',
      stateObservation: 'accepted',
    });
    const chat = await f.chat();
    assert.equal(chat.archived, true);
    assert.deepEqual(chat.pending, {});
    const basis = object(chat.archivedBasis);
    assert.deepEqual(basis, {
      source: 'server-accepted',
      key: 'fictional-arch',
      serverVersion: 1,
      at: basis.at,
    });
    // The local echo stays inspectable evidence of the same intent.
    assert.equal(object(object(chat.sdkReported).archived).value, true);
    const compact = object(
      formatResponse('chat', { ok: true, data: chat }).data,
    );
    assert.deepEqual(compact.archivedBasis, basis);
    assert.equal('pending' in compact, false);

    const archived = await f.queue({ archived: true });
    assert.deepEqual(
      archived.map((row) => [row.jid, row.matchedBy]),
      [[group, { archived: 'server-accepted' }]],
    );
    assert.deepEqual(await f.queue({ archived: 'not-true' }), []);
    assert.deepEqual(await f.queue({ archived: 'unknown' }), []);
    // Observed-only stays strictly observed: no SDK observation exists now.
    assert.deepEqual(await f.queue({ archived: true, observedOnly: true }), []);
    assert.deepEqual(
      (await f.queue({ archived: 'unknown', observedOnly: true })).map(
        (row) => [row.jid, row.archived, 'matchedBy' in row],
      ),
      [[group, true, false]],
    );
    const events = (
      (await f.runtime.execute({ command: 'events', after: 0 })) as unknown[]
    ).map(object);
    assert.ok(
      events.some(
        (event) =>
          event.kind === 'chat-archive-effective' &&
          object(event.data).source === 'server-accepted',
      ),
    );
  } finally {
    await f.close();
  }
  const offline = createRuntime({ dataDir: f.directory, connect: false });
  try {
    const chat = object(await offline.execute({ command: 'chat', jid: group }));
    assert.equal(chat.archived, true);
    assert.equal(object(chat.archivedBasis).source, 'server-accepted');
    assert.deepEqual(
      object(await offline.execute(archive('fictional-arch'))).feedback,
      { serverResponse: 'version-matched', stateObservation: 'accepted' },
    );
  } finally {
    await offline.close();
  }
});

test('an accepted CLI unarchive is in effect the same way', async () => {
  const f = fixture(false);
  try {
    f.ev.emit('chats.update', [{ id: group, archived: true }]);
    await f.runtime.execute(archive('fictional-unarch', false));
    const chat = await f.chat();
    assert.equal(chat.archived, false);
    assert.equal(object(chat.archivedBasis).source, 'server-accepted');
    assert.deepEqual(
      (await f.queue({ archived: 'not-true' })).map((row) => row.matchedBy),
      [{ archived: 'server-accepted' }],
    );
  } finally {
    await f.close();
  }
});

for (const unarchiveChats of [true, false]) {
  test(`a later CLI send ${unarchiveChats ? 'unarchives' : 'keeps archived'} an accepted archive at its server ack (unarchiveChats=${unarchiveChats})`, async () => {
    const f = fixture(unarchiveChats);
    try {
      await f.runtime.execute(archive('fictional-arch'));
      const sent = (await f.runtime.execute({
        command: 'send',
        key: 'fictional-send',
        jid: group,
        text: 'Fictional reply',
      })) as RequestRecord;
      assert.ok(sent.messageId);
      // SDK return alone is not evidence that the message reached a phone.
      assert.equal((await f.chat()).archived, true);
      f.ev.emit('messages.update', [
        {
          key: { remoteJid: group, id: sent.messageId, fromMe: true },
          update: { status: 2 },
        },
      ]);
      const chat = await f.chat();
      if (!unarchiveChats) {
        assert.equal(chat.archived, true);
        assert.equal(object(chat.archivedBasis).source, 'server-accepted');
        return;
      }
      assert.equal(chat.archived, false);
      const basis = object(chat.archivedBasis);
      assert.deepEqual(basis, {
        source: 'own-send',
        key: 'fictional-send',
        messageId: sent.messageId,
        at: basis.at,
      });
      assert.equal('archived' in object(chat.sdkReported ?? {}), false);
      assert.deepEqual(
        (await f.queue({ archived: 'not-true' })).map((row) => row.matchedBy),
        [{ archived: 'own-send' }],
      );
      assert.deepEqual(await f.queue({ archived: true }), []);
      // The archive command's own replay now reports the newer state.
      assert.deepEqual(
        object(await f.runtime.execute(archive('fictional-arch'))).feedback,
        { serverResponse: 'version-matched', stateObservation: 'superseded' },
      );
      // A later SDK observation (here, an archive from the phone) wins.
      f.ev.emit('chats.update', [{ id: group, archived: true }]);
      const observed = await f.chat();
      assert.equal(observed.archived, true);
      assert.equal('archivedBasis' in observed, false);
      assert.deepEqual(
        (await f.queue({ archived: true, observedOnly: true })).map(
          (row) => row.jid,
        ),
        [group],
      );
    } finally {
      await f.close();
    }
  });
}

for (const fromMe of [false, true]) {
  test(`a later ${fromMe ? 'phone-sent' : 'incoming'} message unarchives an accepted archive through the SDK observation`, async () => {
    const f = fixture(true);
    try {
      await f.runtime.execute(archive('fictional-arch'));
      const message: WAMessage = {
        key: {
          remoteJid: group,
          id: `fictional-later-${fromMe}`,
          fromMe,
          participant: fromMe ? me : member,
        },
        messageTimestamp: 1700000100,
        message: { conversation: 'Fictional later message' },
      };
      f.ev.buffer();
      f.ev.emit('messages.upsert', { type: 'notify', messages: [message] });
      await processMessage(message, {
        ev: f.ev,
        creds: f.creds(),
        logger,
        shouldProcessHistoryMsg: false,
      } as unknown as Parameters<typeof processMessage>[1]);
      f.ev.flush();
      const chat = await f.chat();
      assert.equal(chat.archived, false);
      assert.equal('archivedBasis' in chat, false);
      assert.deepEqual(
        (await f.queue({ archived: false, observedOnly: true })).map(
          (row) => row.jid,
        ),
        [group],
      );
    } finally {
      await f.close();
    }
  });
}

function storeFixture(unarchiveChats = true) {
  const directory = mkdtempSync(join(tmpdir(), 'effective-archive-store-'));
  const store = new Store(directory);
  store.set('auth', 'creds', creds(unarchiveChats));
  store.observeChat({ id: group, archived: false, unreadCount: 0 });
  const request = (
    key: string,
    operation: RequestRecord['operation'],
    messageId: string | null = null,
  ) => {
    store.saveRequest({
      key,
      operation,
      messageId,
      attempt: 'sdk-returned',
      acceptance: 'unknown',
      delivery: 'unknown',
      read: 'unknown',
      errorObserved: false,
    });
    store.invalidateChatState(key, operation);
  };
  const respond = (
    requestId: string,
    status: 'version-matched' | 'response-received',
  ) =>
    store.recordAppStateResponse({
      kind: 'patch-response',
      collection: 'regular_low',
      version: 4,
      requestId,
      ...(status === 'version-matched'
        ? { status, serverVersion: 4 }
        : { status }),
    });
  const ack = (messageId: string) =>
    store.receipt({ remoteJid: group, id: messageId, fromMe: true }, 2);
  return { store, request, respond, ack };
}

test('an unmatched server response leaves the archive intent pending as before', () => {
  const { store, request, respond } = storeFixture();
  try {
    request('arch', { kind: 'archive', jid: group, value: true });
    respond('arch', 'response-received');
    const chat = store.chatView(group)!;
    assert.equal(chat.archived, null);
    assert.deepEqual(chat.pending.archived, { key: 'arch', value: true });
    assert.equal('archivedBasis' in chat, false);
  } finally {
    store.close();
  }
});

test('an acknowledged CLI send retires a pending archive intent; its late acceptance cannot reapply it', () => {
  const { store, request, respond, ack } = storeFixture();
  try {
    request('arch', { kind: 'archive', jid: group, value: true });
    request(
      'send',
      { kind: 'send', jid: group, text: 'Fictional reply' },
      'fictional-out-001',
    );
    ack('fictional-out-001');
    respond('arch', 'version-matched');
    const chat = store.chatView(group)!;
    assert.equal(chat.archived, false);
    assert.deepEqual(chat.pending, {});
    assert.equal(chat.archivedBasis?.source, 'own-send');
    // The request record keeps the server evidence of the retired intent.
    assert.equal(
      store.request('arch')?.appStateResponse?.status,
      'version-matched',
    );
  } finally {
    store.close();
  }
});

test('a send acknowledged only after a later archive (or archive observation) does not reopen the chat', () => {
  // Acknowledgment can be the first delivery receipt, long after the send.
  const { store, request, respond, ack } = storeFixture();
  try {
    request(
      'send',
      { kind: 'send', jid: group, text: 'Fictional reply' },
      'fictional-out-001',
    );
    request('arch', { kind: 'archive', jid: group, value: true });
    respond('arch', 'version-matched');
    ack('fictional-out-001');
    let chat = store.chatView(group)!;
    assert.equal(chat.archived, true);
    assert.equal(chat.archivedBasis?.source, 'server-accepted');
    request(
      'send-2',
      { kind: 'send', jid: group, text: 'Fictional second reply' },
      'fictional-out-002',
    );
    // An archive from the phone, observed after the send and before its ack.
    store.observeChat({ id: group, archived: true });
    ack('fictional-out-002');
    chat = store.chatView(group)!;
    assert.equal(chat.archived, true);
    assert.equal('archivedBasis' in chat, false);
  } finally {
    store.close();
  }
});

test('a CLI send never creates a chat, replaces an observed false, or applies with keep-archived', () => {
  for (const unarchiveChats of [true, false]) {
    const { store, request, ack } = storeFixture(unarchiveChats);
    // Keep-archived only shows on a chat that starts archived.
    const archived = !unarchiveChats;
    try {
      store.observeChat({ id: group, archived });
      const other = '120363000000000002@g.us';
      request(
        'send-new',
        { kind: 'send', jid: other, text: 'Fictional first' },
        'fictional-out-new',
      );
      store.receipt(
        { remoteJid: other, id: 'fictional-out-new', fromMe: true },
        2,
      );
      assert.equal(store.chatView(other), null);
      assert.equal(store.archiveBasis(other), undefined);
      request(
        'send',
        { kind: 'send', jid: group, text: 'Fictional reply' },
        'fictional-out-001',
      );
      ack('fictional-out-001');
      const chat = store.chatView(group)!;
      assert.equal(chat.archived, archived);
      assert.equal('archivedBasis' in chat, false);
      // A never-observed chat stays unknown until something targets it.
      store.observeChat({ id: '120363000000000003@g.us' });
      assert.equal(store.chatView('120363000000000003@g.us')?.archived, null);
    } finally {
      store.close();
    }
  }
});

test('an observation captured before the accepted intent does not override it; a newer one does', () => {
  const { store, request, respond } = storeFixture();
  try {
    request('arch', { kind: 'archive', jid: group, value: true });
    respond('arch', 'version-matched');
    // Captured while no archive intent existed, applied after acceptance.
    store.observeChat({ id: group, archived: false }, 'update', {
      archived: null,
    });
    assert.equal(store.chatView(group)?.archived, true);
    assert.equal(store.archiveIntentKey(group), 'arch');
    store.observeChat({ id: group, archived: false }, 'update', {
      archived: 'arch',
    });
    const chat = store.chatView(group)!;
    assert.equal(chat.archived, false);
    assert.equal('archivedBasis' in chat, false);
    // A newer CLI intent replaces the accepted state until it resolves.
    respond('arch', 'version-matched');
    request('arch-2', { kind: 'archive', jid: group, value: true });
    assert.equal(store.chatView(group)?.archived, null);
    assert.equal(store.archiveBasis(group), undefined);
  } finally {
    store.close();
  }
});

test('a linked peer hint shows the same archive answer and basis', () => {
  const { store } = storeFixture();
  const pn = '12025550101@s.whatsapp.net';
  const lid = '123450001@lid';
  try {
    store.observeMapping(pn, lid, 'lid-mapping.update', 100);
    store.observeChat({ id: pn, archived: false });
    store.observeChat({ id: lid, archived: false });
    store.saveRequest({
      key: 'arch-lid',
      operation: { kind: 'archive', jid: lid, value: true },
      messageId: null,
      attempt: 'sdk-returned',
      acceptance: 'unknown',
      delivery: 'unknown',
      read: 'unknown',
      errorObserved: false,
    });
    store.invalidateChatState('arch-lid', {
      kind: 'archive',
      jid: lid,
      value: true,
    });
    store.recordAppStateResponse({
      kind: 'patch-response',
      collection: 'regular_low',
      version: 2,
      requestId: 'arch-lid',
      status: 'version-matched',
      serverVersion: 2,
    });
    const peer = store.linkedPeer(pn);
    assert.equal(peer?.mapping, 'known');
    if (peer?.mapping !== 'known') return;
    assert.equal(peer.archived, true);
    assert.equal(peer.archivedBasis?.source, 'server-accepted');
    // The PN's own answer is untouched: histories and state stay per JID.
    assert.equal(store.chatView(pn)?.archived, false);
  } finally {
    store.close();
  }
});

// Decision (docs/decisions.md, chat state): chats whose archive state was
// never observed stay unknown (#82). Accepted archives and own sends apply only
// to the chat they target; nothing archives or backfills other chats, on
// either unarchiveChats setting or after a restart.
test('decision: never-observed chats stay archived null, with no mass archiving or backfill', async () => {
  const untouched = '120363000000000009@g.us';
  for (const unarchiveChats of [true, false]) {
    const directory = mkdtempSync(join(tmpdir(), 'effective-archive-nb-'));
    const store = new Store(directory);
    try {
      store.set('auth', 'creds', creds(unarchiveChats));
      store.observeChat({ id: group, archived: false, unreadCount: 0 });
      store.observeChat({ id: untouched, unreadCount: 0 });
      const save = (key: string, operation: RequestRecord['operation']) => {
        store.saveRequest({
          key,
          operation,
          messageId: operation.kind === 'send' ? `${key}-id` : null,
          attempt: 'sdk-returned',
          acceptance: 'unknown',
          delivery: 'unknown',
          read: 'unknown',
          errorObserved: false,
        });
        store.invalidateChatState(key, operation);
      };
      save('arch', { kind: 'archive', jid: group, value: true });
      store.recordAppStateResponse({
        kind: 'patch-response',
        collection: 'regular_low',
        version: 4,
        requestId: 'arch',
        status: 'version-matched',
        serverVersion: 4,
      });
      save('send', { kind: 'send', jid: group, text: 'Fictional reply' });
      store.receipt({ remoteJid: group, id: 'send-id', fromMe: true }, 2);
      assert.equal(store.chatView(untouched)?.archived, null);
      assert.equal(store.archiveBasis(untouched), undefined);
    } finally {
      store.close();
    }
    const offline = createRuntime({ dataDir: directory, connect: false });
    try {
      const chat = object(
        await offline.execute({ command: 'chat', jid: untouched }),
      );
      assert.equal(chat.archived, null);
      assert.equal('archivedBasis' in chat, false);
      const unknown = (
        (await offline.execute({
          command: 'chats',
          limit: 100,
          offset: 0,
          archived: 'unknown',
        } as never)) as unknown[]
      ).map((row) => object(row).jid);
      assert.deepEqual(unknown, [untouched]);
    } finally {
      await offline.close();
    }
  }
});
