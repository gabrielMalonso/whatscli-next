import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccountView } from '../accounts.ts';
import { Order } from './order.ts';

function setup() {
  let shown = ['1', '2', '3'];
  const asked: { accounts: string[]; end: (kept: boolean) => void }[] = [];
  const order = new Order(
    {
      snapshot: () => shown.map((account) => ({ account }) as AccountView),
      arrange: (accounts) => (shown = [...accounts]),
    },
    (accounts) =>
      new Promise((done, fail) => {
        asked.push({ accounts, end: (kept) => (kept ? done() : fail()) });
      }),
  );
  return { order, asked, shown: () => shown.join('') };
}
/** Lets what waits for an answer go on. */
const settle = () => new Promise((done) => setImmediate(done));

test('a new order shows at once, and of those that come meanwhile only the last is kept', async () => {
  const { order, asked, shown } = setup();
  void order.set(['2', '1', '3']);
  assert.equal(shown(), '213');
  await settle();
  void order.set(['2', '3', '1']);
  const last = order.set(['3', '2', '1']);
  assert.equal(shown(), '321');
  asked[0]!.end(true);
  await settle();
  asked[1]!.end(true);
  await last;
  assert.deepEqual(
    asked.map(({ accounts }) => accounts.join('')),
    ['213', '321'],
  );
  assert.equal(shown(), '321');
  assert.equal(order.failed.snapshot(), false);
});

test('an order that cannot be kept goes back to the one of the file, and says so', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { order, asked, shown } = setup();
  const first = order.set(['2', '1', '3']);
  await settle();
  asked[0]!.end(true);
  await first;
  const second = order.set(['2', '3', '1']);
  await settle();
  asked[1]!.end(false);
  await second;
  assert.equal(shown(), '213');
  assert.equal(order.failed.snapshot(), true);
  t.mock.timers.tick(10_000);
  assert.equal(order.failed.snapshot(), false);
});
