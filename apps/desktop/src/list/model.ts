import type { Call, ReadCommand } from '../bridge.ts';
import type { Unread } from '../unread.ts';
import { awayIn } from '../snoozing/snoozes.ts';
import type { Away } from '../snoozing/snoozes.ts';
import type { People } from '../conversation/people.ts';
import { byAgents } from './agents.ts';
import { Answers, canWait } from './answers.ts';
import { inBlocks } from './blocks.ts';
import { queries, withPins } from './filters.ts';
import { Kept } from './kept.ts';
import { Lines } from './lines.ts';
import { matching } from './matching.ts';
import { activeIn, chatKey, moved } from './moving.ts';
import { isOpen, opening, settled } from './opened.ts';
import type { Opened } from './opened.ts';
import { nothing } from './empty.ts';
import type { Note } from './empty.ts';
import { EveryChat } from './every.ts';
import { Pages, reason } from './pages.ts';
import { Pending } from './pending.ts';
import type { Preview, Saying } from './previews.ts';
import { foundKey, withPage } from './results.ts';
import type { Found } from './results.ts';
import type { ChatRow } from './rows.ts';
import { Texts } from './sayings.ts';
import { Stars } from './stars.ts';
import { addressPhone, firstName, graphemes, unnamed } from './text.ts';

export type Filter = 'all' | 'unread' | 'agent' | 'archived';

/** `account` is only in a list of several accounts, and says whose the row is. */
export type Item =
  /**
   * `pinned` when it stands at the top for being pinned, and `waiting` when it stands after those
   * because the person waits for an answer. `back` when its time to come back came, and which: it
   * stands before those until it is opened. `snoozed` when it is among the ones that are away, and
   * until when.
   */
  | {
      type: 'chat';
      key: string;
      chat: ChatRow;
      pinned?: true;
      back?: number;
      waiting?: true;
      snoozed?: number;
      /** What decides its height, or null while it is not known. */
      says?: Saying | null;
      account?: string;
    }
  | { type: 'found'; key: string; found: Found; account?: string }
  /** `waiting`: how many wait for an answer, in their block. */
  | { type: 'heading'; key: string; text: string; waiting?: Unread }
  /** The heading of the ones that are away. Everything after it stands at the end of the list. */
  | { type: 'away'; key: string; count: number; open: boolean }
  | Note;
/** Shorter text matches almost every message. */
export const searchMinimum = 2;
export const searchDelayMs = 250;
const foundPage = 50;
/** Rows read beyond the screen, so scrolling rarely waits. */
const ahead = 20;

/**
 * The list of one account. It reads only while shown, only what the screen needs, and again
 * only when the bridge says the account changed: no timers but the typing rest of a search.
 */
export class ListModel {
  filter: Filter = 'all';
  query = '';
  opened: Opened | null = null;
  /** The item the arrows are on. */
  cursor: string | null = null;
  /** Where the list is scrolled to, and a number that changes when it must go there. */
  scroll = 0;
  place = 0;
  /** Days change without any message, so the window's focus brings a new one. */
  now: Date;

  /** Whether the chats that are away show below their heading. */
  unfolded = false;

  private readonly away: Away | undefined;
  private readonly pending: Pending;
  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  private readonly clock: () => number;
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private built: readonly Item[] | null = null;
  private viewers = 0;

  private pages: Pages;
  /** They stand first, and most are too old for the first pages. */
  private readonly pinned: Pages;
  /** The unread chats, however old, for the ones that wait for an answer. */
  private readonly unread: Pages;
  /** Every chat, only while searching or for the names of the starred messages. */
  private pool: Pages | null = null;
  private readonly every: EveryChat;
  /** This list, for `every`. */
  private readonly viewer = {
    wanted: () => this.viewers > 0,
    changed: () => this.emit(),
  };
  /** Every chat too, while one that the others do not have is looked for. */
  private sought: Pages | null = null;
  /** Keeps the open chat in "Não lidas". */
  private readonly kept: Kept;
  private scrollBefore = 0;
  private found: Found[] = [];
  private offset = 0;
  /** One more for each text searched for, so a late answer is not taken for another. */
  private lookup = 0;
  /** What the message search is doing. */
  private searching: 'short' | 'waiting' | 'more' | 'done' | 'failed' = 'short';
  private foundReason = '';
  /** The starred messages, while they take the place of the chats. */
  private stars: Stars | null = null;
  private busy = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private readonly lines: Lines;
  private readonly texts: Texts;
  private readonly answers: Answers;
  /** How many chats the screen needs. */
  private reach = ahead;

  /** Names and agents' marks, the same as in the conversation. */
  readonly people: People;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    people: People,
    clock: () => number = Date.now,
    away?: Away,
    pending = new Pending(),
    every = new EveryChat(call, pending),
  ) {
    this.away = away;
    this.pending = pending;
    this.every = every;
    this.pages = this.open(queries.all);
    this.pinned = this.open({ pinned: true });
    this.unread = this.open(queries.unread);
    this.call = call;
    this.people = people;
    this.clock = clock;
    this.now = new Date(clock());
    this.answers = new Answers(call, () => this.emit());
    this.texts = new Texts(call);
    this.kept = new Kept(
      this.texts.page,
      pending,
      () => this.viewers > 0 && !this.pool && this.filter === 'unread',
      () => this.emit(),
    );
    this.lines = new Lines(
      call,
      people,
      clock,
      () => ({ shown: this.viewers > 0, starred: this.starred }),
      this.emit,
    );
    away?.subscribe(() => this.emit());
    // What was just asked for is on screen before anything is read.
    pending.subscribe(() => this.emit());
    // What agents sent also tells which chats are theirs.
    people.subscribe(() => this.emit(this.filter === 'agent'));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): number => this.version;
  /** The same object until another chat or message is chosen. */
  readonly openedSnapshot = (): Opened | null => this.opened;

  /** Something to draw changed: the items themselves, or only what a row says. */
  private readonly emit = (items = true): void => {
    const now = new Date(this.clock());
    // On another day the chats go under other headings.
    if (items || now.toDateString() !== this.now.toDateString())
      this.built = null;
    this.version++;
    this.now = now;
    for (const listener of this.listeners) listener();
  };

  /** Reads from now on. Returns what stops it. */
  readonly show = (): (() => void) => {
    this.viewers++;
    this.place++;
    // It can be another one by now.
    this.texts.textless = false;
    this.change();
    // It can have been asked for before the list was on screen.
    this.pool?.look(new Set(), Infinity);
    this.emit();
    return () => {
      if (--this.viewers) return;
      // It can hold every chat, so it does not outlive the screen.
      this.sought = null;
      if (this.query || this.starred) this.search('');
    };
  };

  /** The account changed. Hidden, it only remembers that. `EveryChat` hears of it by itself. */
  change(): void {
    this.lines.change();
    // First, so that a chat with a new message does not stand in its day for a moment.
    this.unread.touch();
    this.pages.touch();
    this.pinned.touch();
    this.sought?.touch();
    this.kept.touch();
    this.stars?.touch();
    this.answers.change();
    this.lines.read();
  }

  /** The window has the keyboard again, perhaps on another day. */
  readonly refreshDay = (): void => {
    if (new Date(this.clock()).toDateString() !== this.now.toDateString())
      this.emit(false);
  };

  scrolled(to: number): void {
    this.scroll = to;
  }

  /** What the screen is made of. The others are not read. */
  private get shown(): Pages[] {
    if (this.pool) return [this.pool];
    return [
      ...(this.filter === 'all' ? [this.unread] : []),
      this.pages,
      ...(withPins(this.filter) ? [this.pinned] : []),
    ];
  }

  private open(query: ConstructorParameters<typeof Pages>[1]): Pages {
    const shown = (): boolean => this.shown.includes(pages);
    const pages: Pages = new Pages(
      (command) => this.texts.page(command),
      query,
      () => this.viewers > 0 && shown(),
      () => {
        if (shown()) this.emit();
      },
      // Who waits for an answer stands above the days, and who is away has a count, so all of
      // them are read at once.
      () =>
        pages === this.unread
          ? 0
          : pages === this.pages && this.filter === 'all'
            ? (this.away?.oldest() ?? Infinity)
            : Infinity,
      this.pending,
    );
    return pages;
  }

  choose(filter: Filter): void {
    if (this.query || this.starred) this.search('');
    if (filter !== this.filter) {
      this.filter = filter;
      this.kept.drop();
      this.pages = this.open(queries[filter]);
      for (const pages of this.shown) pages.retry();
      if (filter === 'agent') this.people.start();
    }
    this.go(0);
  }

  /** Shows the chats that are away, or only how many. */
  unfold(open: boolean): void {
    this.unfolded = open;
    this.emit();
  }

  private readonly isAway = (chat: ChatRow): boolean =>
    (this.away?.until(chat) ?? null) !== null;

  /** When its time came, while it stands above for that. */
  private readonly backAt = (chat: ChatRow): number | null =>
    this.filter === 'all' ? (this.away?.back(chat) ?? null) : null;

  /** The chats that are away and when each comes back, the first one first. */
  private get snoozed(): { chat: ChatRow; until: number }[] {
    if (this.filter !== 'all' || this.pool) return [];
    return awayIn([...this.pinned.rows, ...this.pages.rows], this.away);
  }

  private go(scroll: number): void {
    this.cursor = null;
    this.scroll = scroll;
    this.place++;
    this.emit();
  }

  /** What is searched for: spaces around it do not count. */
  get searchText(): string {
    return this.query.trim();
  }

  get starred(): boolean {
    return this.stars !== null;
  }

  /** Shows the starred messages, until a filter or a search, also an empty one. */
  showStarred(): void {
    if (this.stars) return;
    if (this.query) this.search('');
    this.scrollBefore = this.scroll;
    const stars: Stars = new Stars(
      this.call,
      () => this.viewers > 0 && this.stars === stars,
      this.emit,
    );
    this.stars = stars;
    this.pool = this.every.open(this.viewer);
    stars.touch();
    this.go(0);
  }

  private leave(): void {
    this.pool = null;
    this.every.close(this.viewer);
    for (const pages of this.shown) pages.retry();
    this.go(this.scrollBefore);
  }

  search(query: string): void {
    if (this.stars) {
      this.stars = null;
      this.leave();
    }
    const before = this.searchText;
    this.query = query;
    const wanted = this.searchText;
    if (wanted === before) {
      this.emit(false);
      return;
    }
    clearTimeout(this.timer);
    this.lookup++;
    this.found = [];
    this.offset = 0;
    this.busy = false;
    this.searching = 'short';
    if (!wanted) return this.leave();
    if (!before) this.scrollBefore = this.scroll;
    this.pool ??= this.every.open(this.viewer);
    if (graphemes(wanted).length >= searchMinimum) {
      this.searching = 'waiting';
      this.timer = setTimeout(() => {
        this.searching = 'more';
        this.moreFound();
      }, searchDelayMs);
    }
    this.go(0);
  }

  /** Why something on screen could not be read. */
  get problem(): string | null {
    const sought = this.pool ? [] : [this.sought];
    const failed = [...this.shown, ...sought].find(
      (pages) => pages?.failed,
    )?.failed;
    if (failed) return `Não deu para ler as conversas. ${failed}`;
    if (this.agentsFailed)
      return 'Não deu para saber o que os agentes enviaram.';
    if (this.stars?.failed)
      return `Não deu para ler as mensagens favoritas. ${this.stars.failed}`;
    return this.searching === 'failed'
      ? `A busca nas mensagens falhou. ${this.foundReason}`
      : null;
  }

  private get agentsFailed(): boolean {
    const { agentsKnown, findingAgents } = this.people;
    return (
      this.filter === 'agent' && !this.pool && !agentsKnown && !findingAgents
    );
  }

  retry(): void {
    this.stars?.retry();
    this.answers.change();
    if (this.filter === 'agent') this.people.start();
    if (this.searching === 'failed') {
      this.searching = 'more';
      this.moreFound();
    }
    for (const pages of this.shown) pages.retry();
    this.sought?.retry();
    this.emit();
  }

  /** The pinned chats of this list. An older runtime answers with others, which say nothing. */
  private get first(): ChatRow[] {
    if (!withPins(this.filter)) return [];
    return this.pinned.rows.filter(
      ({ pinnedAt, archived, unread }) =>
        pinnedAt !== null &&
        archived !== true &&
        (this.filter === 'all' || unread === true),
    );
  }

  /** The unread chats of people with no other place in the list. Who wrote last there waits. */
  private get asking(): ChatRow[] {
    if (this.filter !== 'all' || this.pool) return [];
    return this.unread.rows.filter(
      (chat) =>
        canWait(chat) && !this.isAway(chat) && this.backAt(chat) === null,
    );
  }

  /** Whether others can still be found to wait for an answer. */
  get moreWait(): boolean {
    return (
      this.filter === 'all' &&
      (!this.unread.complete ||
        this.asking.some((chat) => this.answers.lastIsOwn(chat) === undefined))
    );
  }

  private byAgents() {
    const { pages, people, answers, isAway, reach } = this;
    return byAgents(pages.rows, people, answers, isAway, reach, ahead);
  }

  /** Reads who wrote last where the rows do not tell it, as far as the screen needs. */
  private findOut(): void {
    if (this.filter === 'all') this.answers.readLast(this.asking);
    if (this.filter !== 'agent') return;
    const { rows, reads, settled } = this.byAgents();
    this.answers.read(reads);
    if (settled && rows.length < this.reach && !this.pages.complete)
      this.pages.more();
  }

  /** The chats, or while searching the chats and then the messages found. */
  get items(): readonly Item[] {
    return (this.built ??= this.build());
  }

  private build(): Item[] {
    const note = (key: string, text: string, waiting = false): Note => ({
      type: 'note',
      key: `note:${key}`,
      text,
      waiting,
    });
    const none = (key: string, list: Filter | 'starred'): Item => ({
      ...note(key, nothing[list][1]),
      icon: nothing[list][0],
    });
    const chats = (
      rows: readonly ChatRow[],
      place?: { pinned: true } | { back: number } | { waiting: true },
    ) =>
      rows.map((chat) => ({
        type: 'chat' as const,
        key: chatKey(chat.jid),
        chat,
        ...place,
        says: this.lines.says(chat),
      }));
    const { pages, pool } = this;
    if (!pool && this.filter === 'agent') {
      const { rows, settled, unknown } = this.byAgents();
      const more = !(settled && pages.complete);
      const reading = settled && rows.length ? 'more' : 'chats';
      const notes = [
        ...(more && !pages.failed && !this.agentsFailed
          ? [note(reading, 'Carregando conversas…', true)]
          : []),
        ...(!more && !unknown && !rows.length ? [none('chats', 'agent')] : []),
        ...(unknown ? [note('unknown', 'Pode faltar conversa.')] : []),
      ];
      return [...inBlocks(chats(rows), (chat) => chat, this.now), ...notes];
    }
    if (!pool) {
      const [top, below] =
        this.filter === 'unread'
          ? this.kept.among(
              this.opened,
              this.first,
              pages.rows,
              this.pinned.rows,
            )
          : [this.first, pages.rows];
      const first = top.filter((chat) => !this.isAway(chat));
      const waits = this.shown.some(({ known, failed }) => !known && !failed);
      const above = new Set(first.flatMap(({ jids }) => jids));
      const rest = below.filter(
        (chat) =>
          !chat.jids.some((jid) => above.has(jid)) && !this.isAway(chat),
      );
      const snoozed = waits ? [] : this.snoozed;
      const away: Item[] = snoozed.length
        ? [
            {
              type: 'away',
              key: 'away',
              count: snoozed.length,
              open: this.unfolded,
            },
            ...(this.unfolded ? snoozed : []).map(({ chat, until }) => ({
              type: 'chat' as const,
              key: chatKey(chat.jid),
              chat,
              snoozed: until,
              says: this.lines.says(chat),
            })),
          ]
        : [];
      const waiting = this.answers
        .unanswered(this.asking)
        .filter(({ jids }) => !jids.some((jid) => above.has(jid)));
      // Until all are read, a pinned chat would jump, or look like the only one.
      if (!waits && first.length + rest.length + waiting.length) {
        const back = rest
          .flatMap((chat) => {
            const at = this.backAt(chat);
            return at === null ? [] : [{ chat, at }];
          })
          .sort((one, other) => other.at - one.at);
        const asked = new Set(waiting.flatMap(({ jids }) => jids));
        return [
          ...inBlocks(
            [
              ...chats(first, { pinned: true }),
              ...back.flatMap(({ chat, at }) => chats([chat], { back: at })),
              ...chats(waiting, { waiting: true }),
              ...chats(
                rest.filter(
                  (chat) =>
                    !chat.jids.some((jid) => asked.has(jid)) &&
                    this.backAt(chat) === null,
                ),
              ),
            ],
            (chat) => chat,
            this.now,
            this.moreWait,
          ),
          ...away,
        ];
      }
      // The problem has its own place.
      if (pages.failed) return away;
      if (waits || !pages.complete)
        return [note('chats', 'Carregando conversas…', true)];
      return [none('chats', this.filter), ...away];
    }
    const messages = (this.stars?.rows ?? this.found).map((found): Item => ({
      type: 'found',
      key: foundKey(found),
      found,
    }));
    if (this.stars) {
      const { complete, failed } = this.stars;
      // The problem has its own place.
      if (failed || (complete && messages.length)) return messages;
      return [
        ...messages,
        complete
          ? none('found', 'starred')
          : note('found', 'Carregando mensagens…', true),
      ];
    }
    const found = matching(pool.rows, this.searchText);
    const state = {
      short: `Digite ao menos ${searchMinimum} letras.`,
      waiting: 'Procurando…',
      more: 'Procurando…',
      failed: null,
      done: this.found.length ? null : 'Nenhuma mensagem com esse texto.',
    }[this.searching];
    return [
      { type: 'heading', key: 'heading:chats', text: 'Conversas' },
      ...chats(found),
      ...(found.length || pool.failed
        ? []
        : [
            note(
              'chats',
              pool.complete
                ? 'Nenhuma conversa com esse nome ou número.'
                : 'Procurando…',
              !pool.complete,
            ),
          ]),
      { type: 'heading', key: 'heading:found', text: 'Mensagens' },
      ...messages,
      ...(state ? [note('found', state, this.searching !== 'done')] : []),
    ];
  }

  /** The chat of a found message. Before it is read, nothing is said about its name. */
  chatOf(jid: string): Pick<ChatRow, 'title' | 'named' | 'archived'> {
    const chat = this.pool?.rows.find(({ jids }) => jids.includes(jid));
    if (chat) return chat;
    const phone = addressPhone(jid);
    const title = phone ?? (this.pool?.complete ? unnamed(jid) : '…');
    return { title, named: phone !== null, archived: null };
  }

  /** What the screen shows of `items`, so that only that is read. */
  look(first: number, end: number): void {
    const { items } = this;
    const seen = items.slice(first, end);
    // The ones that are away are on screen all the time, wherever the list is.
    const chats = [...seen, ...items.slice(end)].flatMap((item, index) =>
      item.type === 'chat' &&
      (index < seen.length || item.snoozed !== undefined)
        ? [item.chat]
        : [],
    );
    this.lines.look(
      chats,
      seen.flatMap((item) => (item.type === 'found' ? [item.found] : [])),
    );
    // Also folded, their number says how many are still away.
    const jids = new Set(
      [...chats, ...this.snoozed.map(({ chat }) => chat)].map(({ jid }) => jid),
    );
    if (this.pool) {
      this.pool.look(jids, Infinity);
      if (end > items.length - ahead) {
        this.stars?.more();
        this.moreFound();
      }
    } else {
      this.reach = end + ahead;
      // All of them again after each change: a read chat stays where it is, and says nothing.
      this.unread.look(new Set(this.unread.rows.map(({ jid }) => jid)), 1);
      // How many rows it takes to find the ones of agents is not known before.
      this.pages.look(
        jids,
        this.filter === 'agent' ? this.pages.depth : this.reach,
      );
      this.kept.look();
      this.findOut();
    }
    this.lines.read();
  }

  /** Reads the next page of message results. */
  private moreFound(): void {
    if (this.busy || this.searching !== 'more') return;
    this.busy = true;
    const query = this.searchText;
    const { lookup, offset } = this;
    const current = () => lookup === this.lookup;
    this.call({ command: 'search', query, limit: foundPage, offset })
      .then((data) => {
        if (!current()) return;
        const { rows, size } = withPage(this.found, data, query);
        this.found = rows;
        this.offset += size;
        this.searching = size === foundPage ? 'more' : 'done';
      })
      .catch((error: unknown) => {
        if (!current()) return;
        this.searching = 'failed';
        this.foundReason = reason(error);
      })
      .finally(() => {
        if (!current()) return;
        this.busy = false;
        this.emit();
      });
  }

  /** Opens a chat, or a message in its chat. */
  pick(key: string): void {
    const item = this.items.find((item) => item.key === key);
    if (item?.type === 'chat') this.start(item.chat, null, item.chat.jids);
    else if (item?.type === 'found')
      this.start(
        { jid: item.found.jid, title: this.chatOf(item.found.jid).title },
        item.found.brief.id,
      );
    else return;
    this.cursor = key;
    this.emit(this.filter === 'unread');
  }

  /** What is known of a chat, if it was read. */
  rowOf(jid: string): ChatRow | undefined {
    if (this.filter === 'unread') void this.items;
    const { opened } = this;
    const wanted = opened?.jids.includes(jid) ? opened.jids : [jid];
    return [
      ...(this.pool?.isReturning ? [] : (this.pool?.rows ?? [])),
      // Elsewhere they are not read again.
      ...(withPins(this.filter) ? this.pinned.rows : []),
      ...this.pages.rows,
      ...this.asking,
      ...(this.kept.row ? [this.kept.row] : []),
      ...(this.sought?.rows ?? []),
    ].find(({ jids }) => jids.some((one) => wanted.includes(one)));
  }

  /** The runtime says which addresses the open chat has by now. */
  settle(jids: readonly string[]): void {
    const opened = settled(this.opened, jids);
    if (opened === this.opened) return;
    this.opened = opened;
    this.emit();
  }

  /** Reads as far as it takes to find a chat, as an archived one, among all or those of `query`. */
  seek(jid: string, query: ConstructorParameters<typeof Pages>[1] = {}): void {
    if (this.pool || !this.viewers || this.rowOf(jid)) return;
    // Among the unread ones, a chat is no longer found once it is read.
    if (this.sought && (query.unread || !this.sought.query.unread)) return;
    const sought: Pages = new Pages(
      this.call,
      query,
      () => this.viewers > 0 && this.sought === sought,
      () => this.emit(false),
      undefined,
      this.pending,
    );
    this.sought = sought;
    sought.look(new Set([jid]), Infinity);
  }

  /** A chat without a row can still get one. */
  get seeking(): boolean {
    const from = this.pool ?? this.sought;
    return !!from && !from.complete && !from.failed;
  }

  /** Opens a chat at its newest messages, or at one of them, also one the list did not read yet. */
  openChat(jid: string, messageId: string | null = null, title?: string): void {
    const chat = this.rowOf(jid);
    this.start(
      { jid, title: title ?? (chat ?? this.chatOf(jid)).title },
      messageId,
      chat?.jids,
    );
    this.cursor = null;
    this.emit(this.filter === 'unread');
  }

  /** The person went on to a chat of another account of the same list, so it is open no more. */
  close(): void {
    if (!this.opened) return;
    this.opened = null;
    this.emit(this.filter === 'unread');
  }

  private start(
    { jid, title }: { jid: string; title: string },
    messageId: string | null,
    jids: readonly string[] = this.rowOf(jid)?.jids ?? [jid],
  ): void {
    this.away?.open(jids);
    if (!isOpen({ jids }, this.opened)) this.sought = null;
    const row = this.rowOf(jid);
    this.opened = opening({ jid, title }, messageId, jids, row, this.opened);
  }

  /** The item the keyboard acts on: where the arrows left it, else the open chat of a list. */
  get active(): number {
    return activeIn(this);
  }

  /** Moves by that many chats and results, and returns where it is now. */
  move(steps: number): number {
    const to = moved(this, steps);
    if (to < 0) return to;
    this.cursor = this.items[to]!.key;
    this.emit(false);
    return to;
  }

  /** Who wrote a starred message, before its text. A person's own chat already says it. */
  authorOf({ jid, brief }: Found): string {
    if (!this.starred) return '';
    if (brief.fromMe) return 'Você: ';
    return jid.endsWith('@g.us') && brief.participant
      ? `${firstName(this.people.mentioned(brief.participant))}: `
      : '';
  }

  previewOf(chat: ChatRow): Preview {
    return this.lines.of(chat);
  }
}
