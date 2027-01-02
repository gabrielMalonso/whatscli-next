import type { BinaryNode, WASocket } from 'baileys';
import type { RecoveryClock } from './health.js';
import type { Account } from './own-jids.js';
import type { Store } from './store.js';

/** Writes down the calls of each socket, and when one can no longer be ringing. */
export function callLog({
  store,
  clock,
  fatal,
}: {
  store: Pick<Store, 'calls' | 'transaction'>;
  clock: RecoveryClock;
  fatal: () => never;
}) {
  let cancel: (() => void) | undefined;
  function stop(): void {
    cancel?.();
    cancel = undefined;
  }
  function settle(restarted = false): void {
    stop();
    const wait = store.calls.settle(clock.now(), restarted);
    if (wait === undefined) return;
    cancel = clock.schedule(() => {
      try {
        settle();
      } catch {
        fatal();
      }
    }, wait);
  }
  return {
    /** After a start: what ended meanwhile was not seen. */
    resume: () => settle(true),
    /** Beside the SDK, which has the one place for a handler of calls, and before it confirms the stanza. */
    follow(
      ws: Pick<WASocket['ws'], 'on'>,
      persist: (action: () => void) => void,
      me: () => Account,
    ): void {
      ws.on('CB:call', (node: BinaryNode) =>
        persist(() => {
          if (
            store.transaction(() =>
              store.calls.observe(node, me(), clock.now()),
            )
          )
            settle();
        }),
      );
    },
    stop,
  };
}
