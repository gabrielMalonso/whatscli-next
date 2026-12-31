import type { Call } from '../bridge.ts';
import { record } from '../json.ts';

/** The history that is still coming from the phone, after the account was linked. */
export type Arriving = {
  /** How much is here, from 0 to 99, or null while the runtime does not know. */
  percent: number | null;
  /** When it is taken for ended, if nothing more comes, in ms of the clock. */
  until: number;
};

/** The SDK too takes a history for ended when no part comes for this long. */
const quietMs = 120_000;
/** Of WhatsApp: the first chats, which say no percentage, and the ones after them, which do. */
const [firstPart, laterPart] = [0, 3];

/** Follows the history of one account, by the journal of its runtime. */
export class History {
  private seen: number;
  private percent: number | null = null;
  private isWhole = false;
  /** When the person added the account, or 0 when that was before the app opened. */
  private readonly added: number;
  private last = 0;

  constructor(now: number, isNew: boolean) {
    this.seen = now;
    this.added = isNew ? now : 0;
  }

  /** The runtime reached WhatsApp again, which can go on with what was left. */
  reached(now: number): void {
    this.seen = now;
  }

  /** Whether another part can still come: the journal is read only for that long. */
  isOpen(now: number): boolean {
    return !this.isWhole && now < Math.max(this.seen, this.last) + quietMs;
  }

  async read(account: string, call: Call, now: () => number) {
    const events = await call(account, {
      command: 'events',
      after: 0,
      tail: 20,
      kind: 'history-chunk',
    });
    for (const event of Array.isArray(events) ? events : []) {
      const { at, data } = record(event) ?? {};
      const { syncType, progress } = record(data) ?? {};
      if (typeof at !== 'number') continue;
      if (syncType !== firstPart && syncType !== laterPart) continue;
      this.last = Math.max(this.last, at);
      if (syncType !== laterPart || typeof progress !== 'number') continue;
      // The parts can come out of order.
      this.percent = Math.max(this.percent ?? 0, Math.floor(progress));
      if (progress >= 100) this.isWhole = true;
    }
    return this.arriving(now());
  }

  private arriving(now: number): Arriving | null {
    const until = Math.max(this.added, this.last) + quietMs;
    return this.isWhole || now >= until
      ? null
      : { percent: this.percent, until };
  }
}
