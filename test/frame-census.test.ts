import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { binaryNodeToString } from 'baileys';
import type { BinaryNode, WASocket } from 'baileys';
import { frameCensus, shapeFromXml } from '../src/frame-census.js';
import type { FrameRecord } from '../src/frame-census.js';
import { createRuntime } from '../src/runtime.js';

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'wcn-census-'));
const pn = '12025550101@s.whatsapp.net';
const lid = '123450001@lid';

const message: BinaryNode = {
  tag: 'message',
  attrs: {
    from: pn,
    id: 'FICTIONAL_ID',
    type: 'text',
    t: '1700000000',
    participant: lid,
  },
  content: [
    {
      tag: 'enc',
      attrs: { v: '2', type: 'pkmsg' },
      content: new Uint8Array([1, 2, 3]),
    },
  ],
};
const preview: BinaryNode = {
  tag: 'ib',
  attrs: { from: 's.whatsapp.net' },
  content: [
    {
      tag: 'offline_preview',
      attrs: { count: '120', message: '80', receipt: '40', t: '1700000000' },
    },
  ],
};

const leaks = (records: FrameRecord[]) =>
  JSON.stringify(records).match(/12025550101|123450001|FICTIONAL_ID|AQID/g);

test('inbound frames keep only envelope tags and allowlisted technical attributes', () => {
  const records: FrameRecord[] = [];
  const census = frameCensus((r) => records.push(r));
  census.inbound(message);
  census.inbound(preview);
  census.inbound(new Uint8Array([9]));
  assert.deepEqual(records, [
    {
      level: 'frame',
      dir: 'in',
      tag: 'message',
      type: 'text',
      children: 'enc(type=pkmsg)',
    },
    {
      level: 'frame',
      dir: 'in',
      tag: 'ib',
      children: 'offline_preview(count=120,message=80,receipt=40)',
    },
  ]);
  assert.equal(leaks(records), null);
});

test('outbound trace strings are parsed to the same envelope without content', () => {
  const records: FrameRecord[] = [];
  const census = frameCensus((r) => records.push(r));
  const ack: BinaryNode = {
    tag: 'ack',
    attrs: { id: 'FICTIONAL_ID', to: pn, class: 'message', participant: lid },
  };
  const batch: BinaryNode = {
    tag: 'ib',
    attrs: {},
    content: [{ tag: 'offline_batch', attrs: { count: '100' } }],
  };
  census.outbound(binaryNodeToString(ack));
  census.outbound(binaryNodeToString(batch));
  census.outbound(binaryNodeToString(message));
  census.outbound({ not: 'a string' });
  assert.deepEqual(records, [
    { level: 'frame', dir: 'out', tag: 'ack', class: 'message' },
    {
      level: 'frame',
      dir: 'out',
      tag: 'ib',
      children: 'offline_batch(count=100)',
    },
    { level: 'frame', dir: 'out', tag: 'message', type: 'text' },
  ]);
  assert.equal(leaks(records), null);
  assert.equal(shapeFromXml('not xml'), undefined);
});

test('the census is bounded and reports reaching its limit once', () => {
  const records: FrameRecord[] = [];
  let exhausted = 0;
  const census = frameCensus(
    (r) => records.push(r),
    2,
    () => exhausted++,
  );
  for (let i = 0; i < 5; i++) census.inbound(preview);
  assert.equal(records.length, 2, 'the marker counts within the limit');
  assert.equal(exhausted, 1);
  assert.deepEqual(records[1], {
    level: 'frame',
    event: 'census-limit-reached',
    limit: 2,
  });
});

test('digits, IDs and unknown ib attributes never pass the field shapes', () => {
  const records: FrameRecord[] = [];
  const census = frameCensus((r) => records.push(r));
  census.inbound({
    tag: 'notification',
    attrs: {
      type: '12025550101',
      class: 'FICTIONAL_ID',
      code: '12025550101',
      offline: '0',
    },
    content: [{ tag: 'user12025550101', attrs: { type: 'abc123' } }],
  });
  census.inbound({
    tag: 'ib',
    attrs: {},
    content: [
      {
        tag: 'dirty',
        attrs: { id: '12025550101', t: '1700000000', jid: pn, count: '7' },
      },
    ],
  });
  assert.deepEqual(records, [
    {
      level: 'frame',
      dir: 'in',
      tag: 'notification',
      offline: '0',
      children: 'unknown',
    },
    { level: 'frame', dir: 'in', tag: 'ib', children: 'dirty(count=7)' },
  ]);
  assert.equal(leaks(records), null);
});

test('lowercase names and unknown tags never pass the vocabularies', () => {
  const records: FrameRecord[] = [];
  const census = frameCensus((r) => records.push(r));
  census.inbound({
    tag: 'maria',
    attrs: { type: 'maria', class: 'silva', xmlns: 'joana' },
    content: [{ tag: 'paciente', attrs: { type: 'consulta' } }],
  });
  assert.deepEqual(records, [
    { level: 'frame', dir: 'in', tag: 'unknown', children: 'unknown' },
  ]);
});

test('a quote in a copied ID cannot forge or override ack attributes', () => {
  const records: FrameRecord[] = [];
  const census = frameCensus((r) => records.push(r));
  census.outbound(
    binaryNodeToString({
      tag: 'ack',
      attrs: { id: "x' class='status", to: pn, class: 'message' },
    }),
  );
  census.outbound(
    binaryNodeToString({
      tag: 'ack',
      attrs: { id: "x' type='secretword", to: pn, class: 'status' },
    }),
  );
  census.outbound(
    binaryNodeToString({
      tag: 'ack',
      attrs: { id: "x' count='123456", to: pn, class: 'status' },
    }),
  );
  census.outbound(
    binaryNodeToString({
      tag: 'receipt',
      attrs: { id: "x' code='123' offline='9", to: pn, type: 'read' },
    }),
  );
  assert.deepEqual(records, [
    { level: 'frame', dir: 'out', tag: 'ack' },
    { level: 'frame', dir: 'out', tag: 'ack', class: 'status' },
    { level: 'frame', dir: 'out', tag: 'ack', class: 'status' },
    { level: 'frame', dir: 'out', tag: 'receipt', type: 'read' },
  ]);
  assert.equal(JSON.stringify(records).includes('123'), false);
  assert.equal(JSON.stringify(records).includes('secretword'), false);
});

test('content cannot forge outbound attributes or children', () => {
  const records: FrameRecord[] = [];
  const census = frameCensus((r) => records.push(r));
  const forged = "\n\t\t<secretword class='secretword' count='12025550101'/>";
  census.outbound(
    binaryNodeToString({
      tag: 'presence',
      attrs: { name: 'x' + forged, type: 'available' },
    }),
  );
  census.outbound(
    binaryNodeToString({
      tag: 'iq',
      attrs: { xmlns: 'status', type: 'set' },
      content: [{ tag: 'status', attrs: {}, content: 'hello' + forged }],
    }),
  );
  census.outbound(
    binaryNodeToString({
      tag: 'message',
      attrs: { id: 'a', type: 'text' },
      content: 'y' + forged,
    }),
  );
  assert.deepEqual(records, [
    { level: 'frame', dir: 'out', tag: 'presence' },
    { level: 'frame', dir: 'out', tag: 'iq', type: 'set', xmlns: 'status' },
    { level: 'frame', dir: 'out', tag: 'message', type: 'text' },
  ]);
  assert.equal(JSON.stringify(records).includes('secretword'), false);
});

test('the runtime feeds socket frames and the SDK send trace to the census only when enabled', async () => {
  for (const enabled of [true, false]) {
    const records: FrameRecord[] = [];
    let config: Parameters<typeof makeSocket>[0] | undefined;
    const ws = new EventEmitter();
    function makeSocket(options: {
      logger: {
        trace: (o: object) => void;
        info: (m: string) => void;
        level: string;
      };
    }) {
      config = options;
      const ev = new EventEmitter();
      const socketWs = Object.assign(ws, { isClosed: false });
      return {
        ev,
        ws: socketWs,
        end: async () => {
          socketWs.isClosed = true;
          socketWs.emit('close');
          ev.emit('connection.update', { connection: 'close' });
        },
      } as unknown as WASocket;
    }
    const runtime = createRuntime(
      {
        dataDir: temporary(),
        connect: true,
        ...(enabled
          ? { frameCensus: (r: FrameRecord) => records.push(r) }
          : {}),
      },
      makeSocket as never,
    );
    try {
      runtime.start();
      assert.equal(config!.logger.level, enabled ? 'trace' : 'warn');
      ws.emit('frame', preview);
      config!.logger.trace({
        xml: binaryNodeToString(preview),
        msg: 'xml send',
      });
      config!.logger.info('FICTIONAL_PRIVATE_INFO ' + pn);
      assert.deepEqual(
        records.map((r) => r.dir),
        enabled ? ['in', 'out'] : [],
      );
      assert.equal(leaks(records), null);
    } finally {
      await runtime.close();
    }
  }
});

test('an exhausted census returns the SDK logger to warn', async () => {
  let config: { logger: { level: string } } | undefined;
  const ws = Object.assign(new EventEmitter(), { isClosed: false });
  const ev = new EventEmitter();
  const runtime = createRuntime(
    { dataDir: temporary(), connect: true, frameCensus: () => {} },
    ((options: { logger: { level: string } }) => {
      config = options;
      return {
        ev,
        ws,
        end: async () => {
          ws.isClosed = true;
          ws.emit('close');
          ev.emit('connection.update', { connection: 'close' });
        },
      } as unknown as WASocket;
    }) as never,
  );
  try {
    runtime.start();
    assert.equal(config!.logger.level, 'trace');
    for (let i = 0; i < 3000; i++) ws.emit('frame', preview);
    assert.equal(config!.logger.level, 'warn');
  } finally {
    await runtime.close();
  }
});
