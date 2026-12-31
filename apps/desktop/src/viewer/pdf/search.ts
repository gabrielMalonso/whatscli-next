import type { PageWords, Part } from './words.ts';
import { patternOf } from './words.ts';

export type Hit = Part & { page: number };
export type SearchView = {
  typed: string;
  /** `reading` shows what was found so far. */
  state: 'idle' | 'reading' | 'done';
  /** In the order of the document. */
  hits: readonly Hit[];
  /** The one that the person is at. */
  current: Hit | null;
  /** How many times the person went on: a single one is the next one too, and can be far away. */
  steps: number;
  /** None of its pages has words, as when all of them were scanned. */
  isBlank: boolean;
  /** There are more than are kept. */
  isCut: boolean;
};

const nothing: SearchView = {
  typed: '',
  state: 'idle',
  hits: [],
  current: null,
  steps: 0,
  isBlank: false,
  isCut: false,
};

/** How many are kept: nobody goes through more, one by one. */
const mostHits = 10_000;
/** How long it works before the screen can draw, and between two times that it says how far it is: in ms. */
const workMs = 8;
const sayingMs = 100;

/**
 * The search in one PDF. It reads page after page, from the one on screen to the last, and then
 * from the first, and stops when the person writes something else.
 */
export class Search {
  private view: SearchView = nothing;
  private readonly listeners = new Set<() => void>();
  private readonly count: number;
  private readonly wordsOf: (page: number) => Promise<PageWords>;
  private readonly most: number;
  private turn = 0;

  constructor(
    count: number,
    wordsOf: (page: number) => Promise<PageWords>,
    most: number = mostHits,
  ) {
    this.count = count;
    this.wordsOf = wordsOf;
    this.most = most;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): SearchView => this.view;

  private show(change: Partial<SearchView>): void {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }

  /** Goes to the first one from this place on. What was found before stays until then. */
  async write(typed: string, start: Pick<Hit, 'page' | 'from'>): Promise<void> {
    const turn = ++this.turn;
    const pattern = patternOf(typed);
    if (!pattern) return this.show({ ...nothing, typed });
    this.show({ typed, state: 'reading' });
    /** On the pages before the one that it began at, and from that one on. */
    const before: Hit[] = [];
    const after: Hit[] = [];
    let isThere = false;
    let isBlank = true;
    let isCut = false;
    let said = performance.now();
    let rested = said;
    const say = (
      state: SearchView['state'],
      // Once there, the person goes on to others.
      current = isThere ? this.view.current : null,
    ) => {
      this.show({
        state,
        hits: [...before, ...after],
        current,
        isBlank: isBlank && state === 'done',
        isCut,
      });
      isThere = current !== null;
      said = performance.now();
    };
    for (let step = 0; step < this.count && !isCut; step++) {
      const page = (start.page + step) % this.count;
      // One that cannot be read has nothing to find.
      const words = await this.wordsOf(page).catch(() => null);
      if (turn !== this.turn) return;
      if (words && !words.isBlank) {
        isBlank = false;
        const room = this.most - before.length - after.length;
        const found = words.find(pattern);
        isCut = found.length > room;
        const hits = found.slice(0, room).map((part) => ({ page, ...part }));
        (page < start.page ? before : after).push(...hits);
        const first = hits.find(({ from }) => step || from >= start.from);
        if (!isThere && first) say('reading', first);
      }
      const now = performance.now();
      if (now - said > sayingMs) say('reading');
      if (now - rested < workMs) continue;
      // Pages that are already here would leave no time for anything else.
      await new Promise((done) => setTimeout(done));
      if (turn !== this.turn) return;
      rested = performance.now();
    }
    // The only ones can be before the place where it began, on that page.
    if (isThere) say('done');
    else say('done', after[0] ?? null);
  }

  /** To the next one, or the one before, around the ends. */
  go(by: 1 | -1): void {
    const { hits, current, steps } = this.view;
    if (!current) return;
    const at = hits.indexOf(current) + by;
    this.show({ current: hits.at(at % hits.length)!, steps: steps + 1 });
  }

  stop(): void {
    this.turn++;
  }
}
