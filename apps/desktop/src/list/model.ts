import type { BridgeEvent, Call, ReadCommand } from '../bridge.ts';
import { record } from '../json.ts';
import { Pages, reason } from './pages.ts';
import { preview, readFound, readLatest } from './previews.ts';
import type { Brief, Latest, Preview } from './previews.ts';
import { list, number, readLabels, strange, text } from './rows.ts';
import type { ChatRow } from './rows.ts';
import {
  addressPhone,
  excerpt,
  graphemes,
  labelName,
  plainSearch,
  unnamed,
} from './text.ts';
import type { Excerpt, Label } from './text.ts';

export type Filter = 'all' | 'unread' | 'archived';
/** The owner's three, with the terminal interface's rule: unknown stays in the main list. */
const queries = {
  all: { archived: 'not-true' },
  unread: { archived: 'not-true', unread: true },
  archived: { archived: true },
} as const;

/** A message the runtime found, with the matched text apart when it can be located. */
export type Found = { jid: string; brief: Brief; excerpt: Excerpt | null };
export type Item =
  | { type: 'chat'; key: string; chat: ChatRow }
  | { type: 'found'; key: string; found: Found }
  | { type: 'heading'; key: string; text: string }
  | { type: 'note'; key: string; text: string };
/** What the conversation shows. `turn` changes when the same message is chosen again. */
export type Opened = {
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
const nameMs = 300_000;
const hourMs = 3_600_000;
const eventPage = 100;
/** Keys of messages typed in the terminal interface; every other recorded key is an agent's. */
const typedKey = 'whatscli-tui-';

type Known = {
  /** The last message, its type and the activity it was read for. */
  key: string;
  turn: number;
  failed: boolean;
  latest: Latest;
};
const nothing: Latest = { message: null, reaction: null };
/** The type goes when the message is deleted, and comes when its content does. */
const previewKey = ({ last, timestamp }: ChatRow) =>
  `${last.id} ${last.contentType} ${timestamp}`;

/** Whether a message can still change without a newer one: a tick, an edit, a deletion. */
function settled({ message }: Latest, now: number): boolean {
  if (!message) return true;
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
  now = new Date();

  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  private readonly clock: () => number;
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private built: readonly Item[] | null = null;
  private viewers = 0;
  /** One more for each change of the account. */
  private turn = 0;

  private pages = this.open('all');
  /** Every chat, only while searching. */
  private pool: Pages | null = null;
  private scrollBefore = 0;
  private found: Found[] = [];
  private offset = 0;
  /** One more for each text searched for, so a late answer is not taken for another. */
  private lookup = 0;
  /** What the message search is doing. */
  private searching: 'short' | 'waiting' | 'more' | 'done' | 'failed' = 'short';
  private foundReason = '';
  private busy = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private visible: readonly ChatRow[] = [];
  private readonly previews = new Map<string, Known>();
  private readonly names = new Map<
    string,
    { name: string | null; at: number }
  >();
  private readonly agents = new Set<string>();
  private journal = 0;
  private journalTurn = -1;
  private running = 0;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    clock: () => number = Date.now,
  ) {
    this.call = call;
    this.clock = clock;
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
      // A search holds every chat, so it does not outlive the screen.
      if (this.query) this.search('');
    };
  };

  /** The account changed. Hidden, it only remembers that. */
  change(): void {
    this.turn++;
    (this.pool ?? this.pages).touch();
    if (this.pool) this.pages.touch();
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

  private open(filter: Filter | null): Pages {
    const pages: Pages = new Pages(
      (command) => this.call(command),
      filter ? queries[filter] : {},
      () => this.viewers > 0 && pages === (this.pool ?? this.pages),
      () => {
        if (pages !== (this.pool ?? this.pages)) return;
        this.emit();
      },
    );
    return pages;
  }

  choose(filter: Filter): void {
    if (this.query) this.search('');
    if (filter !== this.filter) {
      this.filter = filter;
      this.pages = this.open(filter);
      this.pages.retry();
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

  search(query: string): void {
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
    if (!wanted) {
      this.pool = null;
      this.pages.retry();
      this.go(this.scrollBefore);
      return;
    }
    if (!before) this.scrollBefore = this.scroll;
    if (!this.pool) {
      this.pool = this.open(null);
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
    const failed = (this.pool ?? this.pages).failed;
    if (failed) return `Não deu para ler as conversas. ${failed}`;
    return this.searching === 'failed'
      ? `A busca nas mensagens falhou. ${this.foundReason}`
      : null;
  }

  retry(): void {
    if (this.searching === 'failed') {
      this.searching = 'more';
      this.moreFound();
    }
    (this.pool ?? this.pages).retry();
    this.emit();
  }

  /** The chats, or while searching the chats and then the messages found. */
  get items(): readonly Item[] {
    return (this.built ??= this.build());
  }

  private build(): Item[] {
    const note = (key: string, text: string): Item => ({
      type: 'note',
      key: `note:${key}`,
      text,
    });
    const chats = (rows: readonly ChatRow[]) =>
      rows.map((chat): Item => ({
        type: 'chat',
        key: `chat:${chat.jid}`,
        chat,
      }));
    const { pages, pool } = this;
    if (!pool) {
      if (pages.rows.length) return chats(pages.rows);
      // The problem has its own place.
      if (pages.failed) return [];
      if (!pages.complete) return [note('chats', 'Carregando conversas…')];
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
    const matching = this.matching(pool.rows);
    const state = {
      short: `Digite ao menos ${searchMinimum} letras.`,
      waiting: 'Procurando…',
      more: 'Procurando…',
      failed: null,
      done: this.found.length ? null : 'Nenhuma mensagem com esse texto.',
    }[this.searching];
    return [
      { type: 'heading', key: 'heading:chats', text: 'Conversas' },
      ...chats(matching),
      ...(matching.length || pool.failed
        ? []
        : [
            note(
              'chats',
              pool.complete
                ? 'Nenhuma conversa com esse nome ou número.'
                : 'Procurando…',
            ),
          ]),
      { type: 'heading', key: 'heading:found', text: 'Mensagens' },
      ...this.found.map((found): Item => ({
        type: 'found',
        key: foundKey(found),
        found,
      })),
      ...(state ? [note('found', state)] : []),
    ];
  }

  private matching(rows: readonly ChatRow[]): ChatRow[] {
    const query = plainSearch(this.searchText);
    const digits = query.replace(/\D/g, '');
    const number = /^[\d\s+().-]+$/.test(query) || digits.length > 3;
    return rows.filter(
      ({ title, phone }) =>
        plainSearch(title).includes(query) ||
        (number && !!digits && !!phone?.includes(digits)),
    );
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
    this.visible = items
      .slice(first, end)
      .flatMap((item) => (item.type === 'chat' ? [item.chat] : []));
    const jids = new Set(this.visible.map(({ jid }) => jid));
    if (this.pool) {
      this.pool.look(jids, Infinity);
      if (end > items.length - ahead) this.moreFound();
    } else this.pages.look(jids, end + ahead);
    this.details();
  }

  /** Reads the next page of message results. */
  private moreFound(): void {
    if (this.busy || this.searching !== 'more') return;
    this.busy = true;
    const query = this.searchText;
    const { lookup } = this;
    const current = () => lookup === this.lookup;
    this.call({
      command: 'search',
      query,
      limit: foundPage,
      offset: this.offset,
    })
      .then((data) => {
        if (!current()) return;
        if (!Array.isArray(data)) throw new Error(strange);
        const known = new Set(this.found.map(foundKey));
        const more: Found[] = [];
        for (const item of data) {
          const row = readFound(item);
          if (!row || row.jid === 'status@broadcast') continue;
          const found = {
            jid: row.jid,
            brief: row.brief,
            excerpt: excerpt(row.text, query),
          };
          // A message that arrived since moves the pages by one.
          const key = foundKey(found);
          if (known.has(key)) continue;
          known.add(key);
          more.push(found);
        }
        this.found = [...this.found, ...more];
        this.offset += data.length;
        this.searching = data.length === foundPage ? 'more' : 'done';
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

  private start(
    { jid, title }: { jid: string; title: string },
    messageId: string | null,
    jids: readonly string[] = [jid],
  ): void {
    const { opened } = this;
    if (opened && jids.includes(opened.jid) && !opened.messageId && !messageId)
      return;
    this.opened = { jid, title, messageId, turn: (opened?.turn ?? 0) + 1 };
  }

  /** The item the keyboard acts on: where the arrows left it, else the open chat of a list. */
  get active(): number {
    // A row's own address can change to the person's other one.
    const at = (key: string) =>
      this.items.findIndex((item) =>
        item.type === 'chat'
          ? item.chat.jids.some((jid) => `chat:${jid}` === key)
          : item.key === key,
      );
    const cursor = this.cursor === null ? -1 : at(this.cursor);
    if (cursor >= 0 || !this.opened || this.searchText) return cursor;
    return at(`chat:${this.opened.jid}`);
  }

  /** Moves by that many chats and results, and returns where it is now. */
  move(steps: number): number {
    const { items } = this;
    const real = items.flatMap((item, index) =>
      item.type === 'chat' || item.type === 'found' ? [index] : [],
    );
    if (!real.length) return -1;
    const from = real.indexOf(this.active);
    const to = Math.max(
      0,
      // The first arrow only shows where the keyboard is.
      Math.min(
        from < 0 && Number.isFinite(steps) ? 0 : from + steps,
        real.length - 1,
      ),
    );
    this.cursor = items[real[to]!]!.key;
    this.emit(false);
    return real[to]!;
  }

  /** A name for any address, without guessing a phone number from a LID. */
  readonly personName = (jid: string): string =>
    this.names.get(jid)?.name ?? addressPhone(jid) ?? unnamed(jid);

  previewOf(chat: ChatRow): Preview {
    const known = this.previews.get(chat.jid);
    return preview(chat, known?.latest, this.personName, (id) =>
      this.agents.has(id),
    );
  }

  /** Previews, names and agents' marks come after the rows, a few at a time. */
  private details(): void {
    while (this.running < lanes && this.viewers) {
      const job = this.nextPreview() ?? this.nextName() ?? this.nextEvents();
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

  private nextName(): Promise<void> | null {
    for (const { jid: chat } of this.visible) {
      const latest = this.previews.get(chat)?.latest;
      for (const row of [latest?.reaction, latest?.message]) {
        const jid = row?.fromMe ? null : row?.participant;
        const known = jid && this.names.get(jid);
        if (!jid || (known && this.clock() - known.at < nameMs)) continue;
        const name = known ? known.name : null;
        this.names.set(jid, { name, at: this.clock() });
        return this.call({ command: 'contact', jid }).then(
          (data) => {
            const view = record(data);
            const labels = list(view?.contacts).flatMap((item): Label[] => {
              const contact = record(item);
              return readLabels(
                Object.entries(record(contact?.metadata) ?? {}).map(
                  ([field, value]) => ({
                    field,
                    value: record(value)?.value,
                    jid: contact?.jid,
                  }),
                ),
              );
            });
            const conflict = record(view?.mapping)?.status === 'conflict';
            this.names.set(jid, {
              name: labelName(labels, jid, conflict),
              at: this.clock(),
            });
          },
          () => {},
        );
      }
    }
    return null;
  }

  /** The runtime's record of what was sent under a key: once from the start, then the new. */
  private nextEvents(): Promise<void> | null {
    if (
      this.journalTurn === this.turn ||
      !this.visible.some(({ last }) => last.fromMe)
    )
      return null;
    const { turn } = this;
    this.journalTurn = turn;
    return this.call({
      command: 'events',
      after: this.journal,
      kind: 'operation-attempt',
    }).then(
      (data) => {
        const rows = list(data);
        for (const item of rows) {
          const row = record(item);
          const attempt = record(row?.data);
          const [key, id] = [text(attempt?.key), text(attempt?.messageId)];
          this.journal = Math.max(this.journal, number(row?.sequence) ?? 0);
          if (key !== null && id !== null && !key.startsWith(typedKey))
            this.agents.add(id);
        }
        // There are more: `details` asks for them next.
        if (rows.length >= eventPage) this.journalTurn = -1;
      },
      () => {},
    );
  }
}

const foundKey = ({ jid, brief }: Found): string =>
  `found:${jid}:${brief.fromMe}:${brief.participant}:${brief.id}`;

/** One list per account, so each keeps its filter, chosen chat and place. */
export class Lists {
  private readonly models = new Map<string, ListModel>();
  private readonly call: Call;

  constructor(call: Call) {
    this.call = call;
  }

  of(account: string): ListModel {
    let model = this.models.get(account);
    if (!model) {
      model = new ListModel((command) => this.call(account, command));
      this.models.set(account, model);
    }
    return model;
  }

  readonly receive = (event: BridgeEvent): void => {
    if (event.type === 'changed') this.models.get(event.account)?.change();
  };
}
