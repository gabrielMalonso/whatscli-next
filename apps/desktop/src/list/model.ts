import type { Call, ReadCommand } from '../bridge.ts';
import type { People } from '../conversation/people.ts';
import { record } from '../json.ts';
import { Pages, reason } from './pages.ts';
import { preview, readFound, readLatest } from './previews.ts';
import type { Brief, Latest, Preview } from './previews.ts';
import { strange } from './rows.ts';
import type { ChatRow } from './rows.ts';
import {
  addressPhone,
  firstName,
  graphemes,
  plainSearch,
  unnamed,
} from './text.ts';

export type Filter = 'all' | 'unread' | 'archived';
/** The owner's three, with the terminal interface's rule: unknown stays in the main list. */
const queries = {
  all: { archived: 'not-true' },
  unread: { archived: 'not-true', unread: true },
  archived: { archived: true },
} as const;

/**
 * A message the runtime found, with its whole text to locate what matched. The starred ones have
 * no query.
 */
export type Found = { jid: string; brief: Brief; text: string; query: string };
/** `account` is only in a list of several accounts, and says whose the row is. */
export type Item =
  /** `pinned` when it stands at the top for being pinned. */
  | {
      type: 'chat';
      key: string;
      chat: ChatRow;
      pinned?: true;
      account?: string;
    }
  | { type: 'found'; key: string; found: Found; account?: string }
  | { type: 'heading'; key: string; text: string }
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
const largestFoundPage = 100;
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
  /** Whether it shows the starred messages, and no chats. */
  starred = false;
  opened: Opened | null = null;
  /** The item the arrows are on. */
  cursor: string | null = null;
  /** Where the list is scrolled to, and a number that changes when it must go there. */
  scroll = 0;
  place = 0;
  /** Days change without any message, so the window's focus brings a new one. */
  now = new Date();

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
  /** The starred messages changed since they were read. */
  private stale = false;
  private busy = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private visible: readonly ChatRow[] = [];
  private visibleFound: readonly Found[] = [];
  private readonly previews = new Map<string, Known>();
  private running = 0;

  /** Names and agents' marks, the same as in the conversation. */
  readonly people: People;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    people: People,
    clock: () => number = Date.now,
  ) {
    this.call = call;
    this.people = people;
    this.clock = clock;
    people.subscribe(() => this.emit(false));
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
    if (items) this.built = null;
    this.version++;
    this.now = new Date(this.clock());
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
    if (this.starred) {
      this.stale = true;
      this.searching = 'more';
      this.moreFound();
    }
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
          (pages === this.pinned && this.filter !== 'archived');
    const pages: Pages = new Pages(
      (command) => this.call(command),
      query,
      () => this.viewers > 0 && shown(),
      () => {
        if (shown()) this.emit();
      },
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
    }
    this.go(0);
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

  /** Shows the starred messages, until a filter or a search, also an empty one. */
  showStarred(): void {
    if (this.starred) return;
    if (this.query) this.search('');
    this.scrollBefore = this.scroll;
    this.starred = true;
    this.pool = this.open({});
    this.pool.look(new Set(), Infinity);
    this.searching = 'more';
    this.moreFound();
    this.go(0);
  }

  private forget(): void {
    clearTimeout(this.timer);
    this.lookup++;
    this.found = [];
    this.offset = 0;
    this.busy = this.stale = false;
    this.searching = 'short';
  }

  private leave(): void {
    this.pool = null;
    this.pages.retry();
    this.pinned.retry();
    this.go(this.scrollBefore);
  }

  search(query: string): void {
    if (this.starred) {
      this.starred = false;
      this.forget();
      this.leave();
    }
    const before = this.searchText;
    this.query = query;
    const wanted = this.searchText;
    if (wanted === before) {
      this.emit(false);
      return;
    }
    this.forget();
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
        (this.filter === 'archived' ? null : this.pinned.failed));
    if (failed) return `Não deu para ler as conversas. ${failed}`;
    if (this.searching !== 'failed') return null;
    return this.starred
      ? `Não deu para ler as mensagens favoritas. ${this.foundReason}`
      : `A busca nas mensagens falhou. ${this.foundReason}`;
  }

  retry(): void {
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
    if (this.filter === 'archived') return [];
    return this.pinned.rows.filter(
      ({ pinnedAt, archived, unread }) =>
        pinnedAt !== null &&
        archived !== true &&
        (this.filter === 'all' || unread === true),
    );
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
    const chats = (rows: readonly ChatRow[], pinned?: true) =>
      rows.map((chat): Item => ({
        type: 'chat',
        key: chatKey(chat.jid),
        chat,
        ...(pinned && { pinned }),
      }));
    const { pages, pool, pinned } = this;
    if (!pool) {
      const first = this.first;
      const waits =
        (this.filter !== 'archived' && !pinned.known && !pinned.failed) ||
        (!pages.known && !pages.failed);
      const above = new Set(first.flatMap(({ jids }) => jids));
      const rest = pages.rows.filter(
        ({ jids }) => !jids.some((jid) => above.has(jid)),
      );
      // Until both are read, a pinned chat would jump, or look like the only one.
      if (!waits && first.length + rest.length)
        return [...chats(first, true), ...chats(rest)];
      // The problem has its own place.
      if (pages.failed) return [];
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
      ];
    }
    const messages = this.found.map((found): Item => ({
      type: 'found',
      key: foundKey(found),
      found,
    }));
    if (this.starred) {
      const reading = this.searching === 'more';
      // The problem has its own place.
      if (messages.length ? !reading : this.searching === 'failed')
        return messages;
      return [
        ...messages,
        note(
          'found',
          reading ? 'Carregando mensagens…' : 'Nenhuma mensagem favorita.',
          reading,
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
    this.visible = seen.flatMap((item) =>
      item.type === 'chat' ? [item.chat] : [],
    );
    this.visibleFound = seen.flatMap((item) =>
      item.type === 'found' ? [item.found] : [],
    );
    const jids = new Set(this.visible.map(({ jid }) => jid));
    if (this.pool) {
      this.pool.look(jids, Infinity);
      if (end > items.length - ahead) this.moreFound();
    } else this.pages.look(jids, end + ahead);
    this.details();
  }

  /**
   * Reads the next page of messages, or again as many as there are when their stars changed. Those
   * past the largest page the runtime gives come back as the screen needs them.
   */
  private moreFound(): void {
    if (this.busy || this.searching !== 'more' || !this.viewers) return;
    this.busy = true;
    const query = this.searchText;
    const { lookup, stale: again } = this;
    this.stale = false;
    const current = () => lookup === this.lookup;
    const offset = again ? 0 : this.offset;
    const limit =
      again && this.offset > foundPage ? largestFoundPage : foundPage;
    this.call(
      this.starred
        ? { command: 'starred', limit, offset }
        : { command: 'search', query, limit, offset },
    )
      .then((data) => {
        if (!current()) return;
        if (!Array.isArray(data)) throw new Error(strange);
        const before = again ? [] : this.found;
        const known = new Set(before.map(foundKey));
        const more: Found[] = [];
        for (const item of data) {
          const row = readFound(item);
          if (!row || row.jid === 'status@broadcast') continue;
          const found = {
            jid: row.jid,
            brief: row.brief,
            text: row.text,
            query,
          };
          // A message that arrived since moves the pages by one.
          const key = foundKey(found);
          if (known.has(key)) continue;
          known.add(key);
          more.push(found);
        }
        this.found = [...before, ...more];
        this.offset = offset + data.length;
        this.searching = data.length === limit || this.stale ? 'more' : 'done';
      })
      .catch((error: unknown) => {
        if (!current()) return;
        this.stale ||= again;
        this.searching = 'failed';
        this.foundReason =
          this.starred && record(error)?.code === 'INVALID_ARGUMENT'
            ? 'Atualize o runtime desta conta.'
            : reason(error);
      })
      .finally(() => {
        if (!current()) return;
        this.busy = false;
        this.emit();
        if (this.stale) this.moreFound();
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
export function matching(rows: readonly ChatRow[], text: string): ChatRow[] {
  const query = plainSearch(text);
  const digits = query.replace(/\D/g, '');
  const number = /^[\d\s+().-]+$/.test(query) || digits.length > 3;
  return rows.filter(
    ({ title, phone }) =>
      plainSearch(title).includes(query) ||
      (number && !!digits && !!phone?.includes(digits)),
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
const foundKey = ({ jid, brief }: Found): string =>
  `found:${jid}:${brief.fromMe}:${brief.participant}:${brief.id}`;
