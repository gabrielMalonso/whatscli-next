import { CommandError } from './errors.js';
import type { RecoveryClock } from './health.js';
import type { RequestRecord, Store } from './store.js';

export type AckWait = {
  requestedMs: number;
  waitedMs: number;
  /** What ended the wait. Only `accepted` and `error` reflect request evidence. */
  outcome: 'accepted' | 'error' | 'timeout' | 'interrupted';
};

type Source = {
  store: Pick<Store, 'db' | 'request'>;
  clock: RecoveryClock;
  /**
   * Whether to stop waiting: the runtime is stopping or the connection is not
   * open. The send may still be accepted later.
   */
  interrupted: () => boolean;
};

/** The waits of `--wait-ack`: they only read what the store has committed. */
export function ackWaits({ store, clock, interrupted: isInterrupted }: Source) {
  // Response-only waits for locally observed acceptance of an already persisted send.
  // Each settles from committed store state after observed events, never by polling or resending.
  const ackWaiters = new Set<(interrupted: boolean) => void>();
  function settleAckWaits(): void {
    if (ackWaiters.size === 0 || store.db.isTransaction) return;
    const interrupted = isInterrupted();
    for (const settle of [...ackWaiters]) settle(interrupted);
  }
  function waitForAck(key: string, requestedMs: number): Promise<unknown> {
    const startedAt = clock.now();
    return new Promise((resolve, reject) => {
      let cancel = () => {};
      const settle = (ended: false | 'timeout' | 'interrupted'): void => {
        // The same projection request --key returns at this moment. perform()
        // persisted it before this wait, and requests are never deleted.
        let latest: RequestRecord;
        try {
          latest = store.request(key)!;
        } catch (cause) {
          // Never throw into SDK event delivery or a timer; the committed intent stays authoritative.
          ackWaiters.delete(waiter);
          cancel();
          reject(
            new CommandError(
              'LOCAL_STATE',
              'Request state could not be read during the acceptance wait; inspect the original idempotency key',
              { cause },
            ),
          );
          return;
        }
        const outcome =
          latest.acceptance === 'server-ack'
            ? 'accepted'
            : latest.errorObserved
              ? 'error'
              : ended;
        if (!outcome) return;
        ackWaiters.delete(waiter);
        cancel();
        const wait: AckWait = {
          requestedMs,
          waitedMs: Math.max(0, clock.now() - startedAt),
          outcome,
        };
        resolve({ ...latest, wait });
      };
      const waiter = (interrupted: boolean): void => {
        settle(interrupted ? 'interrupted' : false);
      };
      ackWaiters.add(waiter);
      cancel = clock.schedule(() => settle('timeout'), requestedMs);
      waiter(isInterrupted());
    });
  }
  return { settleAckWaits, waitForAck };
}
