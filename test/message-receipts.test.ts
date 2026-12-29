import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BaileysEventMap } from 'baileys';
import { fakeDaemon, runCli, tempDir } from './helpers.js';
import { bob, fixture, group, lid, pn, text } from './fixtures/send-runtime.js';

process.umask(0o077);
const base = 1700000000;
type Receipt = BaileysEventMap['message-receipt.update'][number]['receipt'];

// The counts of a group are in react.test.ts.
test('an own message in a direct chat has when it was delivered, read and played, once seen', async () => {
  const f = fixture({
    seed: (store) => store.observeMapping(pn, lid, 'lid-mapping.update'),
  });
  const seen = (
    id: string,
    times: Partial<Receipt>,
    from = lid,
    fromMe = true,
  ) =>
    f.ev.emit('message-receipt.update', [
      {
        key: { remoteJid: from, id, fromMe },
        receipt: { userJid: from.replace(/:\d+/, ''), ...times },
      },
    ]);
  const receipts = async (id: string) =>
    (await f.rows(lid)).find((row) => row.id === id)?.receipts;
  const at = (seconds: number) => (base + seconds) * 1000;
  try {
    // Before any receipt, one without a time, one of the account, and one of their message.
    assert.equal(await receipts('mine'), undefined);
    seen('mine', { receiptTimestamp: 0 });
    seen('mine', { readTimestamp: base + 1 }, '900000000000299@lid');
    seen('theirs', { readTimestamp: base + 1 }, lid, false);
    assert.equal(await receipts('mine'), undefined);
    assert.equal(await receipts('theirs'), undefined);
    // Read says nothing about when it was delivered.
    seen('mine', { readTimestamp: base + 90 });
    assert.deepEqual(await receipts('mine'), { readAt: at(90) });
    // One device of the person, under the number; a second device came later.
    seen('mine', { receiptTimestamp: base + 60 }, pn.replace('@', ':7@'));
    seen('mine', { receiptTimestamp: base + 70 });
    seen('mine', { readTimestamp: base + 95 });
    const both = { deliveredAt: at(60), readAt: at(90) };
    assert.deepEqual(await receipts('mine'), both);
    // An earlier one that arrives late is the first.
    seen('mine', { receiptTimestamp: base + 50 });
    seen('mine', { playedTimestamp: base + 99 });
    assert.deepEqual(await receipts('mine'), {
      deliveredAt: at(50),
      readAt: at(90),
      playedAt: at(99),
    });
    f.ev.emit('messages.delete', {
      keys: [{ remoteJid: lid, id: 'mine', fromMe: true }],
    });
    assert.equal(await receipts('mine'), undefined);

    // Sent from the phone: the SDK's buffer puts the receipt inside the message.
    const userReceipt = [{ userJid: lid, receiptTimestamp: base + 60 }];
    f.ev.emit('messages.upsert', {
      type: 'append',
      messages: [text(lid, 'phone', { fromMe: true }, { userReceipt })],
    });
    assert.deepEqual(await receipts('phone'), { deliveredAt: at(60) });

    // While the SDK buffers, as after a reconnection, the first times stay too.
    const buffered = text(lid, 'buffered', { fromMe: true });
    const upsert = () =>
      f.ev.emit('messages.upsert', { type: 'append', messages: [buffered] });
    f.ev.buffer();
    upsert();
    for (const id of ['buffered', 'phone']) {
      seen(id, { receiptTimestamp: base + 40 });
      seen(id, { receiptTimestamp: base + 4000 });
      seen(id, { readTimestamp: base + 90 });
      seen(id, { readTimestamp: base + 5000 });
    }
    upsert();
    f.ev.flush();
    for (const id of ['buffered', 'phone'])
      assert.deepEqual(await receipts(id), {
        deliveredAt: at(40),
        readAt: at(90),
      });
  } finally {
    await f.close();
  }
});

test('who received a group message is told only when asked, and agrees with the numbers', async () => {
  const carol = '900000000000203@lid';
  const dave = '12025550104@s.whatsapp.net';
  const f = fixture({
    seed: (store) => store.observeMapping(pn, lid, 'lid-mapping.update'),
  });
  const seen = (userJid: string, times: object, id = 'mine') =>
    f.ev.emit('message-receipt.update', [
      {
        key: { remoteJid: group, id, fromMe: true, participant: userJid },
        receipt: { userJid, ...times },
      },
    ]);
  const ask = async (extra: object = {}) =>
    f.runtime.execute({
      command: 'messages',
      jid: group,
      limit: 100,
      offset: 0,
      ...extra,
    });
  const include = ['receipt-people' as const];
  type Row = { id: string; receipts?: { people?: object[] } };
  const mine = (rows: unknown) =>
    (rows as Row[]).find(({ id }) => id === 'mine')?.receipts;
  try {
    assert.equal(mine(await ask({ include })), undefined);
    // Fewer LIDs than numbers, and then more: the pair is one person, under the LID.
    seen(pn, { readTimestamp: base });
    seen(lid, { receiptTimestamp: base });
    seen(dave, { receiptTimestamp: base });
    const people = [
      { jid: dave, read: false },
      { jid: lid, read: true },
    ];
    assert.deepEqual(mine(await ask()), { delivered: 2, read: 1 });
    assert.deepEqual(mine(await ask({ include })), {
      delivered: 2,
      read: 1,
      people,
    });
    seen(bob, { receiptTimestamp: base });
    seen(carol, { playedTimestamp: base });
    const all = {
      delivered: 4,
      read: 2,
      people: [
        ...people,
        { jid: bob, read: false },
        { jid: carol, read: true },
      ],
    };
    // In every form of the answer, and each `include` brings only its own.
    f.ev.emit('messages.upsert', {
      type: 'append',
      messages: [
        text(
          group,
          'photo',
          { fromMe: true },
          {
            messageTimestamp: base + 5,
            message: {
              imageMessage: {
                mimetype: 'image/jpeg',
                mediaKey: Buffer.alloc(32, 1),
                jpegThumbnail: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
              },
            },
          },
        ),
      ],
    });
    seen(bob, { receiptTimestamp: base }, 'photo');
    const photo = async (include?: string[]) => {
      const { messages } = (await ask({ has: 'media', include })) as {
        messages: (Row & { media: { thumbnail?: string } })[];
      };
      const [{ media, receipts }] = messages as [(typeof messages)[number]];
      return [media.thumbnail !== undefined, receipts!.people !== undefined];
    };
    assert.deepEqual(await photo(), [false, false]);
    assert.deepEqual(await photo(['receipt-people']), [false, true]);
    assert.deepEqual(await photo(['media-preview']), [true, false]);
    assert.deepEqual(await photo(['media-preview', 'receipt-people']), [
      true,
      true,
    ]);
    for (const extra of [{}, { afterId: null }, { beforeId: 'photo' }]) {
      const read = async (more: object) => {
        const data = await ask({ ...extra, ...more });
        return mine(
          Array.isArray(data) ? data : (data as { messages: Row[] }).messages,
        );
      };
      assert.deepEqual(await read({ include }), all);
      assert.equal((await read({}))!.people, undefined);
    }
    // Of a message of another person, and of a direct chat, it says nothing more.
    seen(bob, { receiptTimestamp: base }, 'theirs');
    const rows = (await ask({ include })) as Row[];
    assert.equal(rows.filter(({ receipts }) => receipts).length, 2);
    f.ev.emit('message-receipt.update', [
      {
        key: { remoteJid: lid, id: 'mine', fromMe: true },
        receipt: { userJid: lid, readTimestamp: base },
      },
    ]);
    assert.deepEqual(mine(await ask({ include, jid: lid })), {
      readAt: base * 1000,
    });
    f.ev.emit('messages.delete', {
      keys: [{ remoteJid: group, id: 'mine', fromMe: true }],
    });
    assert.equal(mine(await ask({ include })), undefined);
  } finally {
    await f.close();
  }
});

test('--include receipt-people reaches the runtime in each form of messages', async (t) => {
  const directory = tempDir(t);
  const { requests } = await fakeDaemon(t, directory, () => ({
    ok: true,
    data: [],
  }));
  const run = (...args: string[]) =>
    runCli(directory, ['messages', '--jid', group, ...args]);
  const include = ['--include', 'receipt-people'];
  for (const form of [[], ['--after', 'none'], ['--has', 'links']]) {
    await run(...form);
    await run(...form, ...include);
  }
  assert.deepEqual(
    requests.map(({ include }) => include),
    [
      undefined,
      ['receipt-people'],
      undefined,
      ['receipt-people'],
      undefined,
      ['receipt-people'],
    ],
  );
  // A client of the socket gets it; in a terminal it would be noise.
  const refused = await run('--include', 'media-preview');
  assert.equal(refused.code, 1);
  assert.equal(requests.length, 6);
});
