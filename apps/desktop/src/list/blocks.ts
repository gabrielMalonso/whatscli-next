import type { Item } from './model.ts';
import { daysSince } from './text.ts';

type Chat = Extract<Item, { type: 'chat' }>;
type Heading = Extract<Item, { type: 'heading' }>;

const names = [
  'Fixadas',
  'Hoje',
  'Ontem',
  // As far as a row says only the day of the week.
  'Últimos 7 dias',
  'Mais antigas',
  'Sem data',
];

function placeOf({ chat, pinned }: Chat, now: Date): number {
  if (pinned) return 0;
  // What orders the chats, and not the hour on the row, which can be of a later pin.
  if (!chat.timestamp) return 5;
  const days = daysSince(chat.timestamp, now);
  return days < 1 ? 1 : days < 2 ? 2 : days < 7 ? 3 : 4;
}

/**
 * Puts a heading before the chats of each time. They keep their order, and no heading comes
 * twice: a chat out of place, while pages are read again, stays with the ones above it.
 */
export function inBlocks<Row>(
  rows: readonly Row[],
  chatOf: (row: Row) => Chat,
  now: Date,
): (Row | Heading)[] {
  let last = -1;
  return rows.flatMap((row) => {
    const place = Math.max(last, placeOf(chatOf(row), now));
    if (place === last) return [row];
    last = place;
    const text = names[place]!;
    return [{ type: 'heading', key: `heading:${text}`, text } as const, row];
  });
}

/** Rows one after the other, with the heading above them. */
export type Block = {
  key: string;
  name: string | null;
  /** Their places among the items: from the first, up to but not including the second. */
  from: number;
  end: number;
  /** How many rows the blocks above have. */
  before: number;
};

export function blocksOf(items: readonly Item[]): Block[] {
  const blocks: Block[] = [];
  let open: Block | null = null;
  let before = 0;
  for (const [index, { type }] of items.entries()) {
    if (type === 'heading' || type === 'note') {
      open = null;
      continue;
    }
    if (!open) {
      const above = items[index - 1];
      open = {
        key: above ? `block:${above.key}` : 'block',
        name: above?.type === 'heading' ? above.text : null,
        from: index,
        end: index,
        before,
      };
      blocks.push(open);
    }
    before++;
    open.end = index + 1;
  }
  return blocks;
}
