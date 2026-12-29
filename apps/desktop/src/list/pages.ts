import type { Call, ReadCommand } from '../bridge.ts';
import { readPage, strange } from './rows.ts';
import type { ChatRow, RawPage } from './rows.ts';

export const pageSize = 100;
type Query = Pick<
  Extract<ReadCommand, { command: 'chats' }>,
  'unread' | 'archived' | 'pinned'
>;
type Page = RawPage & {
  /** Something changed since it was read. */
  stale: boolean;
  /** The page before it now ends elsewhere, so its rows moved. */
  moved: boolean;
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
  rows: readonly ChatRow[] = [];
  private pages: Page[] = [];
  private visible: ReadonlySet<string> = new Set();
  /** Rows the screen needs, counted from the top. */
  private reach = 1;
  private reading = false;
  private asks = 0;
  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  private readonly query: Query;
  /** Whether anyone still looks at this list. */
  private readonly wanted: () => boolean;
  private readonly changed: () => void;
  /** The activity that the pages must reach, also when the screen needs fewer. */
  private readonly since: () => number;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    query: Query,
    wanted: () => boolean,
    changed: () => void,
    since: () => number = () => Infinity,
  ) {
    this.call = call;
    this.query = query;
    this.wanted = wanted;
    this.changed = changed;
    this.since = since;
  }

  /** The first page was read, so an empty list is really empty. */
  get known(): boolean {
    return this.pages.length > 0;
  }

  /** Every chat was read. */
  get complete(): boolean {
    return this.known && this.pages.at(-1)!.size < pageSize;
  }

  /** Whether every chat with activity since then was read. */
  covers(since: number): boolean {
    const last = this.pages.at(-1);
    // The ones without a date come last.
    return this.complete || (!!last && (last.until ?? 0) < since);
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
      if (page.moved || (page.stale && (index === 0 || shown()))) return index;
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
    const { asks } = this;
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
          // What changed while it was being read may not be in it.
          stale: before?.stale ?? asks !== this.asks,
          moved: before?.moved ?? false,
        };
        if (page.size < pageSize) this.pages.length = index + 1;
        this.join();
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

  /** A chat that moved up while a page below waits is in both: the upper one is newer. */
  private join(): void {
    const seen = new Set<string>();
    this.rows = this.pages.flatMap((page) =>
      page.rows.filter(({ jids }) => {
        if (jids.some((jid) => seen.has(jid))) return false;
        for (const jid of jids) seen.add(jid);
        return true;
      }),
    );
  }
}
