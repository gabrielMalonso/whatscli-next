import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mac } from '../conversation/typing.ts';
import type { Item } from './items.ts';
import { chatAt, firstChats, followHold, holdMs } from './numbers.ts';

const own = mac ? 'Meta' : 'Control';
const flag = mac ? 'metaKey' : 'ctrlKey';
const press = (type: string, key: string, more: object = {}) =>
  Object.assign(new Event(type), {
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    [flag]: true,
    ...more,
  });

test('the numbers show only while their key alone is held for a moment', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const target = new EventTarget();
  let shown = false;
  let changes = 0;
  const stop = followHold(target, (held) => {
    if (held !== shown) changes++;
    shown = held;
  });
  const send = (...event: Parameters<typeof press>) =>
    target.dispatchEvent(press(...event));
  const letGo = () => send('keyup', own, { [flag]: false });

  // Another key came first, and Ctrl stayed down.
  send('keydown', own);
  t.mock.timers.tick(holdMs - 1);
  send('keydown', 'c');
  send('keyup', 'c');
  t.mock.timers.tick(holdMs);
  letGo();
  // Let go too soon.
  send('keydown', own);
  letGo();
  t.mock.timers.tick(holdMs);
  // With another one.
  send('keydown', own, { shiftKey: true });
  t.mock.timers.tick(holdMs);
  letGo();
  assert.equal(changes, 0);

  send('keydown', own);
  t.mock.timers.tick(holdMs - 1);
  // The system repeats a key that is held.
  send('keydown', own, { repeat: true });
  t.mock.timers.tick(1);
  assert.equal(shown, true);
  // Several can be opened, one after the other.
  send('keydown', '1');
  send('keyup', '1');
  assert.equal(shown, true);
  letGo();
  assert.equal(shown, false);

  send('keydown', own);
  t.mock.timers.tick(holdMs);
  // Only something in the page lost the keyboard, such as the list.
  const inside = new Event('blur');
  Object.defineProperty(inside, 'target', { value: new EventTarget() });
  target.dispatchEvent(inside);
  assert.equal(shown, true);
  target.dispatchEvent(new Event('blur'));
  assert.equal(shown, false);
  stop();
  send('keydown', own);
  t.mock.timers.tick(holdMs);
  assert.equal(shown, false);
});

test('only chats count, nine at most, in the order of the list', () => {
  const items = Array.from({ length: 12 }, (_, index) => [
    { type: 'heading', key: `heading:${index}` },
    { type: index === 1 ? 'found' : 'chat', key: `${index}` },
  ]).flat() as Item[];
  assert.deepEqual(
    firstChats(items).map(({ key }) => key),
    ['0', '2', '3', '4', '5', '6', '7', '8', '9'],
  );
});

test('while the numbers show, each one stays with its chat', () => {
  const chats = (...keys: string[]) =>
    keys.map((key) => ({ type: 'chat', key })) as Item[];
  const now = chats('c', 'a', 'b');
  assert.equal(chatAt(now, ['a', 'b', 'c'], 2)?.key, 'c');
  assert.equal(chatAt(now, null, 2)?.key, 'b');
  // One that left the list opens nothing, and not another.
  assert.equal(chatAt(now, ['d', 'a'], 0), undefined);
});
