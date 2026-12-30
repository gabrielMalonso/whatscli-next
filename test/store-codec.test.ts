import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BufferJSON, initAuthCreds, makeEventBuffer, proto } from 'baileys';
import type { AuthenticationCreds, SignalDataSet, WASocket } from 'baileys';
import * as fc from 'fast-check';
import { pino } from 'pino';
import { sqliteAuth } from '../src/auth.js';
import { createRuntime } from '../src/runtime.js';
import { decode, encode } from '../src/store-codec.js';
import { Store } from '../src/store.js';
import { tempDir } from './helpers.js';

process.umask(0o077);
const reviver = (text: string): unknown =>
  JSON.parse(text, BufferJSON.reviver) as unknown;

/** The same values, prototypes and order of keys as with the reviver of the pinned SDK. */
function assertAsReviver(text: string): void {
  const expected = reviver(text);
  const actual = decode<unknown>(text);
  assert.deepStrictEqual(actual, expected, text);
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), text);
}

const AQI = { type: 'Buffer', data: 'AQI=' };

test('decode restores bytes in every way that JSON can write them', () => {
  for (const [text, bytes] of [
    ['{"type":"Buffer","data":"AQI="}', [1, 2]],
    ['{"data":"AQI=","other":{"0":1},"type":"Buffer"}', [1, 2]],
    ['{ "type" :\n"Buffer" , "data" : "AQI=" }', [1, 2]],
    [String.raw`{"type":"\u0042uffer","data":"AQI="}`, [1, 2]],
    [String.raw`{"t\u0079pe":"Buffer","data":"AQI="}`, [1, 2]],
    ['{"type":"Buffer","data":""}', []],
    ['{"0":1,"1":255}', [1, 255]],
    ['{"1":2,"0":1}', [1, 2]],
    ['{"1":2,"0":300,"0":1}', [1, 2]],
    ['{ "0" \t\r\n: 1 }', [1]],
    [String.raw`{"\u0030":1}`, [1]],
    ['{"0":-0,"1":1e2,"2":3.0}', [0, 100, 3]],
  ] as const) {
    assert.deepStrictEqual(decode(text), Buffer.from(bytes), text);
    for (const around of [
      text,
      `[${text},[${text}]]`,
      `{"a":{"b":${text}}}`,
      `{"__proto__":${text}}`,
      `{"__proto__":{"a":${text}}}`,
      `{"type":"Buffer","data":${text}}`,
      `{"0":${text},"1":2}`,
    ])
      assertAsReviver(around);
  }
});

test('decode leaves alone what only looks like bytes', () => {
  for (const value of [
    null,
    true,
    0,
    '',
    'Buffer',
    [],
    {},
    [1, 2],
    ['Buffer', { type: 'Buffer' }],
    { type: 'Buffer', data: [1, 2] },
    { type: 'buffer', data: 'AQI=' },
    { 0: 256 },
    { 0: -1 },
    { 0: 1.5 },
    { 0: '1' },
    { 0: 1, 2: 1 },
    { 0: 1, a: 1 },
    { '00': 1 },
    // An earlier SDK took this one as bytes.
    { 1: 1 },
    { fileLength: '0', other: { a: 'Buffer', type: 'x' } },
    { conversation: `"Buffer" {"0":1} ${JSON.stringify(AQI)} \u0001 \\u0030` },
  ]) {
    const text = JSON.stringify(value);
    assert.deepStrictEqual(decode(text), value, text);
    assertAsReviver(text);
  }
  assert.ok(Object.is(decode('-0'), -0));
  for (const text of ['', '{', '{"0":1', 'undefined'])
    assert.throws(() => decode(text), SyntaxError);
});

/** Any JSON text, and not only those of `JSON.stringify`: space, escapes, order, repeated keys. */
const space = fc.constantFrom('', '', '', ' ', '\n\t');
const written = (string: fc.Arbitrary<string>) =>
  fc
    .tuple(string, fc.constantFrom('plain', 'plain', 'escaped'))
    .map(([value, how]) =>
      how === 'plain'
        ? JSON.stringify(value)
        : `"${Array.from({ length: value.length }, (_, i) => `\\u${value.charCodeAt(i).toString(16).padStart(4, '0')}`).join('')}"`,
    );
const key = written(
  fc.oneof(
    { weight: 6, arbitrary: fc.constantFrom('0', '1', '2', 'type', 'data') },
    { weight: 1, arbitrary: fc.constantFrom('__proto__', '00', '-1', '') },
    { weight: 1, arbitrary: fc.string({ maxLength: 4 }) },
  ),
);
const text = written(
  fc.oneof(
    { weight: 3, arbitrary: fc.constant('Buffer') },
    { weight: 2, arbitrary: fc.base64String({ maxLength: 8 }) },
    {
      weight: 1,
      arbitrary: fc.constantFrom('"Buffer"', '{"0":1}', '0', '\\u0030'),
    },
    { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 6 }) },
  ),
);
const number = fc.oneof(
  { weight: 4, arbitrary: fc.nat(255).map(String) },
  {
    weight: 1,
    arbitrary: fc.constantFrom('-0', '256', '-1', '1.5', '1e2', '3.0'),
  },
);
type Member = [key: string, value: string];
const plain = (value: string) => written(fc.constant(value));
/** The members of an object that the reviver takes, or nearly, in any order. */
const bytes: fc.Arbitrary<Member[]> = fc
  .oneof(
    fc
      .tuple(plain('type'), plain('Buffer'), plain('data'), text)
      .map(([type, buffer, data, value]): Member[] => [
        [type, buffer],
        [data, value],
      ]),
    fc
      .tuple(plain('0'), number, plain('1'), number)
      .map(([zero, first, one, second]): Member[] => [
        [zero, first],
        [one, second],
      ]),
  )
  .chain((members) =>
    fc.shuffledSubarray(members, { minLength: members.length }),
  );
const json = fc.letrec<{ any: string; object: string; members: Member[] }>(
  (tie) => ({
    any: fc.oneof(
      { depthSize: 'medium', withCrossShrink: true },
      { weight: 1, arbitrary: fc.constantFrom('null', 'true', 'false') },
      { weight: 1, arbitrary: number },
      { weight: 1, arbitrary: text },
      { weight: 6, arbitrary: tie('object') },
      {
        weight: 2,
        arbitrary: fc
          .tuple(space, fc.array(tie('any'), { maxLength: 3 }))
          .map(([gap, items]) => `[${gap}${items.join(`,${gap}`)}${gap}]`),
      },
    ),
    members: fc.array(
      fc.tuple(
        key,
        fc.oneof(
          { weight: 1, arbitrary: number },
          { weight: 1, arbitrary: text },
          { weight: 3, arbitrary: tie('any') },
        ),
      ),
      { maxLength: 4 },
    ),
    object: fc
      .tuple(
        space,
        space,
        fc.oneof(
          { weight: 2, arbitrary: bytes },
          { weight: 1, arbitrary: tie('members') },
          {
            weight: 1,
            arbitrary: fc
              .tuple(bytes, tie('members'))
              .map(([some, more]) => [...some, ...more]),
          },
        ),
      )
      .map(
        ([before, after, members]) =>
          `{${before}${members.map((member) => member.join(`${after}:${before}`)).join(`${after},${before}`)}${after}}`,
      ),
  }),
).any;

const holdsBytes = (value: unknown): boolean =>
  Buffer.isBuffer(value) ||
  (typeof value === 'object' &&
    value !== null &&
    Object.values(value).some(holdsBytes));

test('decode equals the reviver of the SDK over generated JSON texts', async () => {
  let restored = 0;
  const runs = 5000;
  await fc.assert(
    fc.property(json, (value) => {
      if (holdsBytes(reviver(value))) restored += 1;
      assertAsReviver(value);
    }),
    { seed: 20261230, numRuns: runs },
  );
  // The comparison says nothing about texts without bytes only.
  assert.ok(restored > runs / 4, `${restored} texts with bytes`);
});

test('decode equals the reviver of the SDK over what encode writes', async () => {
  await fc.assert(
    fc.property(
      fc.anything({
        withTypedArray: true,
        withNullPrototype: true,
        key: fc.oneof(fc.constantFrom('0', '1', 'type', 'data'), fc.string()),
        values: [
          fc.constant('Buffer'),
          fc.string(),
          fc.nat(300),
          fc.constant(null),
          fc.uint8Array({ maxLength: 4 }).map((bytes) => Buffer.from(bytes)),
        ],
      }),
      (value) => {
        let encoded = '';
        try {
          encoded = encode([value]);
        } catch {
          // The replacer of the SDK refuses a "Buffer" without data, so nothing is stored.
          fc.pre(false);
        }
        assertAsReviver(encoded);
      },
    ),
    { seed: 20261230, numRuns: 2000 },
  );
});

test('login credentials and Signal keys come back from the store as they were saved', async (t) => {
  const directory = tempDir(t);
  const bytes = (length: number, from: number) =>
    Buffer.from(Array.from({ length }, (_, i) => (from + i * 7) % 256));
  const creds: AuthenticationCreds = {
    ...initAuthCreds(),
    me: { id: '12025550199:1@s.whatsapp.net', name: '"Buffer" {"0":1} \u0001' },
    account: {
      details: bytes(20, 1),
      accountSignature: bytes(64, 2),
      accountSignatureKey: bytes(32, 3),
      deviceSignature: bytes(64, 4),
    },
    signalIdentities: [
      {
        identifier: { name: '900000000000299@lid', deviceId: 0 },
        identifierKey: bytes(33, 5),
      },
    ],
    routingInfo: bytes(8, 6),
  };
  const keys = {
    'pre-key': { 1: { public: bytes(32, 7), private: bytes(32, 8) } },
    session: { 'fictional.0': bytes(200, 9), 'empty.0': Buffer.alloc(0) },
    'sender-key': { 'group::fictional::0': bytes(90, 10) },
    'app-state-sync-version': {
      regular: {
        version: 3,
        hash: Buffer.alloc(128),
        indexValueMap: { 'AQI=': { valueMac: bytes(32, 11) } },
      },
    },
    'device-list': { '12025550101': ['0', '1'] },
    'app-state-sync-key': {
      AAAA: proto.Message.AppStateSyncKeyData.fromObject({
        keyData: bytes(32, 12),
        fingerprint: { rawId: 1, currentIndex: 0, deviceIndexes: [0, 1] },
        timestamp: 1700000000,
      }),
    },
  } satisfies SignalDataSet;

  const first = new Store(directory);
  const saved = sqliteAuth(first).state;
  sqliteAuth(first).save(creds);
  await saved.keys.set(keys);
  first.close();

  const second = new Store(directory);
  t.after(() => second.close());
  const { state } = sqliteAuth(second);
  // What was not set is not written, as before.
  assert.deepStrictEqual(state.creds, reviver(encode(creds)));
  assert.deepStrictEqual(state.creds.noiseKey, {
    public: Buffer.from(creds.noiseKey.public),
    private: Buffer.from(creds.noiseKey.private),
  });
  assert.deepStrictEqual(state.creds.account, creds.account);
  assert.deepStrictEqual(state.creds.signalIdentities, creds.signalIdentities);
  assert.deepStrictEqual(state.creds.routingInfo, creds.routingInfo);
  for (const [category, entries] of Object.entries(keys))
    assert.deepStrictEqual(
      await state.keys.get(category as keyof typeof keys, Object.keys(entries)),
      entries,
      category,
    );
});

test('login credentials and Signal keys never take the fast path of decode', async (t) => {
  const { reviver: original } = BufferJSON;
  // For each text read, the keys whose text, number or boolean the reviver got. JSON.parse gives
  // it all of them, and the fast path none.
  const texts: string[][] = [];
  const scalars: string[] = [];
  t.mock.method(BufferJSON, 'reviver', (key: string, value: unknown) => {
    if (typeof value !== 'object') scalars.push(key);
    if (key === '') texts.push(scalars.splice(0));
    return original(key, value) as unknown;
  });
  const directory = tempDir(t);
  const store = new Store(directory);
  store.set('auth', 'creds', {
    ...initAuthCreds(),
    me: { id: '12025550199:1@s.whatsapp.net' },
  });
  store.set('session', 'fictional.0', Buffer.from([1]));
  store.get('auth', 'creds');
  assert.ok(texts.pop()?.includes('registrationId'), 'Store.get');
  store.getMany('session', ['fictional.0']);
  assert.deepEqual(texts.pop(), ['type', 'data'], 'Store.getMany');
  store.close();

  const ev = makeEventBuffer(pino({ level: 'silent' }));
  let copied: string[] | undefined;
  const runtime = createRuntime({ dataDir: directory, connect: true }, () => {
    copied = texts.pop();
    return {
      ev,
      ws: { isClosed: true },
      end: () => ev.emit('connection.update', { connection: 'close' }),
    } as unknown as WASocket;
  });
  t.after(async () => {
    await runtime.close();
    ev.destroy();
  });
  texts.length = 0;
  runtime.start();
  assert.ok(copied?.includes('registrationId'), 'the copy for the socket');
  ev.emit('creds.update', { nextPreKeyId: 31 });
  assert.ok(
    texts.some((keys) => keys.join() === 'nextPreKeyId'),
    'the copy of an update',
  );
});
