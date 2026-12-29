import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unreadChats, unreadIn } from './unread.ts';

const row = (jid: string, listed = true) => ({
  jid,
  lastMessage: listed ? { id: 'x', fromMe: false } : null,
});

const countOf = (data: unknown) => {
  const { chats, more } = unreadChats(data)!;
  return { count: chats.length, more };
};

test('counts the chats the list shows', () => {
  const rows = [
    row('12025550101@s.whatsapp.net'),
    // One person's two chats are the runtime's to join, not the app's.
    row('9001@lid'),
    row('9003@lid', false),
    row('status@broadcast'),
  ];
  assert.deepEqual(countOf(rows), { count: 2, more: false });
});

test('a full page has more, and anything else is unknown', () => {
  const rows = Array.from({ length: 100 }, (_, index) => row(`${index}@lid`));
  assert.deepEqual(countOf(rows), { count: 100, more: true });
  for (const data of [null, {}, 'x', [1], [{ jid: 1 }]])
    assert.equal(unreadChats(data), null);
});

test('the count of several accounts is not whole without one of them', () => {
  const [some, full] = [
    { unread: { count: 2, more: false } },
    { unread: { count: 100, more: true } },
  ];
  assert.deepEqual(unreadIn([some, some]), { count: 4, more: false });
  assert.deepEqual(unreadIn([some, full]), { count: 102, more: true });
  assert.deepEqual(unreadIn([some, { unread: null }]), {
    count: 2,
    more: true,
  });
});
