import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  chatModificationToAppPatch,
  getBinaryNodeChild,
  initAuthCreds,
} from 'baileys';
import type { BinaryNode, WASocket } from 'baileys';
import type { AppStateNotice } from '../src/app-state.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import { appStateServer } from './sdk-shapes/fixtures.js';
import { jids, offlineSdk, T0 } from './sdk-shapes/harness.js';

process.umask(0o077);
const chats = Array.from(
  { length: 60 },
  (_, n) => `2000000000002${n + 10}@lid`,
);
const [ana, bia, caio, davi, edu] = chats as [
  string,
  string,
  string,
  string,
  string,
];

/** The runtime over the SDK's own `appPatches`, and a server that counts what comes. */
async function run(
  work: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>,
) {
  const f = await fixture();
  try {
    await work(f);
  } finally {
    await f.close();
  }
}

async function fixture() {
  let notice: (notice: AppStateNotice) => void = () => {};
  /** The next answers do not name the version that the server saved. */
  let isAnswerBad = false;
  const sdk = await offlineSdk((data) => {
    if (isAnswerBad && data.kind === 'patch-response')
      getBinaryNodeChild(
        getBinaryNodeChild(data.reply, 'sync'),
        'collection',
      )!.attrs.version = '0';
    notice(data);
  });
  /** What another device does while the request of that number is on its way. */
  const meanwhile = new Map<number, () => Promise<unknown>>();
  const requests: ('sync' | number)[] = [];
  sdk.respond(async (node) => {
    if (node.attrs.xmlns !== 'w:sync:app:state') return undefined;
    const [sync] = node.content as BinaryNode[];
    const [collection] = sync!.content as BinaryNode[];
    const patch = (collection!.content as BinaryNode[] | undefined)?.[0];
    requests.push(patch ? (patch.content as Uint8Array).length : 'sync');
    await meanwhile.get(requests.length)?.();
    return undefined;
  });
  const server = await appStateServer(sdk);
  const directory = mkdtempSync(join(tmpdir(), 'whatscli-requests-'));
  const store = new Store(directory);
  store.set('auth', 'creds', {
    ...initAuthCreds(),
    me: { id: jids.meDevicePn, lid: jids.meDeviceLid },
  });
  for (const id of chats) {
    store.observeChat({ id, archived: false, unreadCount: 0 });
    store.observeMessage(
      {
        key: { remoteJid: id, id: `FICTIONAL-${id}`, fromMe: false },
        messageTimestamp: T0 - 10,
        message: { conversation: 'Olá' },
      },
      false,
    );
  }
  store.close();
  const { ev, appPatches, resyncAppState } = sdk.sock;
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      notice = config.onAppState!;
      return {
        ev,
        ws: { isClosed: true },
        appPatches,
        resyncAppState,
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
    {
      now: Date.now,
      schedule(callback, delay) {
        const timer = setTimeout(callback, delay);
        return () => clearTimeout(timer);
      },
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  ev.emit('connection.update', { receivedPendingNotifications: true });
  const archive = (jid: string, value = true) =>
    chatModificationToAppPatch({ archive: value, lastMessages: [] }, jid);
  let phoneMs = 0;
  const f = {
    requests,
    meanwhile,
    tick: sdk.tick,
    answersBadly: (value: boolean) => (isAnswerBad = value),
    /** Another device archives a chat, or takes it out, and nobody tells this one. */
    phone: (jid: string, value: boolean) => {
      const patch = archive(jid, value);
      // The clock stands still, and a patch of this device is known by its time.
      patch.syncAction.timestamp = Date.now() + ++phoneMs;
      return server.otherDevice(patch);
    },
    /** Asks for all at once: the first one leaves, and the others wait for its answer. */
    archive: (list: string[], value = true) =>
      sdk.run(async () => {
        const answers = await Promise.all(
          list.map((jid) =>
            runtime.execute({
              command: 'archive',
              jid,
              value,
              key: `${jid} ${value}`,
            }),
          ),
        );
        return (answers as { request: RequestRecord }[]).map(
          ({ request }) => request,
        );
      }),
    request: async (key: string) =>
      (await runtime.execute({ command: 'request', key })) as RequestRecord,
    archived: async (jid: string) =>
      (
        (await runtime.execute({ command: 'chat', jid })) as {
          archived: boolean | null;
        }
      ).archived,
    async close() {
      const closing = runtime.close();
      await sdk.tick(1000);
      await closing;
      await sdk.close();
    },
  };
  // The first change of a device syncs the collection once.
  await f.archive([chats.at(-1)!]);
  requests.length = 0;
  return f;
}
const isAccepted = ({ queue, appStateResponse }: RequestRecord) =>
  !queue && appStateResponse?.status === 'version-matched';

test('one change is one request to WhatsApp, and thirty asked for together are two', async () => {
  await run(async (f) => {
    const [one] = await f.archive([ana]);
    assert.ok(isAccepted(one!));
    // It was a sync, and then the patch.
    assert.equal(f.requests.length, 1);
    f.requests.length = 0;
    const list = chats.slice(1, 31);
    const answers = await f.archive(list);
    assert.ok(answers.every(isAccepted));
    // The first one leaves at once, and the others together. They were sixty requests.
    assert.equal(f.requests.length, 2);
    for (const jid of list) assert.equal(await f.archived(jid), true);
  });
});

test('more than WhatsApp takes in one patch goes in parts, with no other request', async () => {
  await run(async (f) => {
    const answers = await f.archive(chats.slice(0, 55));
    assert.ok(answers.every(isAccepted));
    assert.equal(f.requests.length, 3);
    for (const size of f.requests) assert.ok(size !== 'sync' && size <= 10_000);
  });
});

test('decision: a change just asked for is never sent over what another device did', async () => {
  await run(async (f) => {
    await f.archive([ana, bia, davi]);
    f.requests.length = 0;
    // Alone, over a change that this device does not know yet.
    await f.phone(ana, false);
    await f.phone(ana, true);
    const [alone] = await f.archive([ana], false);
    const stopped = { status: 'stopped', attempts: 0, reason: 'state-changed' };
    assert.deepEqual(alone!.queue, stopped);
    assert.equal(await f.archived(ana), true);
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1], 'sync');

    // In a list, over one that comes while it is on its way.
    f.requests.length = 0;
    f.meanwhile.set(2, async () => {
      await f.phone(bia, false);
      await f.phone(caio, true);
    });
    const [, same, other, fine] = await f.archive(
      [edu, bia, caio, davi],
      false,
    );
    // The first one, the list, its sync, and what was left of the list.
    assert.equal(f.requests.length, 4);
    assert.equal(f.requests[2], 'sync');
    assert.ok(Number(f.requests[3]) < Number(f.requests[1]));
    assert.deepEqual(same!.queue, { status: 'observed', attempts: 0 });
    assert.deepEqual(other!.queue, stopped);
    assert.equal(await f.archived(caio), true);
    assert.ok(isAccepted(fine!));
  });
});

test('an answer that proves nothing leaves the list uncertain, and the next sync finds it', async () => {
  await run(async (f) => {
    f.answersBadly(true);
    const list = [ana, bia, caio];
    for (const request of await f.archive(list)) {
      assert.equal(request.attempt, 'uncertain');
      assert.equal(request.queue?.status, 'queued');
    }
    f.answersBadly(false);
    f.requests.length = 0;
    await f.tick(5000);
    // WhatsApp had them, so none goes again.
    assert.deepEqual(new Set(f.requests), new Set(['sync']));
    for (const jid of list) {
      const { queue } = await f.request(`${jid} true`);
      assert.equal(queue?.status, 'observed');
      assert.equal(await f.archived(jid), true);
    }
  });
});
