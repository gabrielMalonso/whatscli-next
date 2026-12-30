import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeEventBuffer } from 'baileys';
import type { WAPatchCreate, WASocket } from 'baileys';
import { pino } from 'pino';
import { createRuntime } from '../src/runtime.js';
import { object } from '../src/protocol.js';
import { formatResponse } from '../src/response.js';
import { Store } from '../src/store.js';
import { appStateSeam, patchReply } from './fixtures/app-state.js';

process.umask(0o077);
const jid = '12025550101@s.whatsapp.net';
const logger = pino({ level: 'silent' });
type Reply =
  | 'matched'
  | 'bare'
  | 'mismatch'
  | 'missing'
  | 'empty'
  | 'refused'
  | 'error'
  | 'commit-error';

function fixture(reply: Reply = 'matched', includeSend = false) {
  const directory = mkdtempSync(join(tmpdir(), 'chat-feedback-'));
  const seed = new Store(directory);
  seed.observeChat({ id: jid, unreadCount: 0, archived: false });
  seed.observeMessage({
    key: { remoteJid: jid, id: 'fictional-last', fromMe: false },
    messageTimestamp: 1700000000,
    message: { conversation: 'Fictional fixture' },
  });
  if (includeSend)
    seed.saveRequest({
      key: 'send-fixture',
      operation: { kind: 'send', jid, text: 'Fictional send' },
      messageId: 'fictional-sent',
      attempt: 'sdk-returned',
      acceptance: 'unknown',
      delivery: 'unknown',
      read: 'unknown',
      errorObserved: false,
    });
  seed.close();
  const ev = makeEventBuffer(logger);
  const patches: WAPatchCreate[] = [];
  const appState = appStateSeam();
  let gate: Promise<void> | undefined;
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      appState.connect(config);
      return {
        ev,
        ws: { isClosed: true },
        ...appState.one,
        appPatch: async (...[patch]: Parameters<WASocket['appPatch']>) => {
          const version = patches.push(patch);
          assert.deepEqual(patch.index[1], jid);
          if (reply === 'error') throw new Error('SDK_PRIVATE_FIXTURE');
          await gate;
          // The core announces the raw reply, then saves its version.
          if (reply !== 'missing')
            appState.reply(
              patch,
              version,
              {
                empty: null as never,
                bare: patchReply(),
                mismatch: patchReply(version + 10),
                // The SDK rejects only a collection marked type="error".
                refused: patchReply(version, {}, [
                  {
                    tag: 'error',
                    attrs: { code: '409', text: 'SDK_PRIVATE_FIXTURE' },
                  },
                ]),
                matched: patchReply(version, { extra: 'SDK_PRIVATE_FIXTURE' }),
                'commit-error': patchReply(version),
              }[reply],
            );
          if (reply === 'commit-error') throw new Error('SDK_PRIVATE_FIXTURE');
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  return {
    directory,
    runtime,
    ev,
    appState,
    patches,
    calls: () => patches.length,
    /** Holds every reply until the returned function is called. */
    hold() {
      let release!: () => void;
      gate = new Promise((resolve) => (release = resolve));
      return release;
    },
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
}

for (const [command, value, field, expected] of [
  ['archive', true, 'archived', true],
  ['archive', false, 'archived', false],
  ['mark-read', true, 'unread', false],
  ['mark-read', false, 'unread', true],
] as const) {
  test(`${command}=${value} persists server response separately from pending observation, replay and restart`, async () => {
    const f = fixture();
    const intent = { command, jid, value, key: 'fictional-intent' };
    let request: Record<string, unknown>;
    try {
      f.ev.buffer();
      const result = object(await f.runtime.execute(intent));
      f.ev.flush();
      request = object(result.request);
      assert.equal(request.attempt, 'sdk-returned');
      assert.equal(request.acceptance, 'unknown');
      assert.equal(object(request.appStateResponse).status, 'version-matched');
      assert.equal(object(request.appStateResponse).version, 1);
      // An accepted archive or read patch is in effect with its basis; WhatsApp
      // never echoes it back. An unread patch keeps waiting for an observation.
      const basisField =
        command === 'archive' ? 'archivedBasis' : 'unreadBasis';
      const accepted = field === 'archived' || value;
      assert.deepEqual(result.feedback, {
        serverResponse: 'version-matched',
        stateObservation: accepted ? 'accepted' : 'pending',
      });
      const chat = object(result.localChat);
      if (accepted) {
        assert.equal(chat[field], expected);
        assert.deepEqual(chat.pending, {});
        const basis = object(chat[basisField]);
        assert.equal(typeof basis.at, 'number');
        assert.deepEqual(basis, {
          source: 'server-accepted',
          key: intent.key,
          serverVersion: 1,
          at: basis.at,
        });
      } else {
        assert.equal(chat[field], null);
        assert.deepEqual(object(chat.pending)[field], {
          key: intent.key,
          value: expected,
        });
      }
      const report = object(object(chat.sdkReported)[field]);
      assert.equal(typeof report.reportedAt, 'number');
      assert.deepEqual(report, {
        value: expected,
        source: 'sdk-local-echo',
        requestKey: intent.key,
        reportedAt: report.reportedAt,
      });
      const compact = object(
        formatResponse(command, { ok: true, data: result }).data,
      );
      assert.deepEqual(compact.feedback, result.feedback);
      assert.deepEqual(compact.request, request);
      assert.deepEqual(object(compact.localChat).pending ?? {}, chat.pending);
      assert.deepEqual(object(compact.localChat).sdkReported, chat.sdkReported);
      assert.deepEqual(object(compact.localChat)[basisField], chat[basisField]);
      assert.doesNotMatch(
        JSON.stringify([
          result,
          await f.runtime.execute({ command: 'events', after: 0 }),
        ]),
        /SDK_PRIVATE_FIXTURE/,
      );
      assert.deepEqual(
        object(await f.runtime.execute(intent)).request,
        request,
      );
      assert.equal(f.calls(), 1);
    } finally {
      await f.close();
    }
    const offline = createRuntime({ dataDir: f.directory, connect: false });
    try {
      assert.deepEqual(
        await offline.execute({ command: 'request', key: intent.key }),
        request,
      );
      const replay = object(await offline.execute(intent));
      assert.deepEqual(replay.request, request);
      assert.equal(
        object(object(object(replay.localChat).sdkReported)[field]).value,
        expected,
      );
      assert.deepEqual(replay.feedback, {
        serverResponse: 'version-matched',
        stateObservation:
          command === 'archive' || value ? 'accepted' : 'pending',
      });
    } finally {
      await offline.close();
    }
  });
}

for (const reply of [
  'bare',
  'mismatch',
  'missing',
  'empty',
  'refused',
  'error',
  'commit-error',
] as const) {
  test(`${reply} retains exactly the server evidence available without claiming observed state or retrying`, async () => {
    const f = fixture(reply);
    try {
      const command = {
        command: 'mark-read',
        jid,
        value: false,
        key: 'uncertain',
      } as const;
      const result = object(await f.runtime.execute(command));
      const request = object(result.request);
      const serverResponse =
        reply === 'bare' || reply === 'mismatch'
          ? 'response-received'
          : reply === 'commit-error'
            ? 'version-matched'
            : 'unknown';
      assert.deepEqual(result.feedback, {
        serverResponse,
        stateObservation: 'pending',
      });
      // The SDK rejects an answer that does not prove the version.
      assert.equal(request.errorObserved, true);
      assert.equal(request.attempt, 'uncertain');
      // Only a committed patch is the SDK's own local evidence.
      assert.equal('sdkReported' in object(result.localChat), false);
      assert.equal(object(result.localChat).unread, null);
      if (serverResponse === 'unknown')
        assert.equal('appStateResponse' in request, false);
      assert.doesNotMatch(
        JSON.stringify([
          result,
          await f.runtime.execute({ command: 'events', after: 0 }),
        ]),
        /SDK_PRIVATE_FIXTURE/,
      );
      await f.runtime.execute(command);
      assert.equal(f.calls(), 1);
    } finally {
      await f.close();
    }
  });
}

test('a late response updates its own request without undoing newer intent or contrary observation', async () => {
  const f = fixture();
  try {
    const older = { command: 'archive', jid, value: true, key: 'old' } as const;
    const newer = {
      command: 'archive',
      jid,
      value: false,
      key: 'new',
    } as const;
    const release = f.hold();
    const pending = [f.runtime.execute(older)];
    // The older one is on its way when the newer one is asked for.
    await new Promise((resolve) => setImmediate(resolve));
    pending.push(f.runtime.execute(newer));
    const [first] = f.patches;
    f.appState.reply(first!, 1);
    let replay = object(await f.runtime.execute(older));
    assert.deepEqual(replay.feedback, {
      serverResponse: 'version-matched',
      stateObservation: 'superseded',
    });
    assert.deepEqual(object(object(replay.localChat).pending).archived, {
      key: 'new',
      value: false,
    });
    f.ev.emit('chats.update', [{ id: jid, archived: false }]);
    replay = object(await f.runtime.execute(older));
    assert.deepEqual(replay.feedback, {
      serverResponse: 'version-matched',
      stateObservation: 'available',
    });
    assert.equal(object(replay.localChat).archived, false);
    assert.deepEqual(object(replay.localChat).pending, {});
    // The first response stays: a second one cannot weaken it.
    f.appState.reply(first!, 1, patchReply());
    release();
    await Promise.all(pending);
    assert.equal(
      object(
        object(await f.runtime.execute({ command: 'request', key: 'old' }))
          .appStateResponse,
      ).status,
      'version-matched',
    );
    // The newer one was still waiting when another device did the same.
    assert.partialDeepStrictEqual(
      await f.runtime.execute({ command: 'request', key: 'new' }),
      { queue: { status: 'observed', attempts: 0 } },
    );
    assert.equal(f.calls(), 1);
  } finally {
    await f.close();
  }
});

test('patches the CLI did not send and other collections do not manufacture response evidence', async () => {
  const f = fixture('error', true);
  try {
    await f.runtime.execute({
      command: 'mark-read',
      jid,
      value: false,
      key: 'target',
    });
    const [target] = f.patches;
    // The same content is not the same patch: only identity correlates.
    f.appState.reply({ ...target! }, 1);
    f.appState.reply({ ...target!, type: 'regular_high' }, 1);
    assert.equal(
      'appStateResponse' in
        object(await f.runtime.execute({ command: 'request', key: 'target' })),
      false,
    );
    // A reply about another collection matches no version of this patch.
    f.appState.reply(target!, 1, patchReply(1, { name: 'regular_high' }));
    const { appStateResponse } = object(
      await f.runtime.execute({ command: 'request', key: 'target' }),
    );
    assert.equal(object(appStateResponse).status, 'response-received');
    assert.equal('serverVersion' in object(appStateResponse), false);
    assert.equal(
      'appStateResponse' in
        object(
          await f.runtime.execute({ command: 'request', key: 'send-fixture' }),
        ),
      false,
    );
  } finally {
    await f.close();
  }
});

test('the store takes a response only for a known read or archive request, and only with valid versions', () => {
  const store = new Store(mkdtempSync(join(tmpdir(), 'chat-feedback-')));
  try {
    const base = {
      messageId: null,
      attempt: 'uncertain',
      acceptance: 'unknown',
      delivery: 'unknown',
      read: 'unknown',
      errorObserved: false,
    } as const;
    store.saveRequest({
      ...base,
      key: 'send-fixture',
      operation: { kind: 'send', jid, text: 'Fictional send' },
    });
    store.saveRequest({
      ...base,
      key: 'target',
      operation: { kind: 'mark-read', jid, value: false },
    });
    const valid = {
      status: 'version-matched',
      collection: 'regular_low',
      version: 1,
      serverVersion: 1,
      requestId: 'target',
    } as const;
    for (const response of [
      { ...valid, requestId: 'send-fixture' },
      { ...valid, requestId: 'unknown' },
      { ...valid, collection: 'regular_high' as const },
      { ...valid, serverVersion: 2 },
      { ...valid, version: 0, serverVersion: 0 },
    ])
      store.recordAppStateResponse(response);
    for (const key of ['target', 'send-fixture'])
      assert.equal('appStateResponse' in store.request(key)!, false);
    assert.equal(store.request('unknown'), undefined);
    store.recordAppStateResponse(valid);
    assert.equal(
      store.request('target')?.appStateResponse?.status,
      'version-matched',
    );
  } finally {
    store.close();
  }
});

test('pending-intent queue membership is explicit and paginated before projection; observed-only preserves strict queries', () => {
  const directory = mkdtempSync(join(tmpdir(), 'chat-queue-'));
  let store = new Store(directory);
  try {
    for (const [id, timestamp] of [
      [jid, 100],
      ['12025550102@s.whatsapp.net', 200],
      ['12025550103@s.whatsapp.net', 300],
    ] as const) {
      store.observeChat({
        id,
        unreadCount: id === jid ? 1 : 0,
        archived: false,
        conversationTimestamp: timestamp,
      });
      if (id !== jid)
        store.invalidateChatState(`unread-${timestamp}`, {
          kind: 'mark-read',
          jid: id,
          value: false,
        });
    }
    const filter = { unread: true, archived: false } as const;
    const queue = store.chats(2, 0, filter);
    assert.deepEqual(
      queue.map((chat) => chat.jid),
      ['12025550103@s.whatsapp.net', '12025550102@s.whatsapp.net'],
    );
    for (const item of queue) {
      const chat = object(item);
      assert.equal(chat.unread, null);
      assert.deepEqual(chat.matchedBy, { unread: 'pending-intent' });
    }
    assert.deepEqual(
      store.chats(2, 2, filter).map((chat) => chat.jid),
      [jid],
    );
    assert.deepEqual(
      store
        .chats(100, 0, { ...filter, observedOnly: true })
        .map((chat) => chat.jid),
      [jid],
    );
    assert.equal(store.chats(100, 0, { unread: 'unknown' }).length, 2);
    store.close();
    store = new Store(directory);
    assert.deepEqual(store.chats(2, 0, filter), queue);
    store.observeChat({ id: '12025550103@s.whatsapp.net', unreadCount: 0 });
    assert.deepEqual(
      store.chats(100, 0, filter).map((chat) => chat.jid),
      ['12025550102@s.whatsapp.net', jid],
    );
  } finally {
    store.close();
  }
});
