import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from './model.ts';
import type { Opened } from './opened.ts';
import { wayTo } from './way.ts';

const chat = (account: string, ...jids: string[]) =>
  ({
    type: 'chat',
    key: `${account} ${jids[0]}`,
    account,
    chat: { jids },
  }) as unknown as Item;
const found = (jid: string, id: string) =>
  ({
    type: 'found',
    key: `found ${id}`,
    account: 'one',
    found: { jid, brief: { id } },
  }) as unknown as Item;
const open = (account: string, jid: string, messageId: string | null = null) =>
  ({
    account,
    jid,
    jids: [jid],
    messageId,
    title: '',
    turn: 1,
  }) satisfies Opened;

test('a chat comes from the side it is at in the list', () => {
  const items = [chat('one', 'a', 'a2'), chat('two', 'a'), chat('one', 'b')];
  assert.equal(wayTo(items, open('one', 'a2'), open('one', 'b')), 'down');
  assert.equal(wayTo(items, open('one', 'b'), open('two', 'a')), 'up');
  // Of another account, or gone from the list, it is not there.
  assert.equal(wayTo(items, open('two', 'b'), open('one', 'a')), 'aside');
  assert.equal(wayTo(items, open('one', 'a'), open('one', 'a2')), 'aside');
});

test('among found messages, the message says the place', () => {
  const items = [chat('one', 'a'), found('b', '1'), found('a', '2')];
  assert.equal(
    wayTo(items, open('one', 'b', '1'), open('one', 'a', '2')),
    'down',
  );
  assert.equal(wayTo(items, open('one', 'b', '1'), open('one', 'a')), 'up');
});
