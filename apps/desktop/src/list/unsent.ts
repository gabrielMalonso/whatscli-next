import { Listeners } from '../listeners.ts';

/** What knows of something that was written or recorded in a chat of an account and did not go. */
export type Source = {
  /** The addresses where there is something. */
  unsent: () => readonly string[];
  subscribe: (listener: () => void) => () => void;
  /** When it was left, for what outlives the app, and `leave` to keep it. */
  leftAt?: (jid: string) => number | undefined;
  leave?: (jid: string, at: number) => void;
};

let last = 0;
/** No two are the same, in any account, also when many come at once. */
const next = (): number => (last = Math.max(Date.now(), last + 1));

/**
 * The chats of one account where something did not go, and when each one was last left. Every list
 * of the account shares it.
 */
export class Unsent extends Listeners {
  private readonly at = new Map<string, number>();
  private readonly sources: readonly Source[];

  constructor(sources: readonly Source[]) {
    super();
    this.sources = sources;
    this.look();
    for (const { subscribe } of sources) subscribe(this.look);
  }

  private readonly look = (): void => {
    const now = new Set(this.sources.flatMap(({ unsent }) => unsent()));
    const gone = [...this.at.keys()].filter((jid) => !now.has(jid));
    const come = [...now].filter((jid) => !this.at.has(jid));
    for (const jid of gone) this.at.delete(jid);
    for (const jid of come) {
      const known = this.sources.flatMap(({ leftAt }) => leftAt?.(jid) ?? []);
      if (known.length) this.at.set(jid, Math.max(...known));
      else this.set(jid, next());
    }
    if (gone.length + come.length) this.tell();
  };

  private set(jid: string, at: number): void {
    this.at.set(jid, at);
    for (const { leave } of this.sources) leave?.(jid, at);
  }

  get jids(): readonly string[] {
    return [...this.at.keys()];
  }

  /** When the chat was left, or null when nothing of it waits. */
  of(jids: readonly string[]): number | null {
    const times = jids.flatMap((jid) => this.at.get(jid) ?? []);
    return times.length ? Math.max(...times) : null;
  }

  leave(jids: readonly string[]): void {
    const left = jids.filter((jid) => this.at.has(jid));
    if (!left.length) return;
    const now = next();
    for (const jid of left) this.set(jid, now);
    this.tell();
  }
}
