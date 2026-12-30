import type { Call, ReadCommand } from '../bridge.ts';
import { Pending } from './pending.ts';
import type { Query, TurnedPage } from './pending.ts';
import { readPage, strange } from './rows.ts';
import type { ChatRow } from './rows.ts';

export const pageSize = 100;
type Page = TurnedPage & {
  /** Something changed since it was read. */
  stale: boolean;
  /** The page before it now ends elsewhere, so its rows moved. */
  moved: boolean;
  /** Kept from before, and something changed since: it is read again wherever it is. */
  old: boolean;
};

/** What a rejected call says, for the owner. */
export function reason(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : strange;
}

/**
 * One list of chats, newest first, read in pages only as far as the screen needs. After a
 * change it reads the first page and the pages on screen again; a page further down waits
 * until it is on screen, unless rows moved into it.
 */
export class Pages {
  /** Why the last read failed. It is not tried again until something changes or asks. */
  failed: string | null = null;
  private pages: Page[] = [];
  /** The rows as last made, and for which version of the changes, or null to make them again. */
  private joined: { rows: readonly ChatRow[]; version: number } | null = null;
  private visible: ReadonlySet<string> = new Set();
  /** Rows the screen needs, counted from the top. */
  private reach = 1;
  private reading = false;
  private asks = 0;
  /** One more for each time that the list is looked at again. */
  private returns = 0;
  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  readonly query: Query;
  /** Whether anyone still looks at this list. */
  private readonly wanted: () => boolean;
  private readonly changed: () => void;
  /** The activity that the pages must reach, also when the screen needs fewer. */
  private readonly since: () => number;
  private readonly pending: Pending;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    query: Query,
    wanted: () => boolean,
    changed: () => void,
    since: () => number = () => Infinity,
    pending = new Pending(),
  ) {
    this.call = call;
    this.query = query;
    this.wanted = wanted;
    this.changed = changed;
    this.since = since;
    this.pending = pending;
  }

  /** What the runtime said, with what was asked for since. */
  get rows(): readonly ChatRow[] {
    const { version } = this.pending;
    if (this.joined?.version !== version) {
      const { pages, query, complete } = this;
      const rows = this.pending.over(pages, query, complete);
      this.joined = { rows, version };
    }
    return this.joined.rows;
  }

  /** The first page was read, so an empty list is really empty. */
  get known(): boolean {
    return this.pages.length > 0;
  }

  /** Every chat was read, and none is as it was before. */
  get complete(): boolean {
    return (
      this.known && this.pages.at(-1)!.size < pageSize && !this.isReturning
    );
  }

  /** Some rows are still from before. They are to be seen: nothing is done by what they say. */
  get isReturning(): boolean {
    return this.pages.some(({ old }) => old);
  }

  look(visible: ReadonlySet<string>, reach: number): void {
    this.visible = visible;
    this.reach = Math.max(1, reach);
    this.read();
  }

  /** How many rows the pages read so far have. */
  get depth(): number {
    return this.pages.reduce((sum, page) => sum + page.rows.length, 0);
  }

  /** Reads one page more. */
  more(): void {
    this.look(this.visible, this.depth + 1);
  }

  /** Something changed in the account. Reads only while someone looks. */
  touch(): void {
    for (const page of this.pages) page.stale = true;
    this.retry();
  }

  /**
   * Someone looks again after a while. The first page is read again, and so is, in order, every
   * page that something changed since.
   */
  again(): void {
    this.returns++;
    for (const [index, page] of this.pages.entries()) {
      page.old ||= page.stale;
      page.stale ||= index === 0;
    }
    this.retry();
  }

  retry(): void {
    this.failed = null;
    this.asks++;
    this.read();
  }

  private due(): number | null {
    let count = 0;
    for (const [index, page] of this.pages.entries()) {
      // The last page can have nothing to show, and then no row says that it is on screen.
      const shown = () =>
        (page.size < pageSize && !page.rows.length) ||
        page.rows.some(({ jid }) => this.visible.has(jid));
      if (page.moved || page.old || (page.stale && (index === 0 || shown())))
        return index;
      count += page.rows.length;
      if (count >= this.reach && !((page.until ?? 0) >= this.since()))
        return null;
    }
    return this.complete ? null : this.pages.length;
  }

  /** One page at a time: what each one says decides which is next. */
  private read(): void {
    if (this.reading || this.failed !== null || !this.wanted()) return;
    const index = this.due();
    if (index === null) return;
    const before = this.pages[index];
    if (before) before.stale = before.moved = false;
    this.reading = true;
    const { asks, returns } = this;
    const { turn } = this.pending;
    this.call({
      command: 'chats',
      limit: pageSize,
      offset: index * pageSize,
      include: ['contact', 'last-message'],
      withMessages: true,
      ...this.query,
    })
      .then((data) => {
        const page = readPage(data);
        const after = this.pages[index + 1];
        if (after && page.edge !== before?.edge) after.moved = true;
        this.pages[index] = {
          ...page,
          turn,
          // What changed while it was being read may not be in it.
          stale: before?.stale ?? asks !== this.asks,
          moved: before?.moved ?? false,
          // Asked for before the list was looked at again, it can be from before too.
          old: returns !== this.returns && (before?.old ?? true),
        };
        if (page.size < pageSize) this.pages.length = index + 1;
        this.joined = null;
        this.pending.seen(page.rows, turn);
      })
      .catch((error: unknown) => {
        if (before) before.stale = before.moved = true;
        if (asks === this.asks) this.failed = reason(error);
      })
      .finally(() => {
        this.reading = false;
        this.changed();
        this.read();
      });
  }
}
