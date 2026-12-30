import type { Item } from './items.ts';
import type { Opened } from './opened.ts';
import { isOpen } from './opened.ts';

/** Which way the list goes from one chat to another, or `aside` when it does not show both. */
export type Way = 'down' | 'up' | 'aside';

const placeOf = (
  items: readonly Item[],
  { account, jids, messageId }: Opened,
): number => {
  const at = (test: (item: Item) => boolean) => items.findIndex(test);
  const found = at(
    (item) =>
      item.type === 'found' &&
      item.account === account &&
      jids.includes(item.found.jid) &&
      item.found.brief.id === messageId,
  );
  if (found >= 0) return found;
  return at(
    (item) =>
      item.type === 'chat' &&
      item.account === account &&
      isOpen(item.chat, { jids }),
  );
};

/** For a conversation that takes the place of another, to come from the side it is at. */
export function wayTo(items: readonly Item[], from: Opened, to: Opened): Way {
  const [before, after] = [placeOf(items, from), placeOf(items, to)];
  if (before < 0 || after < 0 || before === after) return 'aside';
  return after > before ? 'down' : 'up';
}
