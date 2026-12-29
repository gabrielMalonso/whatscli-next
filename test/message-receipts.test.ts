import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BaileysEventMap } from 'baileys';
import { fixture, lid, pn, text } from './fixtures/send-runtime.js';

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
