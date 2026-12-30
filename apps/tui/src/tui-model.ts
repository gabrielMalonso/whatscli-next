import { randomUUID } from 'node:crypto';
import { CommandError } from '../../../src/errors.js';
import { isLid, isPn } from '../../../src/identity.js';
import { record } from '../../../src/protocol.js';
import type { MessageSelector } from '../../../src/protocol.js';
import type { Joined, RequestRecord } from '../../../src/store-types.js';
import { Arrivals } from './tui-arrivals.js';
import {
  chatState,
  covers,
  formatPhone,
  isListed,
  jidsOf,
  labelName,
  listed,
  previewKey,
  writable,
} from './tui-chats.js';
import type { ChatState } from './tui-chats.js';
import type { TypedEvent } from './tui-input.js';
import { Journal, ownKey } from './tui-journal.js';
import { chatItems, messageItems, pointed } from './tui-menu-items.js';
import {
  latestReaction,
  messageKey,
  ownReaction,
  quoteSelector,
  plainSearch,
  sameEmoji,
} from './tui-messages.js';
import type { Arrival } from './tui-notify.js';
import {
  mayBeForEither,
  reactionRefusal,
  refusal,
  refusals,
  refused,
  separated,
} from './tui-refusals.js';
import { graphemes, safeText } from './tui-screen.js';
import { Search } from './tui-search.js';
import { edit } from './tui-text.js';
import type {
  Action,
  Attempt,
  ChatRow,
  Draft,
  Filter,
  FoundMessage,
  LatestReaction,
  Menu,
  MenuTarget,
  Message,
  Outgoing,
  Point,
  Preview,
  TuiCall,
  TuiCommand,
} from './tui-types.js';

export const filters: readonly Filter[] = ['all', 'unread', 'archived'];
/** How long the runtime waits for WhatsApp to accept a reaction before it answers. */
const reactionAckMs = 5000;
const chatPage = 100;
/** Rows the list asks for at a time, more than any screen shows. */
const listPage = 50;
const messagePage = 60;
const idleRefreshMs = 15000;
/** How far back a found message is looked for: pages of the runtime's largest size. */
const seekPage = 100;
export const seekPages = 20;
const markMs = 2500;
export class Model {
  chats: ChatRow[] = [];
  current: ChatRow | null = null;
  messages: Message[] = [];
  outbox: Outgoing[] = [];
  requests = new Map<string, RequestRecord>();
  previews = new Map<string, Preview>();
  /** Chats the unread filter lists, or null when that is not completely known. */
  unread: number | null = null;
  filter: Filter = 'all';
  focus: 'list' | 'search' | 'composer' = 'list';
  query = '';
  draft = '';
  /** The message the draft answers. It belongs to the chat, like the draft. */
  quote: Message | null = null;
  cursor = 0;
  /** The message result the arrows are on, if any. */
  picked: FoundMessage | null = null;
  /** The message being brought to the screen, `loaded` once the chat has it. */
  sought: { key: string; loaded: boolean } | null = null;
  /** The message highlighted for a moment after it was opened. */
  marked: string | null = null;
  /** Whether the list keeps its selection in view; the wheel lets it go. */
  follow = true;
  menu: Menu | null = null;
  agents = false;
  agentScroll = 0;
  listScroll = 0;
  /** Rows above the newest message. */
  scroll = 0;
  connection = 'unknown';
  phone: string | null = null;
  private self: string[] = [];
  /** Whether the runtime answered the last refresh, and why not. */
  reachable: boolean | null = null;
  problem = '';
  /** One pane at a time; set by the screen. */
  narrow = false;
  notice: string | null = null;
  /** A short confirmation, shown over the notice for a moment. */
  toast: string | null = null;
  /** The chat rows as last drawn, and where; set by the screen. */
  painted = new Map<string, { chat: ChatRow; at: Point }>();
  loadingMessages = false;
  hasOlder = false;

  private readonly journal = new Journal((command) => this.ask(command));
  private readonly search = new Search(
    (command) => this.ask(command),
    () => this.changed(),
  );
  private readonly arrivals: Arrivals;
  private readonly names = new Map<
    string,
    { name: string | null; at: number }
  >();
  /** The latest row of every chat read so far, in any filter or search. */
  private readonly seen = new Map<string, ChatRow>();
  /** Unsent text, under the JID it was written for. */
  private readonly drafts = new Map<string, Draft>();
  /** The JID the text in the box was written for, since the box was empty. */
  private draftFor = '';
  /** Whether the text comes from when both JIDs were one chat, since the box was empty. */
  private draftJoined = false;
  /** The JIDs whose messages are loaded. */
  private loaded = '';
  private shown: string[] = [];
  private again = false;
  private pool: ChatRow[] | null = null;
  private poolFailed = false;
  private sequence = -1;
  private loadedAt = 0;
  private dirty = true;
  /** The selected chat changed: only its messages are needed. */
  private opened = false;
  private hasMoreChats = false;
  private wanted = listPage;
  private work: Promise<void> | undefined;
  private side: Promise<void> | undefined;
  private older: Promise<boolean> | undefined;
  private stopped = false;
  /** Archive marks, read marks and reactions waiting for their answer. */
  private changing = 0;
  /** What each message is being reacted with (null removes), until the answer. */
  private readonly reacting = new Map<string, string | null>();

  constructor(
    private readonly call: TuiCall,
    private readonly changed: () => void,
    private readonly now: () => number = Date.now,
    private readonly copy: (text: string) => void = () => {},
    /** Told what arrives in direct chats of the main list; null reads nothing for it. */
    private readonly arrived: ((arrival: Arrival) => void) | null = null,
  ) {
    this.arrivals = new Arrivals(
      (command) => this.ask(command),
      now,
      () => this.readChats(this.chatQuery('all')),
      (chat) => this.title(chat),
      messagePage,
    );
  }

  stop(): void {
    this.stopped = true;
    this.search.stop();
  }

  private async ask<T>(command: TuiCommand): Promise<T> {
    return (await this.answer<T>(command)).data;
  }

  /** An answer with the conversation it covers, both read in one step. */
  private async answer<T>(
    command: TuiCommand,
  ): Promise<{ data: T; joined: Joined | undefined }> {
    const response = await this.call(command);
    if (response.ok !== true)
      throw new CommandError(
        typeof response.code === 'string'
          ? (response.code as CommandError['code'])
          : 'UNKNOWN',
        typeof response.error === 'string' ? response.error : 'Falha',
        { details: record(response.details) ?? {} },
      );
    if (typeof response.connection === 'string')
      this.connection = response.connection;
    return {
      data: response.data as T,
      joined: response.joined as Joined | undefined,
    };
  }

  /** What is searched for: spaces around it do not count. */
  get searchText(): string {
    return this.query.trim();
  }

  /** The chat rows for the search text, or the loaded list. */
  get visibleChats(): ChatRow[] {
    const query = plainSearch(this.searchText);
    if (!query) return this.chats;
    const digits = query.replace(/\D/g, '');
    const number = /^[\d\s+().-]+$/.test(query) || digits.length > 3;
    return listed(
      (this.pool ?? this.chats)
        .map((chat) => this.seen.get(chat.jid) ?? chat)
        .filter(
          (chat) =>
            plainSearch(this.title(chat)).includes(query) ||
            (number &&
              !!digits &&
              (chat.contact?.phone ?? '').includes(digits)),
        ),
    );
  }

  /** What the message search is doing; `short` also when nothing is searched. */
  get searching(): Search['state'] {
    return this.search.state;
  }

  /** Message results, newest first, under the list's own rules. */
  get foundMessages(): FoundMessage[] {
    return this.search.found.filter(({ jid }) => {
      const chat = this.seen.get(jid);
      return jid !== 'status@broadcast' && (!chat || isListed(chat));
    });
  }

  /** The latest row of a chat, or an empty one while it was not read. */
  row(jid: string): ChatRow {
    return (
      this.seen.get(jid) ?? {
        jid,
        joined: undefined,
        name: null,
        contact: null,
        unread: null,
        unreadCount: null,
        archived: null,
        latestIncoming: undefined,
        timestamp: null,
        lastMessage: null,
      }
    );
  }

  /** Whether this row is the open chat, under either JID. */
  isOpen(chat: ChatRow): boolean {
    const { current } = this;
    return (
      !!current && (covers(chat, current.jid) || covers(current, chat.jid))
    );
  }

  /** The row of the open chat, else -1. */
  position(chats: readonly ChatRow[]): number {
    return chats.findIndex((chat) => this.isOpen(chat));
  }

  /** A message result is chosen, but its chat is not the open one. */
  get pickedElsewhere(): boolean {
    return !!this.picked && !this.has(this.picked.jid);
  }

  /** Whether the open chat has what is stored under this JID. */
  has(jid: string): boolean {
    return !!this.current && covers(this.current, jid);
  }

  /** The chat's newest activity when that is a reaction. */
  newestReaction(chat: ChatRow): LatestReaction | undefined {
    const known = this.previews.get(chat.jid);
    return known?.key === previewKey(chat) ? known.reaction : undefined;
  }

  title(chat: ChatRow): string {
    return (
      labelName(
        chat.contact?.labels ?? [],
        chat.jid,
        chat.contact?.mapping === 'conflict',
        chat.name,
      ) ??
      this.names.get(chat.jid)?.name ??
      (chat.contact?.phone
        ? formatPhone(chat.contact.phone)
        : this.address(chat.jid))
    );
  }

  /** A name for any JID, without guessing a phone number from a LID. */
  personName(jid: string): string {
    const chat = this.seen.get(jid);
    if (chat) return this.title(chat);
    return this.names.get(jid)?.name ?? this.address(jid);
  }

  private address(jid: string): string {
    return isPn(jid) ? formatPhone(`+${jid.split('@')[0]}`) : jid;
  }

  isSelf(jid: string): boolean {
    return this.self.includes(jid.split(/[:@]/)[0]!);
  }

  /** Who wrote an own message: this screen, an agent, or another device. */
  origin(message: Pick<Message, 'fromMe' | 'id'>): 'here' | 'agent' | 'device' {
    return this.journal.origin(message);
  }

  get agentAttempts(): Attempt[] {
    return this.journal.byAgents();
  }

  /** Whether this chat's messages are open and drawn. */
  reading(jid: string): boolean {
    return (
      this.has(jid) &&
      (!this.narrow || (this.focus === 'composer' && !this.agents))
    );
  }

  get canWrite(): boolean {
    return writable(this.current?.jid ?? '');
  }

  /** One cheap journal read; everything else is read only when something changed. */
  refresh(force = false): Promise<void> {
    if (force) this.dirty = true;
    this.work ??= (async () => {
      do await this.load();
      while ((this.dirty || this.opened) && this.reachable && !this.stopped);
    })().finally(() => {
      this.work = undefined;
    });
    return this.work;
  }

  private async load(): Promise<void> {
    if (this.stopped) return;
    const before = [this.connection, this.reachable, this.problem].join();
    try {
      if (this.opened && this.reachable) {
        this.opened = false;
        await Promise.all([this.loadCurrent(), this.loadMessages()]);
        this.changed();
        this.loadDetails();
        return;
      }
      const [last] = await this.ask<{ sequence: number }[]>({
        command: 'events',
        after: 0,
        tail: 1,
      });
      const sequence = last?.sequence ?? 0;
      const due = this.now() - this.loadedAt > idleRefreshMs;
      if (this.dirty || due || sequence !== this.sequence) {
        this.dirty = false;
        this.opened = false;
        if (this.phone === null) {
          const status = await this.ask<{
            accountJid: string | null;
            accountLid: string | null;
          }>({ command: 'status' });
          this.self = [status.accountJid, status.accountLid].flatMap((jid) =>
            jid ? [jid.split(/[:@]/)[0]!] : [],
          );
          this.phone = status.accountJid
            ? `+${status.accountJid.split(/[:@]/)[0]}`
            : null;
        }
        await Promise.all([
          this.loadChats(),
          this.loadUnread(),
          this.journal.load(),
        ]);
        await Promise.all([this.loadCurrent(), this.loadMessages()]);
        this.sequence = sequence;
        this.loadedAt = this.now();
        this.reachable = true;
        this.changed();
        this.loadDetails();
      }
      if (this.arrived) await this.arrivals.load(this.arrived, sequence);
      this.reachable = true;
      if (this.poolFailed) void this.loadPool();
    } catch (error) {
      this.reachable = false;
      this.dirty = true;
      const code = error instanceof CommandError ? error.code : null;
      this.problem =
        code === 'NOT_RUNNING'
          ? 'Nenhum runtime rodando nesta conta. Tentando de novo.'
          : code === 'ACCOUNT_MISMATCH'
            ? 'O número conectado aqui não é o esperado.'
            : 'O runtime não respondeu. Tentando de novo.';
    }
    if (before !== [this.connection, this.reachable, this.problem].join())
      this.changed();
  }

  private chatQuery(filter: Filter, offset = 0): TuiCommand {
    return {
      command: 'chats',
      limit: chatPage,
      offset,
      include: ['contact', 'last-message'],
      archived: filter === 'archived' ? true : 'not-true',
      ...(filter === 'unread' ? { unread: true } : {}),
    };
  }

  private async readChats(command: TuiCommand): Promise<ChatRow[]> {
    const rows =
      await this.ask<
        (ChatState & Pick<ChatRow, 'jid' | 'contact' | 'lastMessage'>)[]
      >(command);
    const chats = rows.map((row) => ({
      jid: row.jid,
      contact: row.contact,
      lastMessage: row.lastMessage,
      ...chatState(row),
    }));
    for (const chat of chats) this.remember(chat);
    return chats;
  }

  /** Keeps a row under each JID it covers, and forgets a half it no longer does. */
  private remember(chat: ChatRow): void {
    for (const jid of jidsOf(chat)) {
      const before = this.seen.get(jid);
      if (before)
        for (const other of jidsOf(before))
          if (!covers(chat, other)) this.seen.delete(other);
      this.seen.set(jid, chat);
    }
  }

  /**
   * Updates the open chat. Its JID stays the one it was opened under, which is
   * where text goes, also when the row takes the person's other JID as name.
   */
  private update(row: ChatRow): void {
    const before = this.current;
    const chat = { ...row, jid: before?.jid ?? row.jid };
    if (before?.joined && !row.joined && row.contact === before.contact)
      chat.contact = null;
    this.current = chat;
    if (!this.draft && !this.quote) return;
    // The two JIDs separated: the text stays with the one it was written for.
    if (!covers(chat, this.draftFor)) {
      this.putAway();
      this.warn(`${separated} O rascunho ficou na outra conversa.`);
    } else if (this.quote?.jid && !covers(chat, this.quote.jid)) {
      this.quote = null;
      this.warn(
        `${separated} A resposta foi cancelada${this.draft ? ', e o texto continua aqui' : ''}.`,
      );
    } else if (before?.joined && !row.joined) this.warn(mayBeForEither);
  }

  /** Empties the text box, keeping what it had under the JID it was written for. */
  private putAway(): void {
    if (this.draft || this.quote) {
      const left = this.drafts.get(this.draftFor);
      this.drafts.set(this.draftFor, {
        text: [left?.text, this.draft].filter(Boolean).join('\n'),
        quote: this.quote ?? left?.quote ?? null,
        joined: !!this.current?.joined || this.draftJoined || !!left?.joined,
      });
    }
    this.draft = '';
    this.quote = null;
    this.cursor = 0;
  }

  /** Puts in the empty text box what was left there, under any of these JIDs. */
  private takeDraft(jids: readonly string[]): void {
    if (this.draft || this.quote) return;
    const jid = jids.find((item) => this.drafts.has(item));
    if (jid === undefined) return;
    const { text, quote, joined } = this.drafts.get(jid)!;
    this.drafts.delete(jid);
    this.draftFor = jid;
    this.draftJoined = joined;
    this.draft = text;
    this.quote = quote;
    this.cursor = text.length;
  }

  private async loadChats(): Promise<void> {
    const { filter } = this;
    const rows: ChatRow[] = [];
    let chats: ChatRow[] = [];
    let more = true;
    // Rows the list hides still take room in the runtime's pages.
    for (
      let offset = 0;
      more && chats.length < this.wanted;
      offset += chatPage
    ) {
      const page = await this.readChats(this.chatQuery(filter, offset));
      if (filter !== this.filter) return;
      rows.push(...page);
      chats = listed(rows);
      more = page.length === chatPage;
    }
    this.hasMoreChats = more;
    this.chats = chats;
    if (filter === 'unread') this.unread = more ? null : chats.length;
    const row = this.current
      ? (this.seen.get(this.current.jid) ?? this.current)
      : chats[0];
    if (row) this.update(row);
  }

  /** Reads one chat's own state, for a chat the loaded list does not have. */
  private async readChat(jid: string): Promise<void> {
    const state = await this.ask<ChatState | null>({ command: 'chat', jid });
    const before = this.seen.get(jid) ?? (this.has(jid) ? this.current : null);
    if (!state || !before) return;
    const chat = {
      ...before,
      ...chatState(state),
      jid: state.joined?.jid ?? jid,
      // The number and names were of a person this is no longer proven to be.
      contact: before.joined && !state.joined ? null : before.contact,
    };
    this.remember(chat);
    if (this.current && covers(chat, this.current.jid)) this.update(chat);
  }

  private async loadCurrent(): Promise<void> {
    const jid = this.current?.jid;
    if (jid && !this.chats.some((chat) => covers(chat, jid)))
      await this.readChat(jid);
  }

  /** One page of the unread filter, so its count is right under any other filter. */
  private async loadUnread(): Promise<void> {
    if (this.filter === 'unread') return;
    const page = await this.readChats(this.chatQuery('unread'));
    this.unread = page.length < chatPage ? listed(page).length : null;
  }

  moreChats(): void {
    if (!this.hasMoreChats || this.query) return;
    this.hasMoreChats = false;
    this.wanted = this.chats.length + listPage;
    void this.refresh(true);
  }

  private async loadMessages(): Promise<void> {
    const jid = this.current?.jid;
    if (!jid) return;
    const { data, joined } = await this.answer<Message[]>({
      command: 'messages',
      jid,
      limit: messagePage,
      offset: 0,
    });
    if (jid !== this.current?.jid) return;
    const page = data.toReversed();
    // The list may not have the chat: its first answer has the row's name.
    if (this.loadingMessages && joined && !this.draft && !this.quote)
      this.current = { ...this.current, jid: joined.jid };
    this.update({ ...this.current, joined });
    const loaded = jidsOf({ jid, joined }).join();
    const listed = new Set(page.map(messageKey));
    const overlaps = this.messages.some((item) => listed.has(messageKey(item)));
    const first = page[0]?.timestamp ?? 0;
    // Keep older pages only while they still connect to the newest one, and
    // are of the same history.
    const kept =
      overlaps && loaded === this.loaded
        ? this.messages.filter(
            (item) =>
              !listed.has(messageKey(item)) && (item.timestamp ?? 0) <= first,
          )
        : [];
    if (!kept.length) this.hasOlder = page.length === messagePage;
    this.messages = [...kept, ...page];
    this.loaded = loaded;
    // Only now is it known which other JID's text belongs here.
    if (this.loadingMessages) {
      this.takeDraft(jidsOf({ jid, joined }));
      // They separated while this text was put away: it may be for either.
      if (this.draft && this.draftJoined && !joined && !this.notice)
        this.warn(mayBeForEither);
    }
    this.loadingMessages = false;
    const ids = new Set<string | null>(page.map(({ id }) => id));
    ids.delete(null);
    this.outbox = this.outbox.filter(
      (item) =>
        !this.has(item.jid) ||
        !ids.has(item.request?.messageId ?? this.journal.messageOf(item.key)),
    );
  }

  /** Reads one older page, and answers whether the runtime gave it. */
  olderMessages(limit = messagePage): Promise<boolean> {
    const jid = this.current?.jid;
    if (!jid || !this.hasOlder) return Promise.resolve(true);
    this.older ??= (async () => {
      const { data: page, joined } = await this.answer<Message[]>({
        command: 'messages',
        jid,
        limit,
        offset: this.messages.length,
      });
      if (jid !== this.current?.jid) return;
      if (jidsOf({ jid, joined }).join() !== this.loaded) {
        // The history gained or lost a half: this page is not its next one.
        await this.refresh(true);
        return;
      }
      const known = new Set(this.messages.map(messageKey));
      this.messages = [
        ...page.toReversed().filter((item) => !known.has(messageKey(item))),
        ...this.messages,
      ];
      this.hasOlder = page.length === limit;
      // Pages on the way to a found message change nothing on screen.
      if (this.sought) return;
      this.changed();
      this.loadDetails();
    })()
      .then(
        () => true,
        () => false,
      )
      .finally(() => {
        this.older = undefined;
      });
    return this.older;
  }

  /** The screen reports which chats it drew, so only their previews are read. */
  showing(jids: string[]): void {
    if (jids.join() === this.shown.join()) return;
    this.shown = jids;
    this.loadDetails();
  }

  /** Previews, names and results load after the screen, a few at a time. */
  loadDetails(): void {
    this.again = this.side !== undefined;
    this.side ??= (async () => {
      const jobs: (() => Promise<void>)[] = [];
      for (const chat of this.visibleChats) {
        if (!this.shown.includes(chat.jid)) continue;
        const { lastMessage: last, jid } = chat;
        if (!last) continue;
        const key = previewKey(chat);
        const known = this.previews.get(jid);
        // A recent own message can still gain its delivery and read marks.
        const settled =
          !last.fromMe ||
          !known?.message ||
          (known.message.status ?? 0) > 3 ||
          this.now() / 1000 - (known.message.timestamp ?? 0) > 3600;
        if (known?.key !== key || !settled)
          jobs.push(async () => {
            const rows = await this.ask<Message[]>({
              command: 'messages',
              jid,
              limit: 20,
              offset: 0,
            });
            this.previews.set(jid, {
              key,
              message: rows.find((row) => row.id === last.id),
              reaction: latestReaction(rows, last.id, chat.timestamp),
            });
          });
      }
      await this.run(jobs);
      const people = new Set<string>();
      for (const { fromMe, participant, quote } of this.messages) {
        if (!fromMe && participant) people.add(participant);
        if (quote?.reference.participant)
          people.add(quote.reference.participant);
      }
      for (const { message, reaction } of this.previews.values())
        for (const row of [message, reaction?.row])
          if (row && !row.fromMe && row.participant)
            people.add(row.participant);
      if (this.current && !this.current.contact) people.add(this.current.jid);
      const recent = this.agentAttempts.slice(0, 60);
      if (this.agents) for (const { jid } of recent) if (jid) people.add(jid);
      for (const jid of people) {
        const known = this.names.get(jid);
        if (
          (!isPn(jid) && !isLid(jid)) ||
          (known && this.now() - known.at < 300000)
        )
          continue;
        jobs.push(async () => {
          const view = await this.ask<{
            mapping: { status: string };
            contacts: {
              jid: string;
              metadata: Record<string, { value: string }>;
            }[];
          }>({ command: 'contact', jid });
          const labels = view.contacts.flatMap((contact) =>
            Object.entries(contact.metadata).map(([field, { value }]) => ({
              field,
              value,
              jid: contact.jid,
            })),
          );
          this.names.set(jid, {
            name: labelName(labels, jid, view.mapping.status === 'conflict'),
            at: this.now(),
          });
        });
      }
      if (this.agents)
        for (const [index, { key }] of recent.entries())
          if (!this.requests.has(key) || index < 10)
            jobs.push(async () => {
              const request = await this.ask<RequestRecord | null>({
                command: 'request',
                key,
              });
              if (request) this.requests.set(key, request);
            });
      await this.run(jobs);
      await this.journal.backfill(() => this.stopped, this.changed);
    })().finally(() => {
      this.side = undefined;
      if (this.again && !this.stopped) this.loadDetails();
    });
  }

  private async run(jobs: (() => Promise<void>)[]): Promise<void> {
    while (jobs.length && !this.stopped) {
      await Promise.all(jobs.splice(0, 4).map((job) => job().catch(() => {})));
      this.changed();
    }
  }

  private async loadPool(): Promise<void> {
    this.poolFailed = false;
    const pool: ChatRow[] = [];
    for (let offset = 0; !this.stopped && this.query; offset += chatPage) {
      let rows: ChatRow[];
      try {
        rows = await this.readChats({
          command: 'chats',
          limit: chatPage,
          offset,
          include: ['contact', 'last-message'],
        });
      } catch {
        // The next refresh reads them again.
        this.poolFailed = true;
        return;
      }
      pool.push(...rows);
      this.pool = [...pool];
      this.changed();
      if (rows.length < chatPage) break;
    }
    this.loadDetails();
  }

  /** Reads the next page of message results. */
  moreFound(): Promise<void> {
    return this.search.more();
  }

  /** Opens the chat of a found message, scrolled to it. */
  private async openFound(found: FoundMessage): Promise<void> {
    this.open(found.jid);
    this.picked = found;
    this.marked = null;
    this.notice = null;
    const sought = { key: messageKey(found.message), loaded: false };
    this.sought = sought;
    if (this.loadingMessages) await this.refresh();
    const has = () =>
      this.messages.some((item) => messageKey(item) === sought.key);
    let failed = this.loadingMessages;
    let pages = 0;
    while (
      this.sought === sought &&
      !this.stopped &&
      !failed &&
      !has() &&
      this.hasOlder &&
      pages < seekPages &&
      // Past its date the chat does not list it anymore.
      (this.messages[0]?.timestamp ?? Infinity) >=
        (found.message.timestamp ?? 0)
    ) {
      failed = !(await this.olderMessages(seekPage));
      pages++;
    }
    if (this.sought !== sought || this.stopped) return;
    if (has()) sought.loaded = true;
    else {
      this.sought = null;
      this.warn(
        failed
          ? 'O runtime não respondeu, e a mensagem não foi alcançada. Escolha-a de novo para tentar.'
          : pages === seekPages && this.hasOlder
            ? 'A mensagem é antiga demais para ser alcançada aqui. Veja no celular.'
            : 'A mensagem não aparece mais nesta conversa.',
      );
    }
    this.changed();
    this.loadDetails();
  }

  /** The screen scrolled to the sought message, or has no bubble for it. */
  landed(shown: boolean): void {
    const { sought } = this;
    this.sought = null;
    if (!sought) return;
    if (shown) {
      this.marked = sought.key;
      setTimeout(() => {
        if (this.marked !== sought.key) return;
        this.marked = null;
        this.changed();
      }, markMs).unref();
    } else this.warn('A mensagem não pode ser mostrada aqui. Veja no celular.');
    this.changed();
  }

  /** Opens the chat that has this JID, under the name of its row in `chats`. */
  open(jid: string): void {
    this.picked = null;
    this.sought = null;
    if (this.has(jid)) return;
    this.putAway();
    const row = this.chats.find((chat) => covers(chat, jid));
    this.current = row ?? { ...this.row(jid), jid };
    this.takeDraft([this.current.jid]);
    this.messages = [];
    this.scroll = 0;
    this.hasOlder = false;
    this.loadingMessages = true;
    this.notice = null;
    if (row && !row.joined && this.draft && this.draftJoined)
      this.warn(mayBeForEither);
    this.opened = true;
    void this.refresh();
  }

  private setFilter(filter: Filter): void {
    if (this.filter === filter) return;
    this.filter = filter;
    this.listScroll = 0;
    this.follow = true;
    this.wanted = listPage;
    this.chats = [];
    void this.refresh(true);
  }

  /** Arrows open chats as they go, but only choose a message result. */
  private move(delta: number): void {
    const { picked, visibleChats: chats, foundMessages: found } = this;
    const total = chats.length + found.length;
    const index = picked
      ? chats.length + found.indexOf(picked)
      : this.position(chats);
    this.follow = true;
    if (delta > 0 && index >= total - 1) this.search.retry();
    if (!total) return;
    const next = Math.max(0, Math.min(total - 1, index + delta));
    if (next < chats.length) this.open(chats[next]!.jid);
    else this.picked = found[next - chats.length]!;
    if (next > chats.length - 10) this.moreChats();
  }

  wheel(area: 'list' | 'messages' | 'agents', direction: -1 | 1): void {
    if (this.menu) return this.closeMenu();
    if (area === 'messages')
      this.scroll = Math.max(0, this.scroll - direction * 3);
    else if (area === 'agents') this.agentScroll += direction;
    else {
      this.listScroll += direction;
      this.follow = false;
      if (direction > 0) this.search.retry();
      if (this.listScroll > this.chats.length - 30) this.moreChats();
    }
    this.changed();
  }

  act(action: Action): void {
    switch (action.do) {
      case 'open':
        this.open(action.jid);
        this.focus = 'composer';
        if (this.narrow) this.agents = false;
        break;
      case 'open-found':
        void this.openFound(action.found);
        this.focus = 'composer';
        if (this.narrow) this.agents = false;
        break;
      case 'filter':
        this.setFilter(action.filter);
        break;
      case 'search':
        this.focus = 'search';
        break;
      case 'compose':
        this.focus = 'composer';
        break;
      case 'bottom':
        this.scroll = 0;
        this.sought = null;
        break;
      case 'agents':
        this.agents = !this.agents;
        this.agentScroll = 0;
        if (this.agents) this.loadDetails();
        break;
      case 'send':
        void this.send();
        break;
      case 'unquote':
        this.quote = null;
        break;
      case 'choose': {
        const item = this.menu?.items[action.index];
        this.menu = null;
        item?.run();
        break;
      }
      case 'close-menu':
        this.menu = null;
        break;
    }
    this.changed();
  }

  private readonly doing = {
    change: (chat: ChatRow, command: 'archive' | 'mark-read', value: boolean) =>
      void this.change(chat, command, value),
    react: (
      jid: string,
      message: Message,
      target: MessageSelector,
      emoji: string | null,
    ) => void this.react(jid, message, target, emoji),
    reply: (message: Message) => {
      // The two JIDs can have separated since the menu opened.
      if (!quoteSelector(message, this.current)) return;
      this.quote = message;
      this.startDraft();
      this.focus = 'composer';
    },
    copy: (text: string) => this.copyText(text),
  };

  /** Opens the menu for what was drawn there, with the state drawn there. */
  openMenu(target: MenuTarget, at: Point, selected = -1): void {
    const items = target.message
      ? messageItems(target.message, this.current, this.doing)
      : chatItems(target.chat, this.doing);
    if (!items.length) return;
    this.menu = { ...target, at, items, selected };
    this.changed();
  }

  closeMenu(): void {
    if (!this.menu) return;
    this.menu = null;
    this.changed();
  }

  /** Highlights the item under the pointer. */
  point(index: number): void {
    if (!this.menu || this.menu.selected === index) return;
    this.menu.selected = index;
    this.changed();
  }

  /** What a message of the open chat is being reacted with, while not shown. */
  pendingReaction(message: Message): 'adding' | 'removing' | null {
    const emoji = this.reacting.get(messageKey(message));
    if (emoji === undefined || sameEmoji(emoji, ownReaction(message)))
      return null;
    return emoji === null ? 'removing' : 'adding';
  }

  /**
   * Reacts once, or removes the reaction. The key is never reused, nothing is
   * tried again, and the bubble changes only when the runtime reports it. One
   * message has one reaction on its way at a time, so none overtakes another.
   */
  private async react(
    jid: string,
    message: Message,
    target: MessageSelector,
    emoji: string | null,
  ): Promise<void> {
    const verb = emoji === null ? 'remover a reação' : 'reagir';
    const key = messageKey(message);
    if (this.reacting.has(key)) {
      this.warn('A reação anterior a esta mensagem ainda está a caminho.');
      return;
    }
    if (this.connection !== 'open') {
      this.warn(`Não deu para ${verb}: ${refusals['connection-not-open']}`);
      return;
    }
    this.notice = null;
    this.changing++;
    this.reacting.set(key, emoji);
    const unconfirmed = 'Sem confirmação ao reagir. Confira no celular.';
    try {
      const request = await this.ask<RequestRecord>({
        command: 'react',
        key: `${ownKey}${randomUUID()}`,
        jid,
        target,
        ...(emoji === null ? { remove: true } : { emoji }),
        waitAckMs: reactionAckMs,
      });
      if (request.acceptance !== 'server-ack') this.warn(unconfirmed);
    } catch (error) {
      this.warn(
        error instanceof CommandError && refused.has(error.code)
          ? `Não deu para ${verb}: ${reactionRefusal(error)}`
          : unconfirmed,
      );
    }
    this.changing--;
    this.changed();
    // The accepted reaction and the end of the pending mark show together.
    await this.refresh(true);
    await this.reread(message).catch(() => {});
    this.reacting.delete(key);
    this.changed();
  }

  /** Reads again a message older than the page every refresh reads. */
  private async reread(message: Message): Promise<void> {
    const jid = this.current?.jid;
    const place = () =>
      this.messages.findIndex(
        (item) => messageKey(item) === messageKey(message),
      );
    const offset = this.messages.length - 1 - place();
    if (!jid || place() < 0 || offset < messagePage) return;
    const page = await this.ask<Message[]>({
      command: 'messages',
      jid,
      limit: messagePage,
      // What arrived or was deleted since moves it a little.
      offset: offset - messagePage / 2,
    });
    const fresh = page.find((item) => messageKey(item) === messageKey(message));
    const index = place();
    if (fresh && index >= 0) this.messages = this.messages.with(index, fresh);
  }

  private copyText(text: string): void {
    this.copy(safeText(text));
    this.confirm('Copiado');
  }

  private confirm(text: string): void {
    this.toast = text;
    setTimeout(() => {
      if (this.toast !== text) return;
      this.toast = null;
      this.changed();
    }, 2500).unref();
  }

  private warn(text: string): void {
    this.toast = null;
    this.notice = text;
  }

  /**
   * One archive or read mark, guarded by the newest incoming message the menu
   * was opened over. The key is never reused and nothing is tried again.
   */
  private async change(
    chat: ChatRow,
    command: 'archive' | 'mark-read',
    value: boolean,
  ): Promise<void> {
    const { jid } = chat;
    const state = value ? 'lida' : 'não lida';
    const [verb, done] =
      command === 'mark-read'
        ? [`marcar como ${state}`, `marcada como ${state}`]
        : value
          ? ['arquivar', 'arquivada']
          : ['desarquivar', 'desarquivada'];
    const unconfirmed = `Sem confirmação ao ${verb}. Confira no celular.`;
    if (this.connection !== 'open') {
      this.warn(`Não deu para ${verb}: ${refusals['connection-not-open']}`);
      return;
    }
    this.notice = null;
    this.changing++;
    try {
      const { request, feedback } = await this.ask<{
        request: RequestRecord;
        feedback: { latestIncomingChanged?: boolean };
      }>({
        command,
        key: `${ownKey}${randomUUID()}`,
        jid,
        value,
        ifLatestIncoming: chat.latestIncoming ?? null,
      });
      if (request.attempt !== 'sdk-returned') this.warn(unconfirmed);
      else if (feedback.latestIncomingChanged)
        this.warn(`Conversa ${done}, mas chegou mensagem nova depois.`);
      else this.confirm(`Conversa ${done}`);
    } catch (error) {
      this.warn(
        error instanceof CommandError && refused.has(error.code)
          ? `Não deu para ${verb}: ${refusal(error)}`
          : unconfirmed,
      );
    }
    this.changing--;
    this.changed();
    // The row must also be right where the loaded list no longer has it.
    await this.readChat(jid).catch(() => {});
    void this.refresh(true);
  }

  /**
   * Puts a refused message back in its chat's text box, before anything newer
   * written for the same JID. Else it waits with the drafts, and this is false.
   */
  private restore(item: Outgoing): boolean {
    const { writtenFor: jid, text, quote } = item;
    const empty = !this.draft && !this.quote;
    const current = this.has(jid) && (empty || this.draftFor === jid);
    if (current) this.draftFor = jid;
    const newer = current
      ? { text: this.draft, quote: this.quote, joined: this.draftJoined }
      : this.drafts.get(jid);
    const draft = {
      text: newer?.text ? `${text}\n${newer.text}` : text,
      quote: quote ?? newer?.quote ?? null,
      joined: item.joined || !!newer?.joined,
    };
    if (current) {
      this.draft = draft.text;
      this.quote = draft.quote;
      this.cursor = draft.text.length;
      this.draftJoined = draft.joined;
    } else this.drafts.set(jid, draft);
    return current;
  }

  /** Sends once. The key is never reused and an unconfirmed message is never sent again. */
  async send(): Promise<void> {
    const text = this.draft.trim();
    if (!this.current || !text || !this.canWrite) return;
    if (this.connection !== 'open') {
      this.warn('Sem conexão com o WhatsApp. A mensagem continua aqui.');
      this.changed();
      return;
    }
    const { quote } = this;
    const selector = quote && quoteSelector(quote, this.current);
    if (quote && !selector) {
      this.warn('Esta mensagem não pode mais ser citada. Cancele a resposta.');
      this.changed();
      return;
    }
    // An answer goes to the JID that stores the message chosen for it.
    const jid = quote?.jid ?? this.current.jid;
    const item: Outgoing = {
      key: `${ownKey}${randomUUID()}`,
      jid,
      writtenFor: this.draftFor,
      joined: !!this.current.joined || this.draftJoined,
      text,
      quote,
      at: Math.floor(this.now() / 1000),
      state: 'sending',
      request: null,
    };
    this.outbox.push(item);
    this.draft = '';
    this.quote = null;
    this.cursor = 0;
    this.scroll = 0;
    this.sought = null;
    this.notice = null;
    this.changed();
    try {
      item.request = await this.ask<RequestRecord>({
        command: 'send',
        key: item.key,
        jid,
        text,
        ...(selector ? { quote: selector } : {}),
      });
      item.state =
        item.request.attempt === 'sdk-returned' ? 'sent' : 'uncertain';
    } catch (error) {
      if (error instanceof CommandError && refused.has(error.code)) {
        this.outbox = this.outbox.filter((other) => other !== item);
        const kept = this.restore(item)
          ? ''
          : ' O texto ficou guardado como rascunho.';
        this.warn(
          // The runtime names no reason when it refuses the quote itself.
          quote &&
            error.code === 'PRECONDITION_FAILED' &&
            !error.details?.reason
            ? `Não enviada: esta mensagem não pode ser citada. Cancele a resposta para enviar sem ela.${kept}`
            : `Não enviada: ${refusal(error)}${kept}`,
        );
      } else item.state = 'uncertain';
    }
    this.changed();
    void this.refresh(true);
  }

  /** Text is for the JID of the message it answers, else of the open chat. */
  private startDraft(): void {
    if (this.draft) return;
    this.draftFor = this.quote?.jid ?? this.current?.jid ?? '';
    this.draftJoined = false;
  }

  private insert(text: string): void {
    this.startDraft();
    const clean = safeText(text);
    this.draft =
      this.draft.slice(0, this.cursor) + clean + this.draft.slice(this.cursor);
    this.cursor += clean.length;
  }

  private edit(name: string, word: boolean): boolean {
    const box = edit({ text: this.draft, cursor: this.cursor }, name, word);
    if (!box) return false;
    this.draft = box.text;
    this.cursor = box.cursor;
    return true;
  }

  /** A message on its way holds the first request to close, so its result is seen. */
  private mayClose(): boolean {
    const closing = this.outbox.some((item) => item.state === 'sending')
      ? 'Enviando uma mensagem. Repita para fechar assim mesmo.'
      : 'Aguardando o WhatsApp. Repita para fechar assim mesmo.';
    if (
      this.notice === closing ||
      (!this.changing && !this.outbox.some((item) => item.state === 'sending'))
    )
      return true;
    this.warn(closing);
    this.changed();
    return false;
  }

  /** An open menu takes every key and paste, except closing the program. */
  private menuKey(menu: Menu, event: TypedEvent): void {
    // Text meant for the box below: its Enter must not choose an item.
    if (event.type === 'paste') return this.point(-1);
    if (event.name === 'escape') this.closeMenu();
    else if (event.name === 'enter') {
      if (menu.selected >= 0) this.act({ do: 'choose', index: menu.selected });
    } else {
      const index = pointed(menu, event.name);
      if (index !== null) this.point(index);
    }
  }

  /** Returns true when the person asked to close the program. */
  input(event: TypedEvent, pageRows: number): boolean {
    const before = this.query;
    if (
      this.menu &&
      !(event.type === 'key' && event.ctrl && event.name === 'c')
    ) {
      this.menuKey(this.menu, event);
      return false;
    }
    if (event.type === 'paste') {
      if (this.focus === 'search')
        this.query += safeText(event.text).replace(/\n/g, ' ');
      else if (this.canWrite) {
        this.focus = 'composer';
        this.insert(event.text);
      }
    } else {
      const { name, ctrl, alt, shift } = event;
      const typed = !ctrl && !alt && graphemes(name).length === 1 ? name : '';
      if (ctrl && name === 'c') return this.mayClose();
      if (ctrl && name === 'k') this.focus = 'search';
      else if (ctrl && name === 'o') this.act({ do: 'agents' });
      else if (name === 'pageup') this.scroll += pageRows;
      else if (name === 'pagedown')
        this.scroll = Math.max(0, this.scroll - pageRows);
      else if (name === 'tab')
        this.focus = this.focus === 'composer' ? 'list' : 'composer';
      else if (this.focus === 'search') {
        if (name === 'escape') {
          this.query = '';
          this.focus = 'list';
        } else if (name === 'enter') {
          const chats = this.visibleChats;
          const chosen = chats[this.position(chats)] ?? chats[0];
          const found = this.picked ?? (chosen ? null : this.foundMessages[0]);
          if (found) this.act({ do: 'open-found', found });
          else if (chosen) this.act({ do: 'open', jid: chosen.jid });
        } else if (name === 'up' || name === 'down')
          this.move(name === 'up' ? -1 : 1);
        else if (name === 'backspace')
          this.query = alt ? '' : graphemes(this.query).slice(0, -1).join('');
        else if (ctrl && (name === 'u' || name === 'w')) this.query = '';
        else if (typed) this.query += typed;
      } else if (this.focus === 'list') {
        if (name === 'q') return this.mayClose();
        if (name === 'escape') this.query = '';
        else if (name === 'up' || name === 'k') this.move(-1);
        else if (name === 'down' || name === 'j') this.move(1);
        else if (name === 'enter' || name === 'right') {
          if (this.picked) this.act({ do: 'open-found', found: this.picked });
          else this.focus = 'composer';
        } else if (name === '/') this.focus = 'search';
        // Another chat's message is chosen: the menu would act on the open one.
        else if (name === 'm' && !this.pickedElsewhere) {
          const row = [...this.painted.values()].find(({ chat }) =>
            this.isOpen(chat),
          );
          if (row) this.openMenu({ chat: row.chat }, row.at, 0);
        } else if (/^[1-3]$/.test(name))
          this.setFilter(filters[Number(name) - 1]!);
      } else if (name === 'escape') {
        if (this.quote) this.quote = null;
        else this.focus = 'list';
      } else if (name === 'enter') {
        if (shift || alt) this.insert('\n');
        else void this.send();
      } else if (ctrl && name === 'w') this.edit('backspace', true);
      else if (ctrl && name === 'u') {
        this.draft = this.draft.slice(this.cursor);
        this.cursor = 0;
      } else if (ctrl && (name === 'a' || name === 'e'))
        this.edit(name === 'a' ? 'home' : 'end', false);
      else if (alt && (name === 'b' || name === 'f'))
        this.edit(name === 'b' ? 'left' : 'right', true);
      else if (typed && this.canWrite) this.insert(typed);
      else if (!this.edit(name, alt || ctrl)) {
        if (name === 'up') this.scroll += 3;
        if (name === 'down') this.scroll = Math.max(0, this.scroll - 3);
      }
    }
    if (this.query !== before) {
      this.listScroll = 0;
      this.follow = true;
      if (this.search.start(this.searchText)) this.picked = null;
      if (!before) {
        this.pool = null;
        void this.loadPool();
      }
    }
    this.changed();
    return false;
  }
}
