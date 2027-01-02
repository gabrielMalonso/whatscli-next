import type { ReadCommand } from '../bridge.ts';
import { record as fields } from '../json.ts';
import { number, text } from '../list/rows.ts';
import { pageSize, rows } from './message.ts';
import type { ChatCall, Message } from './message.ts';

export const callsQuery = (jid: string, offset: number) =>
  ({ command: 'calls', jid, limit: pageSize, offset }) satisfies ReadCommand;

const ends = {
  'not-answered': 'not-answered',
  'answered-elsewhere': 'answered-elsewhere',
  'declined-elsewhere': 'declined-elsewhere',
  declined: 'declined',
  completed: 'completed',
} as const;
/** What is not known here, such as a value from a newer runtime, is unknown. */
function endOf(state: unknown, outcome: unknown): ChatCall['end'] {
  if (state === 'offered' && outcome === null) return 'offered';
  if (state === 'answered' && outcome === null) return 'answered';
  return state === 'ended' &&
    typeof outcome === 'string' &&
    Object.hasOwn(ends, outcome)
    ? ends[outcome as keyof typeof ends]
    : 'unknown';
}

/** The last one first, as the runtime gives them. */
const readCalls = (answer: unknown): ChatCall[] =>
  rows(answer).flatMap((row) => {
    const id = text(row.id);
    const { direction } = row;
    // By the same clock as the messages. Without its start, when it ended.
    const at = number(row.startedAt) ?? number(row.endedAt);
    // With nobody known, it is of no chat.
    return id && text(row.jid)
      ? [
          {
            key: `call ${id}`,
            id,
            outgoing:
              direction === 'outgoing'
                ? true
                : direction === 'incoming'
                  ? false
                  : null,
            video: typeof row.video === 'boolean' ? row.video : null,
            caller: text(row.caller) || null,
            end: endOf(row.state, row.outcome),
            at: at === null ? null : Math.floor(at / 1000),
          },
        ]
      : [];
  });

/** The calls of one chat that were read, from the last one on and without a gap. */
export class Calls {
  list: readonly ChatCall[] = [];
  private hasOlder = false;
  private readonly ask: (offset: number) => Promise<unknown>;

  constructor(ask: (offset: number) => Promise<unknown>) {
    this.ask = ask;
  }

  /** Reads the last ones again. No failure holds the messages: it stays as it was. */
  async refresh(): Promise<void> {
    try {
      const page = readCalls(await this.ask(0));
      const ids = new Set(page.map(({ id }) => id));
      const last = this.list.findLastIndex(({ id }) => ids.has(id));
      const isFull = page.length >= pageSize;
      // With none in common, nobody knows what is between them.
      const older = isFull && last >= 0 ? this.list.slice(last + 1) : [];
      if (!older.length) this.hasOlder = isFull;
      this.put([...page, ...older]);
    } catch (error) {
      // A runtime from before the calls has none.
      if (text(fields(error)?.code) === 'INVALID_ARGUMENT') {
        this.hasOlder = false;
        this.put([]);
      }
    }
  }

  /** Reads back to a second. What fails is asked for again with the next read. */
  async reach(second: number): Promise<void> {
    try {
      while (this.hasOlder && (oldestOf(this.list) ?? Infinity) >= second) {
        const page = readCalls(await this.ask(this.list.length));
        const ids = new Set(this.list.map(({ id }) => id));
        const older = page.filter(({ id }) => !ids.has(id));
        this.hasOlder = page.length >= pageSize && older.length > 0;
        this.put([...this.list, ...older]);
      }
    } catch {
      // The messages are here all the same.
    }
  }

  /** One that did not change stays the same object, and so does the list. */
  private put(list: readonly ChatCall[]): void {
    const before = new Map(this.list.map((call) => [call.id, call]));
    const next = list.map((call) => {
      const old = before.get(call.id);
      return old && JSON.stringify(old) === JSON.stringify(call) ? old : call;
    });
    if (
      next.length !== this.list.length ||
      next.some((call, index) => call !== this.list[index])
    )
      this.list = next;
  }
}

const oldestOf = (calls: readonly ChatCall[]): number | null =>
  calls.findLast(({ at }) => at !== null)?.at ?? null;

/**
 * Those from when these messages are, which are newest first. Any other waits for the messages
 * around it, or it would seem to be next to these.
 */
export function callsAmong(
  calls: readonly ChatCall[],
  messages: readonly Message[],
  hasOlder: boolean,
  hasNewer: boolean,
): readonly ChatCall[] {
  const from = hasOlder ? (messages.at(-1)?.timestamp ?? 0) : 0;
  const to = hasNewer ? (messages[0]?.timestamp ?? Infinity) : Infinity;
  return calls.filter(({ at }) => at !== null && at >= from && at <= to);
}
