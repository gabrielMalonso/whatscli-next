import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  generateWAMessage,
  getGroupMetadataUsernames,
  initAuthCreds,
  makeEventBuffer,
} from 'baileys';
import type {
  BinaryNode,
  ChatMutation,
  WAMessage,
  WAPatchCreate,
  WASocket,
} from 'baileys';
import { pino } from 'pino';
import { CommandError } from '../../src/errors.js';
import type { Command } from '../../src/protocol.js';
import { createRuntime } from '../../src/runtime.js';
import { Store } from '../../src/store.js';
import type { RequestRecord } from '../../src/store.js';
import { appStateSeam, patchReply } from './app-state.js';

// Fictional identities only.
export const me = '12025550199:7@s.whatsapp.net';
export const pn = '12025550101@s.whatsapp.net';
export const lid = '900000000000201@lid';
export const group = '120363000000000077@g.us';
export const bob = '900000000000202@lid';
export const base = 1700000000;

export const text = (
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
export const refusal = (reason?: string) => (error: unknown) => {
  assert.ok(error instanceof CommandError);
  assert.equal(error.code, 'PRECONDITION_FAILED');
  if (reason)
    assert.equal((error.details as { reason?: string }).reason, reason);
  return true;
};

/** A runtime over a fictional socket that records what it sends. */
export function fixture(
  options: {
    directory?: string;
    seed?: (store: Store) => void;
    /** The LID the server answers for the PN. */
    route?: string;
    allowedJid?: string;
    connect?: boolean;
    group?: {
      isCommunityAnnounce?: boolean;
      restrict?: boolean;
      subject?: string;
      desc?: string;
      participants?: {
        id: string;
        admin: string | null;
        lid?: string;
        phoneNumber?: string;
        username?: string;
      }[];
    } | null;
    send?: (messageId: string) => Promise<void> | void;
    onRoute?: () => unknown;
    /** The server's reply to an app-state patch; none when it returns undefined. */
    patched?: () => BinaryNode | undefined | Promise<BinaryNode | undefined>;
  } = {},
) {
  const directory =
    options.directory ?? mkdtempSync(join(tmpdir(), 'whatscli-send-'));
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
  /** What the SDK makes of each send. */
  const generated: WAMessage[] = [];
  const patches: WAPatchCreate[] = [];
  const appState = appStateSeam();
  let appVersion = 0;
  /** One request: the answer to it is that of each patch, and whether it proves them. */
  const patched = async (list: WAPatchCreate[]) => {
    patches.push(...list);
    const version = ++appVersion;
    const reply = options.patched
      ? await options.patched()
      : patchReply(version, { name: list[0]!.type });
    if (!reply) return false;
    return list.map((patch) => appState.reply(patch, version, reply))[0];
  };
  let groupQueries = 0;
  const runtime = createRuntime(
    {
      dataDir: directory,
      connect: options.connect ?? true,
      ...(options.allowedJid ? { allowedJid: options.allowedJid } : {}),
    },
    (config) => {
      appState.connect(config);
      return {
        ev,
        ws,
        appPatch: async (patch: WAPatchCreate) => {
          await patched([patch]);
        },
        appPatches: async (list: WAPatchCreate[]) => {
          if (!(await patched(list))) throw new Error('Version not confirmed');
        },
        executeUSyncQuery: async () => {
          await options.onRoute?.();
          return {
            list: options.route ? [{ id: pn, lid: options.route }] : [],
            sideList: [],
          };
        },
        groupMetadata: async (id: string) => {
          groupQueries++;
          if (options.group === null) throw new Error('PRIVATE_SDK_ERROR');
          const view = { id, participants: [], ...options.group };
          // As the SDK does by itself with each read of a group.
          const learned = getGroupMetadataUsernames(view as never).flatMap(
            ({ id, username }) => (id && username ? [{ id, username }] : []),
          );
          if (learned.length) ev.emit('contacts.update', learned);
          return view;
        },
        sendMessage: async (...args: Parameters<WASocket['sendMessage']>) => {
          sends.push(args);
          await options.send?.(args[2]!.messageId!);
          const message = await generateWAMessage(args[0], args[1], {
            userJid: me,
            ...args[2],
            upload: async () => assert.fail('No uploads'),
          });
          generated.push(message);
          return message;
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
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
      receipts?: object;
      reactions: { emoji: string | null; fromMe: boolean | null }[];
    }[];
  return {
    directory,
    runtime,
    ev,
    ws,
    sends,
    generated,
    patches,
    request,
    rows,
    groupQueries: () => groupQueries,
    /** Actions of the account's other devices, as the SDK announces them. */
    sync: (...mutations: ChatMutation[]) =>
      appState.sync(++appVersion, mutations),
    /** The same, in the collection of another kind of action. */
    syncIn: (
      collection: 'regular_high' | 'regular_low' | 'regular',
      mutations: ChatMutation[],
      version = ++appVersion,
    ) =>
      appState.notify({
        kind: 'sync',
        collection,
        version,
        initialSync: false,
        mutations,
      }),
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
