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

/** From this many patches without an answer on, a change goes alone: it may be what fails its list. */
const ALONE_FROM = 2;

/** Later than this, nobody expects the change any more: it ends without being sent. */
const EXPIRES_AFTER_MS = 24 * 60 * 60 * 1000;

type Waiting = Change & {
  /** When it was asked for, or when the clock was found to have gone back before that. */
  agesFrom: number;
  /** The patches that left, without those WhatsApp is known to have nothing of. */
  attempts: number;
  /** How many times in a row it was left for later, which says how long it waits. */
  delays: number;
  delayedAt?: number;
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
  /**
   * Refuses a change that must not be sent, when it is asked for, after those that
   * wait (`ahead`), and right before each patch, after those in the same request.
   */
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
 * any more. All that can go leave in one request, and only one request is on its
 * way at a time, so that the last change of a chat replaces those still waiting,
 * and each is checked right before it leaves.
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
    changes
      .waiting()
      .map((change) => [change.key, { ...change, delays: change.attempts }]),
  );
  /** The changes of the request that is on its way, or that is being made. */
  const sending = new Set<Waiting>();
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

  /** With a clock that went back, before the change was asked for, its time starts again. */
  function isExpired(change: Waiting): boolean {
    const now = clock.now();
    if (change.agesFrom > now) {
      change.agesFrom = now;
      changes.ageFrom(change, now);
    }
    return now - change.agesFrom >= EXPIRES_AFTER_MS;
  }
  /** Needs no connection. Never runs while a request is on its way. */
  function endExpired(): void {
    for (const change of [...waiting.values()])
      if (!stopped && isExpired(change)) endIfOver(change);
  }

  /** Ends the change if it must not be sent any more. */
  function endIfOver(change: Waiting): boolean {
    const { attempts } = change;
    if (supersede(change)) return true;
    const stop = (reason: string) => {
      end(change, { status: 'stopped', attempts, reason });
      return true;
    };
    // A new message does not change what a pin is for.
    if (change.operation.kind !== 'pin' && changes.hasNewIncoming(change))
      return stop('newer-incoming');
    const since = changes.since(change);
    if (since === 'as-asked') {
      end(change, { status: 'observed', attempts });
      return true;
    }
    if (since === 'changed') return stop('state-changed');
    if (isExpired(change)) return stop('expired');
    try {
      const together = [...sending].map(({ operation }) => operation);
      check(change, 'sent', together);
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
    sending.add(change);
    if (change.answer && change.execution) change.execution.invoked = true;
    return prepared;
  }
  function delay(change: Waiting): number {
    change.delayedAt = clock.now();
    return (change.nextAttemptAt =
      change.delayedAt + retryDelay(++change.delays));
  }
  function later(change: Waiting): void {
    if (supersede(change)) return;
    changes.retryAt(change, change.attempts, delay(change));
    answer(change);
  }
  /** WhatsApp has nothing of the patch: the change is as it was before it. */
  function notTaken(change: Waiting, again: boolean): void {
    sending.delete(change);
    if (waiting.get(change.key) !== change) return;
    changes.notTaken(change, --change.attempts, again);
    if (!again) later(change);
  }
  function outcome(change: Waiting, returned: boolean, error: unknown): void {
    sending.delete(change);
    // Given up while it was on its way.
    if (waiting.get(change.key) !== change) return;
    const { attempts } = change;
    if (changes.answered(change, returned)) {
      waiting.delete(change.key);
      answer(change);
      applied(change);
    } else if (isRefusal(error))
      end(change, { status: 'stopped', attempts, reason: 'refused' });
    else later(change);
  }

  /** Asked for on this connection and not sent yet: what is known here is current. */
  const isNew = (change: Waiting): boolean =>
    change.delays === 0 && change.token === link()?.token;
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

  const allDue = () => [...waiting.values()].filter(isDue);
  /** Of what is due, what goes in the next request. */
  async function nextList(): Promise<Waiting[]> {
    // What was just asked for does not wait for a sync: WhatsApp takes no patch
    // over a change that this device does not know.
    const fresh = allDue().filter(isFresh);
    if (fresh.length) return fresh;
    // An earlier patch may have arrived, or another device changed the chat meanwhile.
    await sync().catch(() => undefined);
    const due = allDue();
    const together = due.filter(({ attempts }) => attempts < ALONE_FROM);
    return together.length ? together : due.slice(0, 1);
  }
  async function drain(): Promise<void> {
    if (running || stopped || !waiting.size) return;
    running = true;
    try {
      for (;;) {
        endExpired();
        reconnected();
        if (!allDue().length) break;
        await sendChanges(
          (await nextList()).map((change) => ({
            key: change.key,
            patch: () => prepare(change),
            notTaken: (again) => notTaken(change, again),
            done: (error, response) =>
              outcome(change, Boolean(response), error),
          })),
        );
      }
      for (const late of waiting.values()) answer(late);
    } catch (cause) {
      failed(cause);
    } finally {
      running = false;
      arm();
    }
  }
  /** Local persistence failed: whoever waits hears it, and otherwise the runtime cannot go on. */
  function failed(cause: unknown): void {
    sending.clear();
    for (const change of waiting.values())
      if ((change.nextAttemptAt ?? 0) <= clock.now()) delay(change);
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
      if (
        change.nextAttemptAt === undefined ||
        open.closedAt - change.delayedAt! <= DROPPED_BY_PATCH_MS
      )
        continue;
      change.nextAttemptAt = undefined;
      changes.retryAt(change, change.attempts);
    }
  }
  function arm(): void {
    cancelTimer?.();
    cancelTimer = undefined;
    if (stopped) return;
    const canSend = link()?.settled;
    // One whose time came and is still not due waits for another change, and not for time.
    const nextTry = (change: Waiting) =>
      canSend &&
      change.nextAttemptAt !== undefined &&
      (change.nextAttemptAt > clock.now() || isDue(change))
        ? change.nextAttemptAt
        : Infinity;
    const next = Math.min(
      ...[...waiting.values()].map((change) =>
        Math.min(change.agesFrom + EXPIRES_AFTER_MS, nextTry(change)),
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
      agesFrom: clock.now(),
      attempts: 0,
      delays: 0,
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
        before: () => changes.before(change, change.agesFrom),
        after: () => changes.after(change),
      },
    );
    waiting.set(key, change);
    for (const older of sameState(change))
      if (older !== change && !sending.has(older)) supersede(older, change);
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
    /** None of them is ever sent. Joins the transaction around it. */
    giveUp(reason: string): void {
      for (const change of [...waiting.values()])
        end(change, { status: 'stopped', attempts: change.attempts, reason });
    },
    stop(): void {
      stopped = true;
      cancelTimer?.();
      for (const change of waiting.values())
        if (!sending.has(change)) answer(change);
    },
  };
}
