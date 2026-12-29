import { CommandError } from './errors.js';
import type { RecoveryClock } from './health.js';
import type { Store } from './store.js';

/** A client holds one connection for each, and needs only one. */
export const MAX_EVENT_WAITS = 16;

type Query = { after: number; tail?: number; kind?: string; waitMs?: number };
type Execution = {
  /** Gets `waitedMs`, how long the request waited, only when it asked to. */
  envelope?: Record<string, unknown>;
  /** The client left. */
  cancel?: AbortSignal | undefined;
};

/** The answers of `events`, at once or, with `waitMs`, when the first entry for them is committed. */
export function eventWaits({
  store,
  clock,
}: {
  store: Pick<Store, 'events' | 'onEvent'>;
  clock: RecoveryClock;
}) {
  const waits = new Set<(over: boolean) => void>();
  let waking = false;
  let stopped = false;
  // Transactions are synchronous, so by the microtask what wrote the entry was
  // committed or rolled back, and all that was done with it is in place too.
  store.onEvent = () => {
    if (waking || !waits.size) return;
    waking = true;
    queueMicrotask(() => {
      waking = false;
      for (const settle of [...waits]) settle(false);
    });
  };
  function answer(
    { waitMs, ...query }: Query,
    state: Execution,
  ): unknown[] | Promise<unknown[]> {
    const { cancel: left } = state;
    const known = store.events(query.after, query);
    if (waitMs === undefined) return known;
    state.envelope = { waitedMs: 0 };
    if (known.length || stopped || left?.aborted) return known;
    if (waits.size >= MAX_EVENT_WAITS)
      throw new CommandError(
        'PRECONDITION_FAILED',
        `At most ${MAX_EVENT_WAITS} requests wait for events at the same time; ask without waitMs, or later`,
        { details: { reason: 'too-many-event-waits' } },
      );
    const started = performance.now();
    return new Promise((resolve, reject) => {
      const end = (): void => {
        waits.delete(settle);
        cancel();
        left?.removeEventListener('abort', over);
        const waitedMs = Math.floor(performance.now() - started);
        state.envelope = { waitedMs };
      };
      const settle = (isOver: boolean): void => {
        try {
          const entries = store.events(query.after, query);
          if (!entries.length && !isOver) return;
          end();
          resolve(entries);
        } catch (error) {
          // Never into whoever wrote the entry, or a timer.
          end();
          reject(error);
        }
      };
      const over = (): void => settle(true);
      waits.add(settle);
      const cancel = clock.schedule(over, waitMs);
      left?.addEventListener('abort', over);
    });
  }
  return {
    answer,
    /** Ends every wait, and lets no other begin. */
    stop(): void {
      stopped = true;
      for (const settle of [...waits]) settle(true);
    },
  };
}
