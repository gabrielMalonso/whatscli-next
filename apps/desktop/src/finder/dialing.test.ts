import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from '../list/items.ts';
import type { ChatRow } from '../list/rows.ts';
import { dialsOf } from './dialing.ts';

// Fictional accounts and numbers.
const [one, other] = ['5561900000100', '5521900000100'];
const phone = '+5511987654321';

const chat = (phone: string, account?: string): Item => ({
  type: 'chat',
  key: phone,
  chat: { jid: 'a@lid', phone } as ChatRow,
  ...(account && { account }),
});

test('a number is offered to each account that has no chat with it on the list', () => {
  const offered = (query: string, items: Item[], accounts = [one, other]) =>
    dialsOf(query, accounts, items).map(({ account, phone }) => [
      account,
      phone,
    ]);
  assert.deepEqual(offered('11 98765-4321', []), [
    [one, phone],
    [other, phone],
  ]);
  // Also under the other spelling, and only for the account that has the chat.
  assert.deepEqual(offered('11 98765-4321', [chat('+551187654321', one)]), [
    [other, phone],
  ]);
  // In the list of one account no row says whose it is.
  assert.deepEqual(offered('11 98765-4321', [chat(phone)], [one]), []);
  // Nobody begins a chat with the account itself.
  assert.deepEqual(offered('61 90000-0100', []), [[other, `+${one}`]]);
  assert.deepEqual(offered('Oficina', []), []);
  // Each account gives its own area code.
  assert.deepEqual(offered('98765-4321', []), [
    [one, '+5561987654321'],
    [other, '+5521987654321'],
  ]);
});
