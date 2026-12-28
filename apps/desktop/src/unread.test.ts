import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countUnread } from './unread.ts';

const row = (jid: string, listed = true) => ({
  jid,
  lastMessage: listed ? { id: 'x', fromMe: false } : null,
});

test('counts the chats the list shows', () => {
  const rows = [
    row('12025550101@s.whatsapp.net'),
    // One person's two chats are the runtime's to join, not the app's.
    row('9001@lid'),
    row('9003@lid', false),
    row('status@broadcast'),
  ];
  assert.deepEqual(countUnread(rows), { count: 2, more: false });
});

test('a full page has more, and anything else is unknown', () => {
  const rows = Array.from({ length: 100 }, (_, index) => row(`${index}@lid`));
  assert.deepEqual(countUnread(rows), { count: 100, more: true });
  for (const data of [null, {}, 'x', [1], [{ jid: 1 }]])
    assert.equal(countUnread(data), null);
});
