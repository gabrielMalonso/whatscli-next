import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMessages } from '../conversation/message.ts';
import { chooseIn, selectable } from './choosing.ts';

/** Newest first, as the conversation has them. Two are notices: of the system, and of a pin. */
const messages = readMessages(
  ['e', 'd', 'notice', 'pin', 'b', 'a'].map((id) => ({
    id,
    contentType: id === 'notice' ? null : 'conversation',
    ...(id === 'notice' && { stubType: 1 }),
    ...(id === 'pin' && {
      contentType: 'pinInChatMessage',
      pin: { value: true },
    }),
    text: 'Oi',
    timestamp: 1,
  })),
  '12025550123@s.whatsapp.net',
);
const keyOf = (id: string) => messages.find((one) => one.id === id)!.key;
const idsOf = (chosen: ReadonlySet<string>) =>
  messages.filter(({ key }) => chosen.has(key)).map(({ id }) => id);

test('Shift takes all between the last click and this one, both ways, and also lets go of them', () => {
  const click = (
    chosen: ReadonlySet<string>,
    id: string,
    before: string | null = null,
  ) =>
    chooseIn(
      chosen,
      messages,
      { key: keyOf(id), through: before !== null },
      before && keyOf(before),
    );
  const one = click(new Set(), 'a');
  assert.deepEqual(idsOf(one), ['a']);
  const all = click(one, 'e', 'a');
  assert.deepEqual(idsOf(all), ['e', 'd', 'b', 'a']);
  assert.deepEqual(idsOf(click(all, 'b', 'e')), ['a']);
  assert.deepEqual(idsOf(click(all, 'd')), ['e', 'b', 'a']);
  assert.deepEqual(messages.map(selectable), [
    true,
    true,
    false,
    false,
    true,
    true,
  ]);
  // The one before left the conversation.
  const gone = { key: keyOf('d'), through: true };
  assert.deepEqual(idsOf(chooseIn(one, messages, gone, 'gone')), ['d', 'a']);
});
