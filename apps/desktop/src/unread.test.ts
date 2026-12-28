import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countUnread } from './unread.ts';

const row = (jid: string, contact: object | null = null, listed = true) => ({
  jid,
  contact,
  lastMessage: listed ? { id: 'x', fromMe: false } : null,
});

test('counts the chats the list shows', () => {
  const phone = '+12025550101';
  const rows = [
    row('12025550101@s.whatsapp.net', { phone, mapping: 'known' }),
    row('9001@lid', { phone, mapping: 'known' }),
    row('9002@lid', { phone: null, mapping: 'unknown' }),
    row('9003@lid', { phone: null, mapping: 'unknown' }, false),
    row('status@broadcast'),
  ];
  assert.deepEqual(countUnread(rows), { count: 2, more: false });
});

test('joins two chats only under a known mapping', () => {
  const phone = '+12025550101';
  for (const mapping of ['unknown', 'conflict', undefined])
    assert.equal(
      countUnread([
        row('12025550101@s.whatsapp.net', { phone, mapping }),
        row('9001@lid', { phone, mapping }),
      ])?.count,
      2,
    );
});

test('a full page has more, and anything else is unknown', () => {
  const rows = Array.from({ length: 100 }, (_, index) => row(`${index}@lid`));
  assert.deepEqual(countUnread(rows), { count: 100, more: true });
  for (const data of [null, {}, 'x', [1], [{ jid: 1 }]])
    assert.equal(countUnread(data), null);
});
