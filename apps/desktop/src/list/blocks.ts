import type { Item } from './model.ts';
import { daysSince } from './text.ts';

type Chat = Extract<Item, { type: 'chat' }>;
type Heading = Extract<Item, { type: 'heading' }>;

export const awayName = 'Adiadas';
/** As far as a row says only the day of the week. */
const recentDays = 7;
const names = [
  'Fixadas',
  'De volta',
  'Esperando você',
  'Hoje',
  'Ontem',
  'Últimos 7 dias',
  'Mais antigas',
  'Sem data',
];

/** When the last days began, in seconds. */
export const recentSince = (now: Date): number =>
  new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - recentDays + 1,
  ).getTime() / 1000;
/** Whether it is of the last days, and not of long ago or without a date. */
export const isRecent = (timestamp: number | null, now: Date): boolean =>
  !!timestamp && timestamp >= recentSince(now);

function placeOf({ chat, pinned, back, waiting }: Chat, now: Date): number {
  if (pinned) return 0;
  if (back) return 1;
  if (waiting) return 2;
  // What orders the chats, and not the hour on the row, which can be of a later pin.
  if (!chat.timestamp) return 7;
  const days = daysSince(chat.timestamp, now);
  return days < 1 ? 3 : days < 2 ? 4 : isRecent(chat.timestamp, now) ? 5 : 6;
}

/**
 * Puts a heading before the chats of each block. They keep their order, and no heading comes
 * twice: a chat out of place, while pages are read again, stays with the ones above it.
 */
export function inBlocks<Row>(
  rows: readonly Row[],
  chatOf: (row: Row) => Chat,
  now: Date,
  /** Others can still be found to wait for an answer. */
  more = false,
): (Row | Heading)[] {
  const waiting = rows.filter((row) => chatOf(row).waiting).length;
  let last = -1;
  return rows.flatMap((row) => {
    const place = Math.max(last, placeOf(chatOf(row), now));
    if (place === last) return [row];
    last = place;
    const text = names[place]!;
    const heading: Heading = {
      type: 'heading',
      key: `heading:${text}`,
      text,
      ...(place === 2 && { waiting: { count: waiting, more } }),
    };
    return [heading, row];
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
    if (type === 'heading' || type === 'away' || type === 'note') {
      open = null;
      continue;
    }
    if (!open) {
      const above = items[index - 1];
      open = {
        key: above ? `block:${above.key}` : 'block',
        name:
          above?.type === 'heading'
            ? above.text
            : above?.type === 'away'
              ? awayName
              : null,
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
