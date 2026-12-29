import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BinaryNode, WASocket } from 'baileys';
import { dispatchRequest } from '../src/dispatch.js';
import { object } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { tempDir } from './helpers.js';

process.umask(0o077);
const phone = '12025550199';
const linked = {
  me: { id: `${phone}:1@s.whatsapp.net` },
  account: { details: Buffer.from('FICTIONAL_ACCOUNT') },
};

function fixture(t: TestContext) {
  const directory = tempDir(t, 'pairing-');
  const ev = new EventEmitter();
  const ws = Object.assign(new EventEmitter(), { isClosed: false });
  const asked: BinaryNode[] = [];
  let answer = (): Promise<unknown> => Promise.resolve({ tag: 'iq' });
  let sockets = 0;
  const end = async (error?: Error) => {
    if (ws.isClosed) return;
    ws.isClosed = true;
    ws.emit('close');
    ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error, date: new Date() },
    });
  };
  const runtime = createRuntime({ dataDir: directory, connect: true }, () => {
    sockets++;
    return {
      ev,
      ws,
      end,
      fetchPrivacySettings: async () => ({}),
      query: (node: BinaryNode) => {
        asked.push(node);
        return answer();
      },
    } as unknown as WASocket;
  });
  t.after(() => runtime.close());
  const ask = async (command: object, overSocket = true) => {
    const { response } = await dispatchRequest(
      runtime,
      JSON.stringify({ id: 'fictional', ...command }),
      overSocket ? { streamUntil: new AbortController().signal } : {},
    );
    return response as Record<string, unknown> & {
      data?: Record<string, unknown>;
    };
  };
  runtime.start();
  return {
    ask,
    asked,
    directory,
    emit: (name: string, value: unknown) => ev.emit(name, value),
    end,
    onQuery: (next: () => Promise<unknown>) => {
      answer = next;
    },
    recovery: () => runtime.snapshot().recovery,
    sockets: () => sockets,
  };
}

test('a client of the socket gets the QR itself, which leaves no file and is not in stdout', async (t) => {
  const f = fixture(t);
  assert.equal(
    (await f.ask({ command: 'pair-qr', inline: true })).code,
    'PRECONDITION_FAILED',
  );
  f.emit('connection.update', { qr: 'FICTIONAL_QR_1' });
  const before = readdirSync(f.directory);
  const first = await f.ask({ command: 'pair-qr', inline: true });
  assert.equal(first.data?.sensitive, true);
  assert.equal('imagePath' in first.data!, false);
  const png = Buffer.from(String(first.data?.png), 'base64');
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  assert.deepEqual(readdirSync(f.directory), before);

  // The next one is another image, and asking again for the same one is not.
  const again = await f.ask({ command: 'pair-qr', inline: true });
  assert.equal(again.data?.png, first.data?.png);
  f.emit('connection.update', { qr: 'FICTIONAL_QR_2' });
  const next = await f.ask({ command: 'pair-qr', inline: true });
  assert.notEqual(next.data?.png, first.data?.png);

  // The probe answers on stdout.
  const refused = await f.ask({ command: 'pair-qr', inline: true }, false);
  assert.equal(refused.code, 'INVALID_ARGUMENT');
  assert.equal(
    (await f.ask({ command: 'pair-qr', inline: 1 })).code,
    'INVALID_ARGUMENT',
  );
  // Agents still get a path, and never the image.
  const path = await f.ask({ command: 'pair-qr' });
  assert.match(String(path.data?.imagePath), /pairing-.*\.png$/);
  assert.equal('png' in path.data!, false);

  f.emit('creds.update', linked);
  assert.equal(
    (await f.ask({ command: 'pair-qr', inline: true })).code,
    'PRECONDITION_FAILED',
  );
});

test('unlinking needs the number of the account, asks WhatsApp once and connects no more', async (t) => {
  const f = fixture(t);
  assert.equal(
    (await f.ask({ command: 'unlink', phone })).code,
    'ACCOUNT_MISMATCH',
  );
  f.emit('creds.update', linked);
  assert.equal(
    (await f.ask({ command: 'unlink', phone })).code,
    'PRECONDITION_FAILED',
  );
  f.emit('connection.update', { connection: 'open' });
  assert.equal((await f.ask({ command: 'unlink' })).code, 'INVALID_ARGUMENT');
  assert.equal(
    (await f.ask({ command: 'unlink', phone: '12025550100' })).code,
    'ACCOUNT_MISMATCH',
  );
  assert.equal(
    (await f.ask({ command: 'unlink', phone }, false)).code,
    'INVALID_ARGUMENT',
  );
  assert.equal(f.asked.length, 0);

  const done = await f.ask({ command: 'unlink', phone });
  assert.deepEqual(done.data, { unlinked: true });
  assert.deepEqual(f.asked, [
    {
      tag: 'iq',
      attrs: { to: '@s.whatsapp.net', type: 'set', xmlns: 'md' },
      content: [
        {
          tag: 'remove-companion-device',
          attrs: { jid: linked.me.id, reason: 'user_initiated' },
        },
      ],
    },
  ]);
  const { state, reason } = f.recovery();
  assert.deepEqual([state, reason], ['intervention-required', 'logged-out']);
  // Nothing local is erased.
  const status = await f.ask({ command: 'status' });
  assert.equal(status.data?.accountJid, linked.me.id);

  const again = await f.ask({ command: 'unlink', phone });
  assert.deepEqual(again.data, { unlinked: true, alreadyUnlinked: true });
  assert.equal(f.asked.length, 1);
  assert.equal(f.sockets(), 1);
});

test('without the answer of WhatsApp, only a connection it ended for that says the device is out', async (t) => {
  const closed = (statusCode: number) =>
    Object.assign(new Error('PRIVATE_SDK_ERROR'), { output: { statusCode } });
  const out = fixture(t);
  out.emit('creds.update', linked);
  out.emit('connection.update', { connection: 'open' });
  out.onQuery(async () => {
    setImmediate(() => void out.end(closed(401)));
    // The SDK forgets who waits for an answer when the connection ends.
    return new Promise(() => {});
  });
  const done = await out.ask({ command: 'unlink', phone });
  assert.deepEqual(done.data, { unlinked: true });

  const lost = fixture(t);
  lost.emit('creds.update', linked);
  lost.emit('connection.update', { connection: 'open' });
  lost.onQuery(async () => {
    await lost.end(closed(428));
    throw new Error('PRIVATE_SDK_ERROR');
  });
  const unknown = await lost.ask({ command: 'unlink', phone });
  assert.equal(unknown.code, 'UNKNOWN');
  assert.equal(object(unknown.details).reason, 'unlink-unconfirmed');
  assert.doesNotMatch(JSON.stringify(unknown), /PRIVATE_/);
  // It connects again by itself, and then says.
  assert.equal(lost.recovery().state, 'waiting-retry');
});
