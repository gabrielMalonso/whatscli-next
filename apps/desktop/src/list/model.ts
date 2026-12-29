import type { Call, ReadCommand } from '../bridge.ts';
import { isPerson } from '../conversation/people.ts';
import type { Unread } from '../unread.ts';
import type { Away } from '../snoozing/snoozes.ts';
import type { People } from '../conversation/people.ts';
import { Answers } from './answers.ts';
import { inBlocks, isRecent, recentSince } from './blocks.ts';
import { Pages, reason } from './pages.ts';
import { preview, readLatest } from './previews.ts';
import type { Latest, Preview } from './previews.ts';
import { foundKey, withPage } from './results.ts';
import type { Found } from './results.ts';
import type { ChatRow } from './rows.ts';
import { Stars } from './stars.ts';
import {
  addressPhone,
  firstName,
  graphemes,
  plainSearch,
  unnamed,
} from './text.ts';

export type Filter = 'all' | 'unread' | 'agent' | 'archived';
/** What each one asks for, with the terminal interface's rule: unknown stays in the main list. */
const queries = {
  all: { archived: 'not-true' },
  unread: { archived: 'not-true', unread: true },
  // Which of them an agent answered is found out here.
  agent: { archived: 'not-true' },
  archived: { archived: true },
} as const;

/** Where the pinned chats stand at the top. */
const withPins = (filter: Filter): boolean =>
  filter === 'all' || filter === 'unread';
/** WhatsApp itself writes from it, and takes no answer. */
const whatsApp = '0@s.whatsapp.net';

/** `account` is only in a list of several accounts, and says whose the row is. */
export type Item =
  /**
   * `pinned` when it stands at the top for being pinned, and `waiting` when it stands after those
   * because the person wrote last. `snoozed` when it is among the ones that are away, and until
   * when.
   */
  | {
      type: 'chat';
      key: string;
      chat: ChatRow;
      pinned?: true;
      waiting?: true;
      snoozed?: number;
      account?: string;
    }
  | { type: 'found'; key: string; found: Found; account?: string }
  /** `waiting`: how many wait for an answer, in their block. */
  | { type: 'heading'; key: string; text: string; waiting?: Unread }
  /** The heading of the ones that are away. Everything after it stands at the end of the list. */
  | { type: 'away'; key: string; count: number; open: boolean }
  /** `waiting` while there can still be more, and not that there is nothing. */
  | { type: 'note'; key: string; text: string; waiting: boolean };
/** What the conversation shows. `turn` changes when the same message is chosen again. */
export type Opened = {
  /** As in `Item`. */
  account?: string;
  jid: string;
  title: string;
  messageId: string | null;
  turn: number;
};

/** Shorter text matches almost every message. */
export const searchMinimum = 2;
export const searchDelayMs = 250;
const foundPage = 50;
/** Rows read beyond the screen, so scrolling rarely waits. */
const ahead = 20;
/** Reads of previews and names at once. The bridge runs four calls per account. */
const lanes = 3;
/** Chats whose preview is kept after they leave the screen. */
const keptPreviews = 200;
const hourMs = 3_600_000;

type Known = {
  /** The last message, its type and the activity it was read for. */
  key: string;
  turn: number;
  failed: boolean;
  latest: Latest;
};
/** Of every list, because two of them can open the same chat. */
let turns = 0;
const nothing: Latest = { last: null, message: null, reaction: null };
/** The type goes when the message is deleted, and comes when its content does. */
const previewKey = ({ last, timestamp }: ChatRow) =>
  `${last.id} ${last.contentType} ${timestamp}`;

/** Whether a message can still change without a newer one: a tick, an edit, a deletion. */
function settled({ last, message }: Latest, now: number): boolean {
  if (!message) return true;
  // The last one is not shown, and nothing in the row tells when this one changes.
  if (message.id !== last) return false;
  if (message.fromMe && message.status !== null && message.status < 4)
    return false;
  return now - (message.timestamp ?? 0) * 1000 > hourMs;
}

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
  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  private readonly clock: () => number;
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private built: readonly Item[] | null = null;
  private viewers = 0;
  /** One more for each change of the account. */
  private turn = 0;

  private pages = this.open(queries.all);
  /** They stand first, and most are too old for the first pages. */
  private readonly pinned = this.open({ pinned: true });
  /** Every chat, only while searching or for the names of the starred messages. */
  private pool: Pages | null = null;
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

  private visible: readonly ChatRow[] = [];
  private visibleFound: readonly Found[] = [];
  private readonly previews = new Map<string, Known>();
  private readonly answers: Answers;
  /** How many chats the screen needs. */
  private reach = ahead;
  private running = 0;

  /** Names and agents' marks, the same as in the conversation. */
  readonly people: People;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    people: People,
    clock: () => number = Date.now,
    away?: Away,
  ) {
    this.away = away;
    this.call = call;
    this.people = people;
    this.clock = clock;
    this.now = new Date(clock());
    this.answers = new Answers(call, () => this.emit());
    // What agents sent also tells which chats are theirs.
    away?.subscribe(() => this.emit());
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
    this.change();
    this.emit();
    return () => {
      if (--this.viewers) return;
      // Both hold every chat, so they do not outlive the screen.
      if (this.query || this.starred) this.search('');
    };
  };

  /** The account changed. Hidden, it only remembers that. */
  change(): void {
    this.turn++;
    this.pool?.touch();
    this.pages.touch();
    this.pinned.touch();
    this.stars?.touch();
    this.answers.change();
    this.details();
  }

  /** The window has the keyboard again, perhaps on another day. */
  readonly refreshDay = (): void => {
    if (new Date(this.clock()).toDateString() !== this.now.toDateString())
      this.emit(false);
  };

  scrolled(to: number): void {
    this.scroll = to;
  }

  private open(query: ConstructorParameters<typeof Pages>[1]): Pages {
    const shown = (): boolean =>
      this.pool
        ? pages === this.pool
        : pages === this.pages ||
          (pages === this.pinned && withPins(this.filter));
    const pages: Pages = new Pages(
      (command) => this.call(command),
      query,
      () => this.viewers > 0 && shown(),
      () => {
        if (shown()) this.emit();
      },
      // Who waits for an answer stands above the days, and who is away has a count, so all of
      // them are read at once.
      () =>
        pages === this.pages && this.filter === 'all'
          ? Math.min(
              recentSince(new Date(this.clock())),
              this.away?.oldest() ?? Infinity,
            )
          : Infinity,
    );
    return pages;
  }

  choose(filter: Filter): void {
    if (this.query || this.starred) this.search('');
    if (filter !== this.filter) {
      this.filter = filter;
      this.pages = this.open(queries[filter]);
      this.pages.retry();
      this.pinned.retry();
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

  /** The chats that are away and when each comes back, the first one first. */
  private get snoozed(): { chat: ChatRow; until: number }[] {
    if (this.filter !== 'all' || this.pool) return [];
    const seen = new Set<string>();
    return [...this.pinned.rows, ...this.pages.rows]
      .flatMap((chat) => {
        const until = this.away?.until(chat) ?? null;
        if (until === null || chat.jids.some((jid) => seen.has(jid))) return [];
        for (const jid of chat.jids) seen.add(jid);
        return [{ chat, until }];
      })
      .sort((one, other) => one.until - other.until);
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
    this.pool = this.open({});
    this.pool.look(new Set(), Infinity);
    stars.touch();
    this.go(0);
  }

  private leave(): void {
    this.pool = null;
    this.pages.retry();
    this.pinned.retry();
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
    if (!this.pool) {
      this.pool = this.open({});
      this.pool.look(new Set(), Infinity);
    }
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
    const failed = this.pool
      ? this.pool.failed
      : (this.pages.failed ??
        (withPins(this.filter) ? this.pinned.failed : null));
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
    (this.pool ?? this.pages).retry();
    if (!this.pool) this.pinned.retry();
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

  /** Whether a person of the last days can be waiting. A group never is. */
  private readonly canWait = (chat: ChatRow): boolean =>
    this.filter === 'all' &&
    !this.isAway(chat) &&
    isPerson(chat.jid) &&
    chat.jid !== whatsApp &&
    isRecent(chat.saidAt, this.now);

  /** Whether others can still be found to wait for an answer. */
  get moreWait(): boolean {
    return (
      this.filter === 'all' &&
      (!this.pages.covers(recentSince(this.now)) ||
        this.pages.rows.some(
          (chat) =>
            this.canWait(chat) && this.answers.lastIsOwn(chat) === undefined,
        ))
    );
  }

  /**
   * The chats where the last message of the account was sent by an agent, newest first, without
   * the ones that are still to find out.
   */
  private byAgents() {
    const { answers, people, pages } = this;
    const rows: ChatRow[] = [];
    const reads: ChatRow[] = [];
    let settled = people.agentsKnown;
    let unknown = false;
    for (const chat of settled ? pages.rows : []) {
      const { jids, phone, conflict, last } = chat;
      // One sent to the number can be stored under the LID, in a row that names only that.
      const number = conflict ? null : phone?.replace(/\D/g, '');
      if (
        this.isAway(chat) ||
        (!people.agentsWroteTo([...jids, `${number}@s.whatsapp.net`]) &&
          !people.isAgent(last.id))
      )
        continue;
      const needs = answers.needs(chat, 'own');
      if (needs && rows.length < this.reach && reads.length < ahead)
        reads.push(chat);
      const own = answers.lastOwn(chat);
      if (own === undefined) {
        if (needs) settled = false;
        else unknown = true;
      } else if (own !== null && people.isAgent(own)) rows.push(chat);
    }
    return { rows, reads, settled, unknown };
  }

  /** Reads who wrote last where the rows do not tell it, as far as the screen needs. */
  private findOut(): void {
    if (this.filter === 'all')
      this.answers.read(
        this.pages.rows.filter(
          (chat) => this.canWait(chat) && this.answers.needs(chat, 'last'),
        ),
      );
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
    const note = (key: string, text: string, waiting = false): Item => ({
      type: 'note',
      key: `note:${key}`,
      text,
      waiting,
    });
    const chats = (
      rows: readonly ChatRow[],
      place?: { pinned: true } | { waiting: true },
    ) =>
      rows.map((chat) => ({
        type: 'chat' as const,
        key: chatKey(chat.jid),
        chat,
        ...place,
      }));
    const { pages, pool, pinned } = this;
    if (!pool && this.filter === 'agent') {
      const { rows, settled, unknown } = this.byAgents();
      const more = !(settled && pages.complete);
      const notes = [
        ...(more && !pages.failed && !this.agentsFailed
          ? [note('chats', 'Carregando conversas…', true)]
          : []),
        ...(!more && !unknown && !rows.length
          ? [note('chats', 'Nenhuma conversa aqui.')]
          : []),
        ...(unknown ? [note('unknown', 'Pode faltar conversa.')] : []),
      ];
      return [...inBlocks(chats(rows), (chat) => chat, this.now), ...notes];
    }
    if (!pool) {
      const first = this.first.filter((chat) => !this.isAway(chat));
      const waits =
        (withPins(this.filter) && !pinned.known && !pinned.failed) ||
        (!pages.known && !pages.failed);
      const above = new Set(first.flatMap(({ jids }) => jids));
      const rest = pages.rows.filter(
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
            })),
          ]
        : [];
      // Until both are read, a pinned chat would jump, or look like the only one.
      if (!waits && first.length + rest.length) {
        const waiting = new Set(
          rest
            .filter(
              (chat) =>
                this.canWait(chat) && this.answers.lastIsOwn(chat) === false,
            )
            .sort((one, other) => other.saidAt! - one.saidAt!),
        );
        return [
          ...inBlocks(
            [
              ...chats(first, { pinned: true }),
              ...chats([...waiting], { waiting: true }),
              ...chats(rest.filter((chat) => !waiting.has(chat))),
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
      return [
        note(
          'chats',
          this.filter === 'unread'
            ? 'Nenhuma conversa não lida.'
            : this.filter === 'archived'
              ? 'Nenhuma conversa arquivada.'
              : 'Nenhuma conversa aqui.',
        ),
        ...away,
      ];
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
        note(
          'found',
          complete ? 'Nenhuma mensagem favorita.' : 'Carregando mensagens…',
          !complete,
        ),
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
    this.visible = [...seen, ...items.slice(end)].flatMap((item, index) =>
      item.type === 'chat' &&
      (index < seen.length || item.snoozed !== undefined)
        ? [item.chat]
        : [],
    );
    this.visibleFound = seen.flatMap((item) =>
      item.type === 'found' ? [item.found] : [],
    );
    // Also folded, their number says how many are still away.
    const jids = new Set(
      [...this.visible, ...this.snoozed.map(({ chat }) => chat)].map(
        ({ jid }) => jid,
      ),
    );
    if (this.pool) {
      this.pool.look(jids, Infinity);
      if (end > items.length - ahead) {
        this.stars?.more();
        this.moreFound();
      }
    } else {
      this.reach = end + ahead;
      // How many rows it takes to find the ones of agents is not known before.
      this.pages.look(
        jids,
        this.filter === 'agent' ? this.pages.depth : this.reach,
      );
      this.findOut();
    }
    this.details();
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

  /** Opens a chat, or a message in its chat. Nothing is marked read. */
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
    this.emit(false);
  }

  /** Opens a chat at its newest messages, also one the list did not read yet. */
  openChat(jid: string): void {
    const chat = [...this.pages.rows, ...this.pinned.rows].find(({ jids }) =>
      jids.includes(jid),
    );
    this.start(
      { jid, title: (chat ?? this.chatOf(jid)).title },
      null,
      chat?.jids,
    );
    this.cursor = null;
    this.emit(false);
  }

  private start(
    { jid, title }: { jid: string; title: string },
    messageId: string | null,
    jids: readonly string[] = [jid],
  ): void {
    const { opened } = this;
    if (opened && jids.includes(opened.jid) && !opened.messageId && !messageId)
      return;
    this.opened = { jid, title, messageId, turn: ++turns };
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
    const known = this.previews.get(chat.jid);
    return preview(chat, known?.latest, this.people.mentioned, (id) =>
      this.people.isAgent(id),
    );
  }

  /** Previews come after the rows, a few at a time, and names after what mentions them. */
  private details(): void {
    if (!this.viewers) return;
    const { authors, mentions } = this.named();
    this.people.want([...authors, ...mentions]);
    // Which numbers are the account's own is known only then.
    if (mentions.length || this.visible.some(({ last }) => last.fromMe))
      this.people.start();
    while (this.running < lanes) {
      const job = this.nextPreview();
      if (!job) return;
      this.running++;
      void job.finally(() => {
        this.running--;
        this.emit(false);
        this.details();
      });
    }
  }

  private nextPreview(): Promise<void> | null {
    for (const chat of this.visible) {
      const known = this.previews.get(chat.jid);
      const key = previewKey(chat);
      if (
        known?.key === key &&
        (known.turn === this.turn ||
          (!known.failed && settled(known.latest, this.clock())))
      )
        continue;
      const next: Known = {
        key,
        turn: this.turn,
        failed: false,
        // The text stays while it is read again, but a reaction only with its activity.
        latest: known?.key === key ? known.latest : nothing,
      };
      this.previews.delete(chat.jid);
      this.previews.set(chat.jid, next);
      for (const jid of this.previews.keys()) {
        if (this.previews.size <= keptPreviews) break;
        this.previews.delete(jid);
      }
      return this.call({
        command: 'messages',
        jid: chat.jid,
        limit: 20,
        offset: 0,
      })
        .then((data) => {
          next.latest = readLatest(data, chat);
        })
        .catch(() => {
          // The row says less until the next change tries again.
          next.failed = true;
        });
    }
    return null;
  }

  /** Who the rows on screen name. */
  private named(): { authors: string[]; mentions: string[] } {
    const latest = this.visible.flatMap(
      ({ jid }) => this.previews.get(jid)?.latest ?? [],
    );
    return {
      authors: [
        ...latest.flatMap(({ reaction, message }) => [reaction, message]),
        // A result of a search does not say who wrote it.
        ...(this.starred ? this.visibleFound.map(({ brief }) => brief) : []),
      ].flatMap((row) =>
        row && !row.fromMe && row.participant ? [row.participant] : [],
      ),
      mentions: [
        ...latest.flatMap(({ reaction, message }) => [
          ...(reaction?.target?.mentions ?? []),
          ...(message?.mentions ?? []),
        ]),
        ...this.visibleFound.flatMap(({ brief }) => brief.mentions),
      ],
    };
  }
}

/** The chats with this in their name or number, without regard to accents. */
export function matching<Row extends Pick<ChatRow, 'title' | 'phone'>>(
  rows: readonly Row[],
  text: string,
): Row[] {
  const query = plainSearch(text);
  const digits = query.replace(/\D/g, '');
  const number = /^[\d\s+().-]+$/.test(query) || digits.length > 3;
  return rows.filter(
    ({ title, phone }) =>
      plainSearch(title).includes(query) ||
      (number && !!digits && !!phone?.replace(/\D/g, '').includes(digits)),
  );
}

type Place = Pick<ListModel, 'items' | 'cursor' | 'opened' | 'searchText'>;

/** Where the arrows are in a list, else its open chat. */
export function activeIn({ items, cursor, opened, searchText }: Place): number {
  // A row's own address can change to the person's other one.
  const at = (key: string) =>
    items.findIndex((item) =>
      item.type === 'chat'
        ? item.chat.jids.some((jid) => chatKey(jid, item.account) === key)
        : item.key === key,
    );
  const index = cursor === null ? -1 : at(cursor);
  if (index >= 0 || !opened || searchText) return index;
  return at(chatKey(opened.jid, opened.account));
}

/** Where that many chats and results from there is, or -1 without any. */
export function moved(list: Place, steps: number): number {
  const real = list.items.flatMap((item, index) =>
    item.type === 'chat' || item.type === 'found' ? [index] : [],
  );
  const from = real.indexOf(activeIn(list));
  // The first arrow only shows where the keyboard is.
  const to = from < 0 && Number.isFinite(steps) ? 0 : from + steps;
  return real[Math.max(0, Math.min(to, real.length - 1))] ?? -1;
}

export const chatKey = (jid: string, account = ''): string =>
  `chat:${account}${account && ':'}${jid}`;
