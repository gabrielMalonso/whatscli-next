import type { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';
import { initAuthCreds } from 'baileys';
import type { BinaryNode, UserFacingSocketConfig, WASocket } from 'baileys';
import { parseCommand } from '../../src/protocol.js';
import { createRuntime } from '../../src/runtime.js';
import { Store } from '../../src/store.js';
import type { RequestRecord } from '../../src/store.js';
import { temporary } from '../helpers.js';
import { keyServer } from '../sdk-shapes/fixtures.js';
import {
  ANA,
  Device,
  GROUP,
  jids,
  ME,
  offlineSdk,
  T0,
} from '../sdk-shapes/harness.js';

type Members = NonNullable<UserFacingSocketConfig['cachedGroupMetadata']>;

/** The pinned SDK, offline, with a server that counts who asks for the group. */
export async function group(members: () => Members) {
  const sdk = await offlineSdk(undefined, (jid) => members()(jid));
  let queries = 0;
  let silent = (_node: BinaryNode) => false;
  sdk.respond((node) =>
    silent(node) ? new Promise<never>(() => {}) : undefined,
  );
  sdk.respond((node) => {
    if (node.attrs.xmlns !== 'w:g2') return undefined;
    queries++;
    return {
      tag: 'iq',
      attrs: { id: node.attrs.id!, type: 'result', from: GROUP },
      content: [
        {
          tag: 'group',
          attrs: { id: GROUP.split('@')[0]!, addressing_mode: 'lid' },
          content: [ME.lid, ANA.lid].map((user) => ({
            tag: 'participant',
            attrs: { jid: `${user}@lid` },
          })),
        },
      ],
    };
  });
  keyServer(sdk, {
    [ANA.lid]: { devices: [0], device: new Device() },
    [ME.lid]: { devices: [0, ME.device], device: new Device() },
  });
  return {
    sdk,
    queries: () => queries,
    /** The connection dies without closing: what is written gets no answer, or a part of it. */
    silence: (which = (_node: BinaryNode) => true) => void (silent = which),
  };
}

/** The runtime over that SDK, with a group and a person that have one message of each side. */
export async function sdkRuntime() {
  let members: Members = async () => undefined;
  const { sdk, queries, silence } = await group(() => members);
  const dataDir = temporary();
  const store = new Store(dataDir);
  store.set('auth', 'creds', {
    ...initAuthCreds(),
    me: { id: jids.meDevicePn, lid: jids.meDeviceLid },
  });
  for (const jid of [GROUP, jids.anaLid]) {
    store.observeChat({ id: jid, archived: false, unreadCount: 0 });
    for (const fromMe of [true, false])
      store.observeMessage(
        {
          key: {
            remoteJid: jid,
            id: fromMe ? 'mine' : 'theirs',
            fromMe,
            ...(fromMe || jid !== GROUP ? {} : { participant: jids.anaLid }),
          },
          messageTimestamp: T0 - 10,
          message: { conversation: 'Fictional' },
        },
        false,
      );
  }
  store.close();
  const runtime = createRuntime({ dataDir, connect: true }, (config) => {
    members = config.cachedGroupMetadata ?? members;
    const { ev } = sdk.sock;
    // The transport is a fake one, so nothing would tell that it closed.
    const ws = Object.create(sdk.sock.ws, {
      isClosed: { value: true },
    }) as WASocket['ws'];
    // As in the SDK, what waits for an answer goes on waiting for it.
    const end = async (error?: Error) =>
      ev.emit('connection.update', {
        connection: 'close',
        ...(error && { lastDisconnect: { error, date: new Date() } }),
      });
    return { ...sdk.sock, ws, end } as unknown as WASocket;
  });
  runtime.start();
  const socket = sdk.sock.ws as unknown as EventEmitter & {
    socket: { readyState: number; send: (...args: unknown[]) => void };
  };
  sdk.sock.ev.emit('connection.update', { connection: 'open' });
  return {
    sdk,
    queries,
    silence,
    /** What carries the frames of the SDK. */
    transport: socket.socket,
    /** The SDK closes the connection, and tells nobody until that ends. */
    closing: () => void (socket.socket.readyState = WebSocket.CLOSING),
    closed() {
      socket.socket.readyState = WebSocket.CLOSED;
      socket.emit('close', 1006);
    },
    execute: (command: Record<string, unknown>) =>
      sdk.run(
        () => runtime.execute(parseCommand(command)) as Promise<RequestRecord>,
      ),
    recovery: () => runtime.snapshot().recovery,
    /** The messages that were written to the connection. */
    written: () => sdk.sent.filter(({ tag }) => tag === 'message').length,
    async close() {
      await runtime.close();
      await sdk.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
