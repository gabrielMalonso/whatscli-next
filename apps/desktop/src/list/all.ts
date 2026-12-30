import { Listeners } from '../listeners.ts';
import { inBlocks } from './blocks.ts';
import type { Item } from './items.ts';
import type { Filter, ListModel } from './model.ts';
import type { Opened } from './opened.ts';
import { activeIn, chatKey, moved } from './moving.ts';

type Row = Extract<Item, { type: 'chat' | 'found' }>;
/** Where a row came from: the list of its account, and its place there. */
type Origin = { model: ListModel; index: number; key: string };

const isRow = (item: Item): item is Row =>
  item.type === 'chat' || item.type === 'found';
const timeOf = (row: Row): number =>
  (row.type === 'found'
    ? row.found.brief.timestamp
    : row.snoozed !== undefined
      ? // The first one to come back first.
        -row.snoozed
      : row.pinned
        ? row.chat.pinnedAt
        : (row.back ??
          row.left ??
          (row.waiting ? row.chat.saidAt : row.chat.timestamp))) ?? -Infinity;
const isSnoozed = (row: Row): boolean =>
  row.type === 'chat' && row.snoozed !== undefined;
const placeOf = (row: Row): number =>
  row.type === 'found'
    ? 0
    : row.snoozed !== undefined
      ? 5
      : row.pinned
        ? 0
        : row.back !== undefined
          ? 1
          : row.left !== undefined
            ? 2
            : row.waiting
              ? 3
              : 4;
/**
 * The pinned chats of every account come first, the last one pinned at the top, then the ones
 * that came back, the ones where something did not go, and the ones that wait for an answer.
 */
const isBefore = (one: Row, other: Row): boolean =>
  placeOf(one) - placeOf(other) < 0 ||
  (placeOf(one) === placeOf(other) && timeOf(one) > timeOf(other));

/**
 * The lists of several accounts as one, block by block and newest first. Each account keeps a list of its own,
 * with its own reads, names and failures: here they are only shown in one order, and a chat or
 * person is never joined with one of another account.
 */
export class AllChats extends Listeners {
  filter: Filter = 'all';
  query = '';
  /** As in the list of each account. */
  starred = false;
  opened: Opened | null = null;
  /** As in the list of each account. */
  aside = false;
  /** As in the list of each account. */
  unfolded = false;
  cursor: string | null = null;
  scroll = 0;
  place = 0;

  private readonly models: ReadonlyMap<string, ListModel>;
  private version = 0;
  private viewers = 0;
  private scrollBefore = 0;
  /** What `built` was built from. */
  private sources: readonly (readonly Item[])[] = [];
  private built: readonly Item[] = [];
  private origins: readonly (Origin | null)[] = [];

  constructor(models: ReadonlyMap<string, ListModel>) {
    super();
    this.models = models;
    for (const model of models.values()) model.subscribe(this.emit);
  }

  /** The part of the list that is of one account. */
  of(account: string): ListModel | undefined {
    return this.models.get(account);
  }

  readonly snapshot = (): number => this.version;
  readonly openedSnapshot = (): Opened | null => this.opened;

  private readonly emit = (): void => {
    const { opened } = this;
    const own = opened && this.models.get(opened.account!)?.opened;
    if (own && own.turn === opened.turn && own.jids !== opened.jids)
      this.opened = { ...opened, jids: own.jids };
    this.version++;
    this.tell();
  };

  private each(run: (model: ListModel) => void): void {
    for (const model of this.models.values()) run(model);
  }

  readonly show = (): (() => void) => {
    this.viewers++;
    this.place++;
    const stops = [...this.models.values()].map((model) => model.show());
    this.emit();
    return () => {
      if (!--this.viewers && (this.query || this.starred)) this.search('');
      for (const stop of stops) stop();
    };
  };

  readonly refreshDay = (): void => this.each((model) => model.refreshDay());

  scrolled(to: number): void {
    this.scroll = to;
  }

  private go(scroll: number): void {
    this.cursor = null;
    this.scroll = scroll;
    this.place++;
    this.emit();
  }

  setAside(aside: boolean): void {
    this.aside = aside;
    this.each((model) => model.setAside(aside));
  }

  unfold(open: boolean): void {
    this.unfolded = open;
    this.each((model) => model.unfold(open));
    this.emit();
  }

  choose(filter: Filter): void {
    if (this.query || this.starred) this.search('');
    this.filter = filter;
    this.each((model) => model.choose(filter));
    this.go(0);
  }

  get searchText(): string {
    return this.query.trim();
  }

  showStarred(): void {
    if (this.starred) return;
    if (this.query) this.search('');
    this.scrollBefore = this.scroll;
    this.starred = true;
    this.each((model) => model.showStarred());
    this.go(0);
  }

  search(query: string): void {
    if (this.starred) {
      this.starred = false;
      this.each((model) => model.search(''));
      this.go(this.scrollBefore);
    }
    const before = this.searchText;
    this.query = query;
    const wanted = this.searchText;
    if (!before && wanted) this.scrollBefore = this.scroll;
    this.each((model) => model.search(query));
    if (wanted === before) this.emit();
    else this.go(wanted ? 0 : this.scrollBefore);
  }

  retry(): void {
    this.each((model) => {
      if (model.problem) model.retry();
    });
  }

  /** The newest day that a list knows of: they do not all hear of it at once. */
  private get now(): Date {
    return new Date(
      Math.max(...[...this.models.values()].map(({ now }) => now.getTime())),
    );
  }

  get items(): readonly Item[] {
    const sources = [...this.models.values()].map(({ items }) => items);
    if (
      sources.length !== this.sources.length ||
      sources.some((items, index) => items !== this.sources[index])
    ) {
      this.sources = sources;
      this.build();
    }
    return this.built;
  }

  private build(): void {
    const all = [...this.models].flatMap(([account, model]) =>
      model.items.map((item, index) => ({ account, model, index, item })),
    );
    const built: Item[] = [];
    const origins: (Origin | null)[] = [];
    const snoozed: { row: Row; origin: Origin }[] = [];
    const add = (type: Row['type'], section: string) => {
      const heading = all.find(({ item }) => item.key === `heading:${section}`);
      if (heading) {
        built.push(heading.item);
        origins.push(null);
      }
      const every = this.merged(type);
      const rows = every.filter(({ row }) => !isSnoozed(row));
      snoozed.push(...every.filter(({ row }) => isSnoozed(row)));
      // A search has headings of its own, and each account's are of its chats alone.
      const chats = rows.flatMap(({ row, origin }) =>
        row.type === 'chat' && !heading ? [{ row, origin }] : [],
      );
      for (const item of chats.length
        ? inBlocks(
            chats,
            ({ row }) => row,
            this.now,
            [...this.models.values()].some(({ moreWait }) => moreWait),
          )
        : rows) {
        built.push('row' in item ? item.row : item);
        origins.push('row' in item ? item.origin : null);
      }
      // One account can have nothing, or still be reading, with rows of another on screen.
      const notes = (key: string) =>
        all.flatMap(({ item }) =>
          item.type === 'note' && item.key === `note:${key}` ? [item] : [],
        );
      const [unknown] = section === 'chats' ? notes('unknown') : [];
      // By agents, `more` waits for the person to scroll: nothing is being read.
      const said = [
        ...notes(section),
        ...(section === 'chats' ? notes('more') : []),
      ];
      const note =
        said.find(({ waiting }) => waiting) ??
        (rows.length || unknown ? null : said[0]);
      for (const item of [note, unknown]) {
        if (!item) continue;
        built.push(item);
        origins.push(null);
      }
    };
    add('chat', 'chats');
    add('found', 'found');
    const away = all.flatMap(({ item }) =>
      item.type === 'away' ? [item] : [],
    );
    if (away[0]) {
      const count = away.reduce((sum, { count }) => sum + count, 0);
      built.push({ ...away[0], count });
      origins.push(null);
    }
    for (const { row, origin } of snoozed) {
      built.push(row);
      origins.push(origin);
    }
    this.built = built;
    this.origins = origins;
  }

  /** The rows of every account, block by block and newest first. Those of one account keep its own order. */
  private merged(type: Row['type']): { row: Row; origin: Origin }[] {
    const queues = [...this.models].map(([account, model]) => ({
      next: 0,
      rows: model.items.flatMap((item, index) =>
        isRow(item) && item.type === type
          ? [
              {
                row: {
                  ...item,
                  account,
                  key:
                    item.type === 'chat'
                      ? chatKey(item.chat.jid, account)
                      : `${account}:${item.key}`,
                },
                origin: { model, index, key: item.key },
              },
            ]
          : [],
      ),
    }));
    const merged: { row: Row; origin: Origin }[] = [];
    for (;;) {
      let first: (typeof queues)[number] | null = null;
      for (const queue of queues) {
        const head = queue.rows[queue.next];
        if (head && (!first || isBefore(head.row, first.rows[first.next]!.row)))
          first = queue;
      }
      if (!first) return merged;
      merged.push(first.rows[first.next++]!);
    }
  }

  /**
   * What the screen shows. Each account gets its own part, which has no gaps, or the place where
   * it would continue, so that it reads as far as the screen needs.
   */
  look(first: number, end: number): void {
    // Up to date before `origins` is read.
    void this.items;
    const parts = new Map<ListModel, [first: number | null, end: number]>();
    for (const [at, origin] of this.origins.slice(0, end).entries()) {
      if (!origin) continue;
      const from = parts.get(origin.model)?.[0] ?? null;
      parts.set(origin.model, [
        from ?? (at >= first ? origin.index : null),
        origin.index + 1,
      ]);
    }
    this.each((model) => {
      const [from, to] = parts.get(model) ?? [null, 0];
      model.look(from ?? to, to);
    });
  }

  pick(key: string): void {
    const index = this.items.findIndex((item) => item.key === key);
    const [item, origin] = [this.built[index], this.origins[index]];
    if (!item || !isRow(item) || !origin) return;
    origin.model.pick(origin.key);
    this.open(item.account!, origin.model);
    this.cursor = key;
    this.emit();
  }

  /** Opens a chat of one account, as its own list does. */
  openChat(account: string, ...chat: Parameters<ListModel['openChat']>): void {
    const model = this.models.get(account);
    if (!model) return;
    model.openChat(...chat);
    this.open(account, model);
    this.cursor = null;
    this.emit();
  }

  private open(account: string, { opened }: ListModel): void {
    const before = this.opened;
    if (
      !opened ||
      (before?.account === account &&
        before.jid === opened.jid &&
        before.turn === opened.turn)
    )
      return;
    this.opened = { ...opened, account };
    for (const [other, model] of this.models)
      if (other !== account) model.close();
  }

  get active(): number {
    return activeIn(this);
  }

  move(steps: number): number {
    const to = moved(this, steps);
    if (to < 0) return to;
    this.cursor = this.items[to]!.key;
    this.emit();
    return to;
  }
}
