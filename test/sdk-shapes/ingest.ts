import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initAuthCreds } from 'baileys';
import type { BaileysEventMap, GroupMetadata, WASocket } from 'baileys';
import type { AppStateNotice } from '../../src/app-state.js';
import type { Command } from '../../src/protocol.js';
import { Store } from '../../src/store.js';
import type { Fixture } from './fixtures.js';
import { appStateSeam } from '../fixtures/app-state.js';
import { connected } from '../fixtures/connected.js';
import { jids } from './harness.js';

/**
 * The CLI runtime on a fresh data directory, with a socket whose event
 * emitter receives a fixture's SDK events exactly as the SDK emitted them.
 */
export function cliRuntime(
  options: {
    seed?: (store: Store) => void;
    sendMessage?: WASocket['sendMessage'];
    appPatch?: (
      appState: ReturnType<typeof appStateSeam>,
      ...args: Parameters<WASocket['appPatch']>
    ) => Promise<void>;
  } = {},
) {
  process.umask(0o077);
  const directory = mkdtempSync(join(tmpdir(), 'sdk-shapes-'));
  const seed = new Store(directory);
  seed.set('auth', 'creds', {
    ...initAuthCreds(),
    me: { id: jids.meDevicePn, lid: jids.meDeviceLid },
  });
  options.seed?.(seed);
  seed.close();
  /** Emits fixture steps, in order, as the SDK emitted them. */
  const replay = (steps: Fixture['steps']) => {
    for (const { event, data } of steps)
      if (event === 'onAppState') appState.notify(data as AppStateNotice);
      else ev.emit(event, data as BaileysEventMap[typeof event]);
  };
  const { runtime, ev, appState, close } = connected(directory, (appState) => ({
    appPatch: async (...args: Parameters<WASocket['appPatch']>) =>
      options.appPatch?.(appState, ...args),
    executeUSyncQuery: async () => ({
      list: [{ id: jids.anaPn, lid: jids.anaLid }],
      sideList: [],
    }),
    groupMetadata: async (id) =>
      ({ id, participants: [] }) as Partial<GroupMetadata> as GroupMetadata,
    sendMessage:
      options.sendMessage ??
      (async () => {
        throw new Error('No send in this fixture');
      }),
  }));
  return {
    runtime,
    replay,
    execute: (command: Command) => runtime.execute(command),
    messages: async (jid: string) =>
      (await runtime.execute({
        command: 'messages',
        jid,
        limit: 50,
        offset: 0,
      })) as MessageView[],
    chat: async (jid: string) =>
      (await runtime.execute({ command: 'chat', jid })) as ChatView | null,
    async close() {
      await close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

export type MessageView = {
  id: string;
  jid: string;
  fromMe: boolean;
  text: string | null;
  stubType: number | null;
  [key: string]: unknown;
};

type ChatView = {
  jid: string;
  archived: boolean | null;
  unread: boolean | null;
  pending: Record<string, unknown>;
  latestIncoming: { id: string; timestamp: number; available: boolean } | null;
  existence?: { source: string; [key: string]: unknown };
  [key: string]: unknown;
};

/**
 * A shallow copy of an SDK object with another key ID, keeping every
 * prototype: the CLI generates its own message and request IDs.
 */
export function withKeyId<T extends { key?: unknown }>(
  value: T,
  id: string,
): T {
  const copy = Object.assign(
    Object.create(Object.getPrototypeOf(value) as object) as T,
    value,
  );
  const key = value.key as object;
  copy.key = Object.assign(
    Object.create(Object.getPrototypeOf(key) as object) as object,
    key,
    { id },
  );
  return copy;
}
