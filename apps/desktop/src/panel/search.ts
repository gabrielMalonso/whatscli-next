import type { Call } from '../bridge.ts';
import { record } from '../json.ts';
import { readFound } from '../list/previews.ts';
import type { Brief } from '../list/previews.ts';
import { strange, text as string } from '../list/rows.ts';
import { graphemes, oneLine } from '../list/text.ts';

const page = 50;
/** As in the search of the list. */
const searchMinimum = 2;
const typingPause = 200;

/** What the bridge or the runtime said, and not an error of this page. */
export function reasonOf(error: unknown): string {
  const said = string(record(error)?.code) && record(error)?.message;
  return string(said) ?? strange;
}

type Hit = { key: string; brief: Brief; text: string };
export type SearchView = {
  /** As written. */
  typed: string;
  /** What the hits are for; empty while there is too little to look for. */
  query: string;
  hits: readonly Hit[];
  state: 'reading' | 'more' | 'done' | 'failed';
  problem: string | null;
};

/** The search inside one conversation. It only reads, and only what was asked for last counts. */
export class ChatSearch {
  private view: SearchView = {
    typed: '',
    query: '',
    hits: [],
    state: 'done',
    problem: null,
  };
  private readonly listeners = new Set<() => void>();
  private readonly read: (query: string, offset: number) => Promise<unknown>;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lookup = 0;
  private offset = 0;

  constructor(call: Call, account: string, jid: string) {
    this.read = (query, offset) =>
      call(account, { command: 'search', query, jid, limit: page, offset });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) clearTimeout(this.timer);
    };
  };
  readonly snapshot = (): SearchView => this.view;

  private show(change: Partial<SearchView>): void {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }

  write(typed: string): void {
    const wanted = oneLine(typed);
    const query = graphemes(wanted).length < searchMinimum ? '' : wanted;
    if (query === this.view.query) return this.show({ typed });
    clearTimeout(this.timer);
    this.lookup++;
    this.offset = 0;
    this.show({
      typed,
      query,
      hits: [],
      state: query ? 'reading' : 'done',
      problem: null,
    });
    if (query)
      this.timer = setTimeout(() => void this.next(query), typingPause);
  }

  /** The next page, also after a failure. */
  readonly more = (): void => {
    const { state, query } = this.view;
    if (state !== 'more' && state !== 'failed') return;
    this.show({ state: 'reading', problem: null });
    void this.next(query);
  };

  private async next(query: string): Promise<void> {
    const { lookup } = this;
    try {
      const data = await this.read(query, this.offset);
      if (lookup !== this.lookup) return;
      if (!Array.isArray(data)) throw new Error(strange);
      // A message that arrived since moves the pages by one.
      const known = new Set(this.view.hits.map(({ key }) => key));
      const hits = data.flatMap((item) => {
        const found = readFound(item);
        if (!found) return [];
        const { jid, brief, text } = found;
        const key = [jid, brief.fromMe, brief.participant, brief.id].join(' ');
        if (known.has(key)) return [];
        known.add(key);
        return [{ key, brief, text }];
      });
      this.offset += data.length;
      this.show({
        hits: [...this.view.hits, ...hits],
        state: data.length < page ? 'done' : 'more',
      });
    } catch (error) {
      if (lookup !== this.lookup) return;
      this.show({ state: 'failed', problem: reasonOf(error) });
    }
  }
}
