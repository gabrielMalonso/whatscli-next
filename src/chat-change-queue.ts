import type { WAPatchCreate } from 'baileys';
import { isRefusal } from './app-state.js';
import { ChatChanges } from './chat-changes.js';
import type { Change, ChangeOperation } from './chat-changes.js';
import { CommandError } from './errors.js';
import type { RecoveryClock } from './health.js';
import { recorded, saveIntent, unanswered } from './operations.js';
import type { ChatPatch } from './runtime-app-state.js';
import type { Execution } from './runtime-message-writes.js';
import type { RequestRecord, Store } from './store.js';

/** WhatsApp Web waits as long: from 1 s, twice as much each time, up to 1 h. */
const retryDelay = (attempts: number) =>
  Math.min(1000 * 2 ** (attempts - 1), 60 * 60 * 1000);

/** A connection that ends this soon after a patch failed may have ended because of it. */
const DROPPED_BY_PATCH_MS = 5000;

type Waiting = Change & {
  attempts: number;
  nextAttemptAt?: number | undefined;
  /** The connection that was open when it was asked for, in this run. */
  token?: object | undefined;
  execution?: Execution;
  answer?: {
    resolve: (request: RequestRecord) => void;
    reject: (error: CommandError) => void;
  };
};

type Source = {
  store: Store;
  clock: RecoveryClock;
  /** The open connection, or none. `settled` once what waited while offline arrived. */
  link: () => { token: object; settled: boolean; closedAt: number } | undefined;
  sendChanges: (patches: ChatPatch[]) => Promise<void>;
  /** Brings what other devices changed in the collection of the chat states. */
  sync: () => Promise<unknown>;
  /** Refuses a change that must not be sent, when it is asked for and right before each patch. */
  check: (
    change: Change,
    moment: 'answered' | 'queued' | 'sent',
    ahead: ChangeOperation[],
  ) => void;
  /** A pin that has no place now: whether one of the changes ahead of it may free it. */
  pinWaits: (jid: string, ahead: ChangeOperation[]) => boolean;
  patch: (change: Change, half: string) => WAPatchCreate;
  /** The change is in WhatsApp. */
  applied: (change: Change) => void;
  fatal: () => void;
};

export type ChangeRequest = Change & {
  /** Answers once the intent is saved, and does not wait for WhatsApp. */
  queued: boolean;
};

/**
 * The changes of archive, read and pin that WhatsApp did not confirm yet. Each
 * is saved before it is sent and tried until it is confirmed or must not be sent
 * any more. Only one patch is on its way at a time, so that the last change of a
 * chat replaces those still waiting, and each is checked right before it leaves.
 */
export function chatChangeQueue({
  store,
  clock,
  link,
  sendChanges,
  sync,
  check,
  pinWaits,
  patch,
  applied,
  fatal,
}: Source) {
  const changes = new ChatChanges(store);
  const waiting = new Map<string, Waiting>(
    changes.waiting().map((change) => [change.key, change]),
  );
  /** The change whose patch left and has no outcome yet. */
  let sending: string | undefined;
  let running = false;
  let stopped = false;
  let connection: object | undefined;
  let cancelTimer: (() => void) | undefined;

  const ahead = (change: Waiting): ChangeOperation[] => {
    const all = [...waiting.values()];
    return all.slice(0, all.indexOf(change)).map(({ operation }) => operation);
  };
  /** The changes that wait for the same state of the same person, the last one asked for last. */
  const sameState = ({ operation }: Waiting): Waiting[] => {
    const halves = store.halves(operation.jid);
    return [...waiting.values()].filter(
      (other) =>
        other.operation.kind === operation.kind &&
        halves.includes(other.operation.jid),
    );
  };

  /** Tells whoever waits for the first patch how the request stands. */
  function answer(change: Waiting): void {
    change.answer?.resolve(store.request(change.key)!);
    delete change.answer;
  }
  function end(
    change: Waiting,
    queue: Parameters<ChatChanges['end']>[1],
  ): void {
    changes.end(change, queue);
    waiting.delete(change.key);
    answer(change);
    if (queue.status === 'observed') applied(change);
  }
  function supersede(
    change: Waiting,
    newer = sameState(change).at(-1),
  ): boolean {
    if (!newer || newer === change) return false;
    end(change, {
      status: 'superseded',
      attempts: change.attempts,
      supersededBy: newer.key,
    });
    return true;
  }

  /** Ends the change if it must not be sent any more. */
  function endIfOver(change: Waiting): boolean {
    const { attempts } = change;
    if (supersede(change)) return true;
    const stop = (reason: string) => {
      end(change, { status: 'stopped', attempts, reason });
      return true;
    };
    if (changes.hasNewIncoming(change)) return stop('newer-incoming');
    const since = changes.since(change);
    if (since === 'as-asked') {
      end(change, { status: 'observed', attempts });
      return true;
    }
    if (since === 'changed') return stop('state-changed');
    try {
      check(change, 'sent', []);
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      const { reason } = error.details ?? {};
      return stop(typeof reason === 'string' ? reason : 'precondition-failed');
    }
    return false;
  }

  /** The patch of a change, checked at the last moment; nothing when it must not leave now. */
  function prepare(change: Waiting): WAPatchCreate | undefined {
    if (waiting.get(change.key) !== change || !isDue(change)) return undefined;
    if (endIfOver(change)) return undefined;
    changes.followPerson(change);
    const prepared = patch(change, changes.target(change.operation));
    change.attempts++;
    change.nextAttemptAt = undefined;
    changes.sending(change, change.attempts, prepared);
    sending = change.key;
    if (change.answer && change.execution) change.execution.invoked = true;
    return prepared;
  }
  function outcome(change: Waiting, returned: boolean, error: unknown): void {
    sending = undefined;
    const { attempts } = change;
    if (changes.answered(change, returned)) {
      waiting.delete(change.key);
      answer(change);
      applied(change);
    } else if (isRefusal(error))
      end(change, { status: 'stopped', attempts, reason: 'refused' });
    else if (!supersede(change)) {
      change.nextAttemptAt = clock.now() + retryDelay(attempts);
      changes.retryAt(change, attempts, change.nextAttemptAt);
      answer(change);
    }
  }

  /** Asked for on this connection and not sent yet: what is known here is current. */
  const isNew = (change: Waiting): boolean =>
    change.attempts === 0 && change.token === link()?.token;
  const isDue = (change: Waiting): boolean => {
    const open = link();
    return (
      !stopped &&
      open !== undefined &&
      (change.nextAttemptAt ?? 0) <= clock.now() &&
      (open.settled || isNew(change)) &&
      !(
        change.operation.kind === 'pin' &&
        change.operation.value &&
        pinWaits(change.operation.jid, ahead(change))
      )
    );
  };

  /** With no doubt about what WhatsApp has, it needs no sync first. */
  const isFresh = (change: Waiting): boolean =>
    isNew(change) && !changes.isUnanswered(change);

  async function drain(): Promise<void> {
    if (running || stopped || !waiting.size) return;
    running = true;
    let change: Waiting | undefined;
    try {
      for (;;) {
        reconnected();
        const due = [...waiting.values()].filter(isDue);
        if (!due.length) break;
        const fresh = due.filter(isFresh);
        // An earlier patch may have arrived, or another device changed the chat meanwhile.
        if (!fresh.length) await sync().catch(() => undefined);
        await sendChanges(
          (fresh.length ? fresh : due).map((next) => ({
            key: next.key,
            // What was just asked for does not wait for all that is tried again.
            patch: () =>
              !fresh.length &&
              [...waiting.values()].some((one) => isFresh(one) && isDue(one))
                ? undefined
                : prepare((change = next)),
            done: (error, response) => outcome(next, Boolean(response), error),
          })),
        );
      }
      change = undefined;
      for (const late of waiting.values()) answer(late);
    } catch (cause) {
      failed(cause, change);
    } finally {
      running = false;
      arm();
    }
  }
  /** Local persistence failed: whoever waits hears it, and otherwise the runtime cannot go on. */
  function failed(cause: unknown, change?: Waiting): void {
    sending = undefined;
    if (change) change.nextAttemptAt = clock.now() + retryDelay(1);
    const heard = [...waiting.values()].filter((one) => one.answer);
    for (const one of heard) {
      one.answer!.reject(
        new CommandError(
          'LOCAL_STATE',
          'Local operation completion could not be persisted; inspect the original idempotency key',
          { cause },
        ),
      );
      delete one.answer;
    }
    if (!heard.length && !stopped) fatal();
  }
  /** On a new connection everything is tried at once, except what may have ended the last one. */
  function reconnected(): void {
    const open = link();
    if (!open || open.token === connection) return;
    connection = open.token;
    for (const change of waiting.values()) {
      const { attempts, nextAttemptAt } = change;
      if (
        nextAttemptAt === undefined ||
        open.closedAt - (nextAttemptAt - retryDelay(attempts)) <=
          DROPPED_BY_PATCH_MS
      )
        continue;
      change.nextAttemptAt = undefined;
      changes.retryAt(change, attempts);
    }
  }
  function arm(): void {
    cancelTimer?.();
    cancelTimer = undefined;
    if (stopped || !link()?.settled) return;
    const next = Math.min(
      ...[...waiting.values()].map(
        ({ nextAttemptAt }) => nextAttemptAt ?? Infinity,
      ),
    );
    if (next === Infinity) return;
    const delay = Math.max(0, next - clock.now());
    cancelTimer = clock.schedule(() => void drain(), delay);
  }

  /** Saves the change. The answer comes at once, or after its first patch. */
  function request(
    { key, operation, queued }: ChangeRequest,
    execution: Execution,
  ): Promise<RequestRecord> | RequestRecord {
    const previous = recorded(store, key, operation);
    if (previous) {
      execution.replay = true;
      return previous;
    }
    check(
      { key, operation },
      queued ? 'queued' : 'answered',
      [...waiting.values()].map((change) => change.operation),
    );
    const half = changes.target(operation);
    const change: Waiting = {
      key,
      operation,
      attempts: 0,
      token: link()?.token,
      execution,
    };
    saveIntent(
      store,
      {
        key,
        operation,
        messageId: null,
        ...(half === operation.jid ? {} : { patchJid: half }),
        ...unanswered,
        queue: { status: 'queued', attempts: 0 },
      },
      {
        before: () => changes.before(change),
        after: () => changes.after(change),
      },
    );
    waiting.set(key, change);
    for (const older of sameState(change))
      if (older !== change && older.key !== sending) supersede(older, change);
    if (queued) {
      queueMicrotask(() => void drain());
      return store.request(key)!;
    }
    return new Promise((resolve, reject) => {
      change.answer = { resolve, reject };
      void drain();
    });
  }

  return {
    request,
    /** Cheap enough to call after every event. */
    wake(): void {
      if (waiting.size && !running) queueMicrotask(() => void drain());
    },
    stop(): void {
      stopped = true;
      cancelTimer?.();
      for (const change of waiting.values())
        if (change.key !== sending) answer(change);
    },
  };
}
