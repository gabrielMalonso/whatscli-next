import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { proto, toNumber } from 'baileys';
import { object } from '../src/protocol.js';
import { Store } from '../src/store.js';
import { mutation, patchIntent } from './fixtures/app-state.js';
import { connected } from './fixtures/connected.js';

const jid = '12025550101@s.whatsapp.net';
const timestamp = 1700000100;

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'mutation-range-'));
  const seed = new Store(directory);
  seed.observeChat({ id: jid, unreadCount: 0, archived: true });
  for (const [id, time] of [
    ['older', timestamp - 1],
    ['first', timestamp],
    ['second', timestamp],
  ] as const)
    seed.observeMessage({
      key: { remoteJid: jid, id, fromMe: false },
      messageTimestamp: time,
      message: { conversation: 'Fictional fixture' },
    });
  // Read updates arrive in reverse order; replacing rows changes the rowid tie break.
  for (const id of ['second', 'first'])
    seed.updateMessage({
      key: { remoteJid: jid, id, fromMe: false },
      update: { status: proto.WebMessageInfo.Status.READ },
    });
  seed.close();
  const patches: ReturnType<typeof patchIntent>[] = [];
  const live = connected(directory, (appState) => ({
    appPatch: async (patch) => {
      patches.push(patchIntent(patch));
      appState.reply(patch, 1);
    },
  }));
  return { ...live, patches };
}

for (const [command, value] of [
  ['archive', true],
  ['archive', false],
  ['mark-read', true],
  ['mark-read', false],
] as const) {
  test(`${command}=${value} includes every exact message at the timestamp boundary after reversed read updates`, async () => {
    const f = fixture();
    try {
      const result = object(
        await f.runtime.execute({
          command,
          value,
          jid,
          key: 'fictional-command',
        }),
      );
      const [patch] = f.patches;
      assert.equal(patch!.jid, jid);
      assert.equal(patch!.command, command);
      assert.equal(patch!.value, value);
      const messages = patch!.range!.messages!.map(({ key, timestamp }) => ({
        id: key!.id!,
        fromMe: key!.fromMe!,
        timestamp: toNumber(timestamp!),
      }));
      assert.deepEqual(messages.map(({ id }) => id).sort(), [
        'first',
        'second',
      ]);
      assert.equal(toNumber(patch!.range!.lastMessageTimestamp!), timestamp);
      assert.ok(messages.every((entry) => entry.timestamp === timestamp));
      assert.equal(object(result.feedback).serverResponse, 'version-matched');
      // WhatsApp never echoes our own patch; an accepted archive or read is in effect.
      assert.equal(
        object(result.feedback).stateObservation,
        command === 'archive' || value ? 'accepted' : 'pending',
      );
      const events = (await f.runtime.execute({
        command: 'events',
        after: 0,
      })) as unknown[];
      const journal = events
        .map(object)
        .filter((event) => event.kind === 'app-state.chat-action');
      assert.equal(journal.length, 1);
      const { timestamp: sentAt, ...echo } = object(journal[0]!.data);
      assert.ok(Number.isSafeInteger(sentAt));
      assert.deepEqual(echo, {
        kind: 'chat-action',
        source: 'local-echo',
        collection: 'regular_low',
        version: 1,
        requestId: 'fictional-command',
        jid,
        action:
          command === 'archive'
            ? { kind: 'archive', archived: value }
            : { kind: 'mark-read', read: value },
        messageRange: { lastMessageTimestamp: timestamp, messages },
      });
    } finally {
      await f.close();
    }
  });
}

test('the public chat-action projection preserves source and range while excluding extra SDK payloads', async () => {
  const f = fixture();
  try {
    const secret = { privateValue: 'SDK_PRIVATE_FIXTURE' };
    for (const initialSync of [false, true]) {
      const action = mutation({ read: false, ...secret }, jid, {
        timestamp: 1700000200000,
        messageRange: {
          lastMessageTimestamp: timestamp,
          lastSystemMessageTimestamp: timestamp - 1,
          messages: [
            {
              key: { remoteJid: jid, id: 'second', fromMe: false, ...secret },
              timestamp,
              ...secret,
            },
          ],
          ...secret,
        },
      });
      Object.assign(action.syncAction.value!, secret, {
        contactAction: { fullName: 'SDK_PRIVATE_FIXTURE' },
      });
      f.appState.sync(
        2,
        [
          action,
          // Other actions of the page are not chat state: nothing is kept.
          {
            index: ['contact', jid],
            syncAction: {
              value: { contactAction: { fullName: 'SDK_PRIVATE_FIXTURE' } },
            },
          },
        ],
        { initialSync },
      );
    }
    const events = (await f.runtime.execute({
      command: 'events',
      after: 0,
    })) as unknown[];
    const actions = events
      .map(object)
      .filter((event) => event.kind === 'app-state.chat-action')
      .map((event) => object(event.data));
    assert.equal(actions.length, 2);
    assert.equal(actions[0]!.source, 'sync');
    assert.equal(actions[0]!.initialSync, false);
    assert.equal(actions[1]!.initialSync, true);
    assert.equal(actions[0]!.timestamp, 1700000200000);
    assert.deepEqual(actions[0]!.messageRange, {
      lastMessageTimestamp: timestamp,
      lastSystemMessageTimestamp: timestamp - 1,
      messages: [{ id: 'second', fromMe: false, timestamp }],
    });
    assert.doesNotMatch(
      JSON.stringify(events),
      /SDK_PRIVATE_FIXTURE|requestId/,
    );
    assert.equal(
      object(await f.runtime.execute({ command: 'chat', jid })).unread,
      false,
    );
  } finally {
    await f.close();
  }
});
