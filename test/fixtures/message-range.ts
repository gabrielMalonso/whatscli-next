import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeEventBuffer, proto, toNumber } from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import { pino } from 'pino';
import { createRuntime } from '../../src/runtime.js';
import { Store } from '../../src/store.js';
import { appStateSeam, patchIntent } from './app-state.js';

// The message ranges that the CLI sends, beside WhatsApp Web's comparison of
// them. All chats, IDs and times are fictional.

export const jid = '200000000000201@lid';
export const group = '120363000000000201@g.us';
export const T = 1700000300;
const logger = pino({ level: 'silent' });

export type Entry = {
  id: string;
  fromMe: boolean;
  timestamp: number;
  participant?: string;
};
export type Range = { last: number; system?: number; messages: Entry[] };

/**
 * WhatsApp Web's comparison: X encloses Y when every message Y lists that X
 * does not is older than X's boundary.
 */
const encloses = (x: Range, y: Range): boolean =>
  y.messages.every(
    (entry) =>
      x.messages.some((other) => other.id === entry.id) ||
      entry.timestamp < x.last,
  );

/**
 * What WhatsApp Web does with a received mark against its local range: it
 * applies an equal range or one that encloses its own, discards one its own
 * range encloses (read=true then applies only to a chat marked -1), and
 * keeps any other as an orphan until the missing messages arrive. An archive
 * is only sure to apply in the first case.
 */
export const webOutcome = (received: Range, local: Range) =>
  encloses(received, local)
    ? 'applied'
    : encloses(local, received)
      ? 'discarded'
      : 'orphan';

/** WhatsApp Web's own range, from messages with the server's timestamps. */
export const webRange = (messages: Entry[]): Range => {
  const incoming = messages.filter((entry) => !entry.fromMe);
  const last = Math.max(
    ...(incoming.length ? incoming : messages).map((entry) => entry.timestamp),
  );
  return {
    last,
    messages: messages.filter((entry) =>
      entry.fromMe ? entry.timestamp >= last : entry.timestamp === last,
    ),
  };
};

export type Seed = Omit<WAMessage, 'key'> & {
  key: { id: string; fromMe: boolean; participant?: string };
};
export const text = (
  id: string,
  fromMe: boolean,
  messageTimestamp: number,
  extra: Partial<Seed> = {},
): Seed => ({
  key: { id, fromMe },
  messageTimestamp,
  message: { conversation: 'Fictional fixture' },
  ...extra,
});

const { REVOKE, MESSAGE_EDIT } = proto.Message.ProtocolMessage.Type;
/** Deletes stored messages only for the account, as a record of another device. */
export const removeForAccount =
  (chat: string, ...keys: Omit<WAMessage['key'], 'remoteJid'>[]) =>
  (store: Store): void =>
    store.deleteMessages({
      keys: keys.map((key) => ({ remoteJid: chat, ...key })),
    });

/** Own envelopes that act on another message of the chat. */
export const envelopes = {
  deletion: (id: string, time: number, target: string) =>
    text(id, true, time, {
      message: {
        protocolMessage: {
          type: REVOKE,
          key: { remoteJid: jid, id: target, fromMe: true },
        },
      },
    }),
  'plain edit': (id: string, time: number, target: string) =>
    text(id, true, time, {
      message: {
        protocolMessage: {
          type: MESSAGE_EDIT,
          key: { remoteJid: jid, id: target, fromMe: true },
          editedMessage: { conversation: 'Fictional edit' },
        },
      },
    }),
  'encrypted edit': (id: string, time: number, target: string) =>
    text(id, true, time, {
      message: {
        secretEncryptedMessage: {
          secretEncType:
            proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT,
          targetMessageKey: { remoteJid: jid, id: target, fromMe: true },
          encPayload: new Uint8Array(32),
          encIv: new Uint8Array(12),
        },
      },
    }),
};

export function fixture(
  chat: string,
  messages: Seed[],
  prepare?: (store: Store) => void,
) {
  const directory = mkdtempSync(join(tmpdir(), 'read-range-'));
  const seed = new Store(directory);
  seed.observeChat({ id: chat, unreadCount: 3, archived: false });
  for (const message of messages)
    seed.observeMessage({
      ...message,
      key: { remoteJid: chat, ...message.key },
    } as WAMessage);
  prepare?.(seed);
  seed.close();
  const ev = makeEventBuffer(logger);
  const sent: { kind: string; range: Range }[] = [];
  const appState = appStateSeam();
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      appState.connect(config);
      return {
        ev,
        ws: { isClosed: true },
        ...appState.one,
        appPatch: async (...[patch]: Parameters<WASocket['appPatch']>) => {
          const intent = patchIntent(patch);
          assert.equal(intent.jid, chat);
          // The pinned SDK encodes the patch exactly as it would send it.
          const value = proto.SyncActionValue.decode(
            proto.SyncActionValue.encode(patch.syncAction).finish(),
          );
          const range =
            value.markChatAsReadAction?.messageRange ??
            value.archiveChatAction?.messageRange;
          assert.ok(range);
          sent.push({
            kind: intent.command === 'archive' ? 'archive' : 'markRead',
            range: {
              last: toNumber(range.lastMessageTimestamp!),
              ...(range.lastSystemMessageTimestamp
                ? { system: toNumber(range.lastSystemMessageTimestamp) }
                : {}),
              messages: range.messages!.map(({ key, timestamp }) => ({
                id: key!.id!,
                fromMe: key!.fromMe!,
                timestamp: toNumber(timestamp!),
                ...(key!.participant ? { participant: key!.participant } : {}),
              })),
            },
          });
          appState.reply(patch, sent.length);
        },
        end: () => ev.emit('connection.update', { connection: 'close' }),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  let n = 0;
  return {
    sent,
    mark: async (command: 'mark-read' | 'archive', value: boolean) => {
      await runtime.execute({
        command,
        value,
        jid: chat,
        key: `fictional-${command}-${++n}`,
      });
      return sent.at(-1)!.range;
    },
    runtime,
    /** A message that arrives, or is written again. */
    receive: (message: Seed) =>
      ev.emit('messages.upsert', {
        type: 'append',
        messages: [{ ...message, key: { remoteJid: chat, ...message.key } }],
      }),
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
}

export const ids = (range: Range) =>
  range.messages.map((entry) => entry.id).sort((a, b) => a.localeCompare(b));

export const own = (id: string, timestamp: number): Entry => ({
  id,
  fromMe: true,
  timestamp,
});
export const incoming = (id: string, timestamp: number): Entry => ({
  id,
  fromMe: false,
  timestamp,
});
