import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync } from 'node:fs';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { proto, WAMessage } from 'baileys';
import { socketPath } from '../../src/paths.js';
import { rpc } from '../../src/rpc.js';
import { Store } from '../../src/store.js';
import type { RequestRecord } from '../../src/store.js';
import { image } from './media-files.js';
import type { Orders, Uploads } from './media-runtime.js';

export const temporary = () => mkdtempSync(join(tmpdir(), 'stream-'));
export const jid = '12025550101@s.whatsapp.net';
export const group = '120363000000000001@g.us';
/** As the SDK writes them: with this device. */
const account = {
  id: '12025550199:39@s.whatsapp.net',
  lid: '123450099:39@lid',
};
export const received = (
  id: string,
  message: WAMessage['message'] = image(id),
): WAMessage => ({
  key: { remoteJid: jid, id, fromMe: false },
  messageTimestamp: 1700000000,
  message: message!,
});

/** A fictional photo, and the request that announces it. */
export const photo = Buffer.alloc(200_000, 'fictional photo ');
export const request = (file: Buffer) => ({
  command: 'send-media',
  jid,
  key: 'photo-1',
  kind: 'image',
  mime: 'image/jpeg',
  bytes: file.length,
  sha256: createHash('sha256').update(file).digest('hex'),
});

/** The file as a client sends it: blocks, and an empty one at the end. */
export function blocks(file: Buffer, size = 65536): Buffer {
  const parts: Buffer[] = [];
  for (let at = 0; at <= file.length; at += size) {
    const part = file.subarray(at, at + size);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.length);
    parts.push(length, part);
  }
  if (file.length % size) parts.push(Buffer.alloc(4));
  return Buffer.concat(parts);
}

type Told = {
  uploading?: true;
  routing?: string;
  done?: number;
  sent?: string;
  to?: string;
  content?: proto.IMessage;
  asked?: string;
  cancelled?: string;
  taken?: number;
  reupload?: string;
};

/** A real daemon whose WhatsApp only has generated files. */
export async function daemon(ids: string[], others: WAMessage[] = []) {
  const directory = temporary();
  const seed = new Store(directory);
  for (const message of [...ids.map((id) => received(id)), ...others])
    seed.observeMessage(message);
  seed.observeMessage(
    received('once', { viewOnceMessageV2: { message: image('once') } }),
  );
  seed.observeMessage(received('text', { conversation: 'Fictional text' }));
  seed.set('auth', 'creds', { me: account });
  seed.observeMessage({
    ...received('own', { conversation: 'Fictional own text' }),
    key: {
      remoteJid: group,
      id: 'own',
      fromMe: true,
      participant: account.id,
    },
  });
  seed.close();
  const child: ChildProcess = spawn(
    process.execPath,
    [
      '--import',
      './dist/test/fixtures/media-hooks.js',
      'dist/src/daemon.js',
      '--data-dir',
      directory,
      '--offline',
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  const told: Told[] = [];
  let stderr = '';
  child.stderr!.on('data', (chunk) => (stderr += String(chunk)));
  child.on('message', (message) => told.push(message as Told));
  const until = async (found: (message: Told) => boolean): Promise<Told> => {
    for (let turn = 0; turn < 500; turn++) {
      const message = told.find(found);
      if (message) return message;
      await delay(10);
    }
    return assert.fail(`Not told in time: ${JSON.stringify(told)}`);
  };
  await until((message) => 'ready' in message);
  while (!readdirSync(directory).includes('control.sock')) await delay(10);
  let orders = 0;
  return {
    directory,
    told,
    until,
    /** Tells WhatsApp's side what to do, and waits until it did. */
    order: async (what: Orders) => {
      const order = ++orders;
      child.send({ ...what, order });
      await until(({ done }) => done === order);
    },
    stderr: () => stderr,
    ask: (messageId: string, extra: object = {}) =>
      client(directory, {
        command: 'download',
        jid,
        messageId,
        stream: true,
        ...extra,
      }),
    /** How WhatsApp answers the next uploads. */
    uploads: (how: Uploads) => child.send({ uploads: how }),
    send: (extra: object = {}) =>
      client(directory, { ...request(photo), ...extra }),
    request: (key: string) =>
      rpc(directory, { command: 'request', key }) as Promise<{
        data: RequestRecord | null;
      }>,
    kept: async () =>
      (
        (await rpc(directory, { command: 'media', action: 'status' })) as {
          data: { files: number };
        }
      ).data,
    status: () => rpc(directory, { command: 'status' }),
    stop: async () => {
      if (child.exitCode !== null) return;
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    },
  };
}

/** The other side of the framing, as any client would write it. */
export function client(directory: string, command: object) {
  const socket: Socket = connect(socketPath(directory));
  socket.write(`${JSON.stringify({ id: 'media', ...command })}\n`);
  const reader = socket[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let held = Buffer.alloc(0);
  const more = async () => {
    const next = await reader.next();
    if (next.done) return false;
    held = Buffer.concat([held, next.value]);
    return true;
  };
  const take = async (bytes: number) => {
    while (held.length < bytes) assert.ok(await more(), 'closed too early');
    const part = held.subarray(0, bytes);
    held = held.subarray(bytes);
    return part;
  };
  const line = async () => {
    while (!held.includes(10)) assert.ok(await more(), 'closed too early');
    return JSON.parse(String(await take(held.indexOf(10) + 1)));
  };
  return {
    socket,
    line,
    /** The other side closed, with nothing more to say. */
    ended: async () => !(await more()) && held.length === 0,
    async rest() {
      const hash = createHash('sha256');
      let bytes = 0;
      for (;;) {
        const length = (await take(4)).readUInt32BE();
        if (!length) break;
        bytes += length;
        hash.update(await take(length));
      }
      const last = await line();
      assert.equal(await more(), false);
      return { bytes, sha256: hash.digest('hex'), last };
    },
  };
}
