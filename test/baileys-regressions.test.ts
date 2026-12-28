import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatModificationToAppPatch, proto } from 'baileys';
import type { ChatModification, LTHashState } from 'baileys';
import { appStateServer } from './sdk-shapes/fixtures.js';
import { jids, offlineSdk, T0 } from './sdk-shapes/harness.js';
import { cliRuntime } from './sdk-shapes/ingest.js';

// After a key rotation the server retires the old record: a REMOVE that still
// carries the old action, under the same index as the new one. The pinned
// SDK's own socket fetches it here, as in production.
for (const kind of ['archive', 'read'] as const)
  for (const value of [true, false])
    test(`the pinned SDK and the CLI keep a new ${kind}=${value} after the previous encrypted record is retired`, async () => {
      const sdk = await offlineSdk();
      const cli = cliRuntime();
      try {
        const server = await appStateServer(sdk);
        const patch = (
          next: boolean,
          operation = proto.SyncdMutation.SyncdOperation.SET,
        ) => {
          const lastMessages = {
            lastMessageTimestamp: T0 - 10,
            messages: [
              {
                key: {
                  remoteJid: jids.anaLid,
                  id: 'FICTIONAL-LAST',
                  fromMe: false,
                },
                timestamp: T0 - 10,
              },
            ],
          };
          const mod: ChatModification =
            kind === 'archive'
              ? { archive: next, lastMessages }
              : { markRead: next, lastMessages };
          return {
            ...chatModificationToAppPatch(mod, jids.anaLid),
            operation,
          };
        };
        await server.otherDevice(patch(!value), 'old');
        await server.otherDevice(patch(value));
        await server.otherDevice(
          patch(!value, proto.SyncdMutation.SyncdOperation.REMOVE),
          'old',
        );
        await sdk.run(() => sdk.sock.resyncAppState(['regular_low'], false));

        // The record is accounted for: same hash as the server, one live entry.
        const saved = sdk.store['app-state-sync-version']
          ?.regular_low as LTHashState;
        assert.equal(saved.version, 3);
        assert.deepEqual(saved.hash, server.state('regular_low').hash);
        assert.equal(Object.keys(saved.indexValueMap).length, 1);

        // Both what the SDK tells the CLI directly and its chat events say so.
        cli.replay(sdk.events.filter(({ event }) => event === 'onAppState'));
        const journal = (await cli.execute({
          command: 'events',
          after: 0,
        })) as { kind: string; data: { action: unknown } }[];
        assert.deepEqual(
          journal
            .filter((event) => event.kind === 'app-state.chat-action')
            .map(({ data }) => data.action),
          [
            kind === 'archive'
              ? { kind: 'archive', archived: value }
              : { kind: 'mark-read', read: value },
          ],
        );
        cli.replay(sdk.events.filter(({ event }) => event !== 'onAppState'));
        const chat = await cli.chat(jids.anaLid);
        assert.equal(
          kind === 'archive' ? chat?.archived : chat?.unread,
          kind === 'archive' ? value : !value,
        );
      } finally {
        await cli.close();
        await sdk.close();
      }
    });
