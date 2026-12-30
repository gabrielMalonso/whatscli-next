import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatFilters } from '../src/protocol.js';
import { Store } from '../src/store.js';
import { tempDir } from './helpers.js';

const chat = (i: number) => `90000000000010${i}@lid`;
const number = '12025550101@s.whatsapp.net';
const filters: ChatFilters[] = [
  { archived: 'not-true' },
  { unread: true },
  { pinned: true },
];

/** The chats of each filter, a page of two after the other. */
const pages = (store: Store): string[][] =>
  filters.map((filter) => {
    const jids: string[] = [];
    for (let page = ['']; page.length; jids.push(...page))
      page = store
        .chats(2, jids.length, { ...filter, withMessages: true })
        .map(({ jid }) => jid);
    return jids;
  });

const message = (store: Store, jid: string, at: number) =>
  store.observeMessage({
    key: { remoteJid: jid, id: `${jid} ${at}`, fromMe: false },
    messageTimestamp: at,
    message: { conversation: 'fictional' },
  });

const writes: [string, (store: Store) => void][] = [
  ['a new message', (store) => message(store, chat(1), 100)],
  ['a first message', (store) => message(store, chat(0), 1)],
  ['a pin', (store) => store.chatPins.changed(chat(2), true, 1, 1)],
  ['an archive', (store) => store.observeChat({ id: chat(3), archived: true })],
  ['a read', (store) => store.observeChat({ id: chat(4), unreadCount: 0 })],
  ['an unread', (store) => store.observeChat({ id: chat(4), unreadCount: 1 })],
  ['a deletion', (store) => store.observeChatDeletion(chat(5))],
  ['a joined number', (s) => s.observeMapping(number, chat(6), 'message-key')],
];

test('the pages after any write are those of a store that was just opened', (t) => {
  const directory = tempDir(t);
  let store = new Store(directory);
  store.observeChat({ id: chat(0), conversationTimestamp: 1, unreadCount: 1 });
  for (const [i, jid] of [1, 2, 3, 4, 5, 6]
    .map(chat)
    .concat(number)
    .entries()) {
    store.observeChat({ id: jid, unreadCount: 1 });
    message(store, jid, 10 + i);
  }
  for (const [name, write] of writes) {
    const before = pages(store);
    // Read inside a transaction, the list has the write; undone, it does not.
    assert.throws(
      () =>
        store.transaction(() => {
          write(store);
          assert.notDeepEqual(pages(store), before, name);
          throw new Error('fictional failure');
        }),
      /fictional failure/,
    );
    assert.deepEqual(pages(store), before, `${name}, rolled back`);
    write(store);
    const after = pages(store);
    assert.notDeepEqual(after, before, name);
    store.close();
    store = new Store(directory);
    assert.deepEqual(after, pages(store), name);
  }
  store.close();
});
