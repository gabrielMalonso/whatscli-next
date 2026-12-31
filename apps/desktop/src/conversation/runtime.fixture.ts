import type { ReadCommand } from '../bridge.ts';

/** `m` and a number, larger for what was stored later. */
type Row = { id: string; timestamp: number };
type Reads = Extract<ReadCommand, { command: 'messages' | 'messages-since' }>;

const orderOf = ({ id }: Row) => Number(id.slice(1));
/** As the runtime names it: its second, and its order in it. */
const placeOf = (row: Row) => `@${row.timestamp}.${orderOf(row)}`;
/** Whether a row is after a place. That of a second alone is before all that it has. */
function isAfter(place: string, row: Row): boolean {
  const [, second, order] = /^@(\d+)\.(-?\w+)$/.exec(place)!;
  return row.timestamp === Number(second)
    ? order === 'start' || orderOf(row) > Number(order)
    : row.timestamp > Number(second);
}

/** What a runtime answers from these rows, which are newest first. */
export function answerFrom<R extends Row>(rows: readonly R[], command: Reads) {
  const { limit } = command;
  const page = (all: readonly R[]) => {
    const messages = all.slice(0, limit);
    const next = all.length > limit ? placeOf(messages.at(-1)!) : null;
    return { messages, next };
  };
  const after = (place: string) =>
    page(rows.filter((row) => isAfter(place, row)).toReversed());
  if (command.command === 'messages-since') {
    const place = `@${Math.floor(Date.parse(command.since) / 1000)}.start`;
    const older = rows.some((row) => !isAfter(place, row));
    return { ...after(place), before: older ? place : null };
  }
  const { afterId, beforeId, offset } = command;
  if (afterId) return after(afterId);
  if (beforeId)
    return page(
      rows.filter(
        (row) => !isAfter(beforeId, row) && placeOf(row) !== beforeId,
      ),
    );
  return rows.slice(offset, offset + limit);
}
