import type { ReadCommand } from '../bridge.ts';
import { writable } from '../conversation/address.ts';
import { matching } from '../list/matching.ts';
import { Pages, pageSize } from '../list/pages.ts';
import type { ChatRow } from '../list/rows.ts';

/** The chats of one account that a message can be forwarded to, for one opening of the window. */
export class Recipients {
  query = '';
  private readonly recent: Pages;
  /** Every chat, also the archived ones, once something is searched for. */
  private every: Pages | null = null;
  private readonly call: (command: ReadCommand) => Promise<unknown>;
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(call: (command: ReadCommand) => Promise<unknown>) {
    this.call = call;
    this.recent = this.open({ archived: 'not-true' });
    this.recent.look(new Set(), 1);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): number => this.version;

  private readonly emit = (): void => {
    this.version++;
    for (const listener of this.listeners) listener();
  };

  private open(query: { archived?: 'not-true' }): Pages {
    return new Pages(this.call, query, () => true, this.emit);
  }

  private get pages(): Pages {
    return (this.query.trim() && this.every) || this.recent;
  }

  search(query: string): void {
    this.query = query;
    if (query.trim() && !this.every) {
      this.every = this.open({});
      this.every.look(new Set(), Infinity);
    }
    this.emit();
  }

  /** What there is to show, and whether more of them match. */
  get found(): { rows: ChatRow[]; more: boolean } {
    const query = this.query.trim();
    const rows = this.pages.rows.filter(({ jid }) => writable(jid));
    const found = query ? matching(rows, query) : rows;
    return { rows: found.slice(0, pageSize), more: found.length > pageSize };
  }

  get problem(): string | null {
    return this.pages.failed;
  }

  get reading(): boolean {
    const { pages } = this;
    return (
      !pages.failed && !(pages === this.recent ? pages.known : pages.complete)
    );
  }

  readonly retry = (): void => {
    this.pages.retry();
    this.emit();
  };
}
