import { randomUUID } from 'node:crypto';
import { CommandError } from '../../../src/errors.js';
import { isLid, isPn } from '../../../src/identity.js';
import { record } from '../../../src/protocol.js';
import type { Command, MessageSelector } from '../../../src/protocol.js';
import type { messageOutput } from '../../../src/output.js';
import type {
  ContactSummary,
  Joined,
  PendingChatState,
  RequestRecord,
} from '../../../src/store-types.js';
import { graphemes, safeText } from './tui-screen.js';
import type { TypedEvent } from './tui-input.js';
import type { Arrival } from './tui-notify.js';

export type TuiCommand =
  | { command: 'status' }
  | Extract<
      Command,
      {
        command:
          | 'chats'
          | 'chat'
          | 'contact'
          | 'messages'
          | 'search'
          | 'events'
          | 'request'
          | 'send'
          | 'react'
          | 'archive'
          | 'mark-read';
      }
    >;
export type TuiCall = (command: TuiCommand) => Promise<Record<string, unknown>>;
export type Message = ReturnType<typeof messageOutput>;
export type ChatRow = {
  /** The row's name; for the open chat, the exact JID it was opened under. */
  jid: string;
  /** Both JIDs of a proven person, while the runtime answers for them as one. */
  joined: Joined | undefined;
  name: string | null;
  contact: ContactSummary | null;
  /** Read and archive state as last asked for here or by an agent, else as observed. */
  unread: boolean | null;
  unreadCount: number | null;
  archived: boolean | null;
  /** The newest incoming message ID, null without one; undefined while not read. */
  latestIncoming: string | null | undefined;
  timestamp: number | null;
  lastMessage: {
    id: string;
    fromMe: boolean;
    contentType: string | null;
  } | null;
};
/** What a list row shows under the name. */
export type Preview = {
  /** The last message and activity it was read for. */
  key: string;
  message: Message | undefined;
  reaction: LatestReaction | undefined;
};
/** `target` is null when no loaded message proves what the reaction was for. */
export type LatestReaction = {
  row: Message;
  emoji: string | null;
  target: Message | null;
};
/** One mutation the runtime recorded before invoking WhatsApp. */
export type Attempt = {
  sequence: number;
  at: number;
  key: string;
  kind: RequestRecord['operation']['kind'];
  jid: string;
  messageId: string | null;
};
/** Text left unsent, and whether both JIDs of a person were one chat then. */
type Draft = { text: string; quote: Message | null; joined: boolean };
/** A message typed here, shown until the runtime lists it in this chat. */
export type Outgoing = {
  jid: string;
  /** The JID its text was written for; an answer can go to the other one. */
  writtenFor: string;
  joined: boolean;
  text: string;
  quote: Message | null;
  at: number;
  state: 'sending' | 'sent' | 'uncertain';
  request: RequestRecord | null;
};
/** A message the runtime found, with the matched text apart when it can be located. */
export type FoundMessage = {
  jid: string;
  message: Message;
  excerpt: { before: string; match: string; after: string } | null;
};
export type Filter = 'all' | 'unread' | 'archived';
export type Action =
  | { do: 'open'; jid: string }
  | { do: 'open-found'; found: FoundMessage }
  | { do: 'filter'; filter: Filter }
  | { do: 'choose'; index: number }
  | {
      do:
        | 'search'
        | 'compose'
        | 'bottom'
        | 'agents'
        | 'send'
        | 'unquote'
        | 'close-menu';
    };
/** What a right click is about: a chat, or one message of the open chat. */
export type MenuTarget = { chat: ChatRow; message?: Message };
export type Point = { x: number; y: number };
export type MenuItem = { label: string; run: () => void } & (
  | {
      icon: 'opened' | 'unopened' | 'archive' | 'unarchive' | 'copy' | 'reply';
    }
  /** An emoji of the first row; `mine` is the account's reaction now. */
  | { icon: null; mine: boolean }
);
export const isEmojiItem = (
  item: MenuItem,
): item is Extract<MenuItem, { icon: null }> => item.icon === null;
export type Menu = MenuTarget & {
  at: Point;
  items: MenuItem[];
  /** -1 while nothing is highlighted. */
  selected: number;
};

export const filters: readonly Filter[] = ['all', 'unread', 'archived'];
/** Keys of messages typed in this program. */
export const ownKey = 'whatscli-tui-';
/** The owner also types in the desktop app (apps/desktop). Every other key is an agent's. */
const byOwner = (key: string): boolean =>
  key.startsWith(ownKey) || key.startsWith('whatscli-desktop-');
/** The emoji WhatsApp offers first, in the form phones send. */
export const quickEmoji = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;
/** How long the runtime waits for WhatsApp to accept a reaction before it answers. */
const reactionAckMs = 5000;
const chatPage = 100;
/** Rows the list asks for at a time, more than any screen shows. */
const listPage = 50;
const messagePage = 60;
const idleRefreshMs = 15000;
/** Typing rests this long before the runtime searches messages. */
export const searchDelayMs = 250;
/** Shorter text matches almost every message. */
export const searchMinimum = 2;
const foundPage = 50;
/** How far back a found message is looked for: pages of the runtime's largest size. */
const seekPage = 100;
export const seekPages = 20;
const markMs = 2500;
/** After this long without the journal, what arrived meanwhile is no longer news. */
const missedMs = 60000;
/** Runtime answers that prove nothing was sent. */
const refused = new Set([
  'INVALID_ARGUMENT',
  'KEY_CONFLICT',
  'PRECONDITION_FAILED',
  'ACCOUNT_MISMATCH',
  'NOT_RUNNING',
]);

export const plainSearch = (value: string): string =>
  value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Where the runtime's search, which compares NFKC lowercase text, matched.
 * Null when that place cannot be mapped back to the text as shown.
 */
export function excerpt(text: string, query: string): FoundMessage['excerpt'] {
  const plain = (value: string) => value.normalize('NFKC').toLowerCase();
  const safe = safeText(text);
  const wanted = plain(query);
  const from = plain(safe).indexOf(wanted);
  if (from < 0) return null;
  const to = from + wanted.length;
  let before = '';
  let match = '';
  let after = '';
  let at = 0;
  for (const grapheme of graphemes(safe)) {
    const end = at + plain(grapheme).length;
    if (end <= from) before += grapheme;
    else if (at < to) match += grapheme;
    else after += grapheme;
    at = end;
    if (after.length > 300) break;
  }
  if (!plain(match).includes(wanted)) return null;
  const line = (value: string) => value.replace(/\s+/g, ' ');
  return {
    // More than the widest list shows, so what is cut here is cut there.
    before: line(before).trimStart().slice(-300),
    match: line(match),
    after: line(after).trimEnd(),
  };
}

/** Grouped as WhatsApp writes it, for display only: identifiers keep their digits. */
export function formatPhone(phone: string): string {
  return phone
    .replace(/^\+55(\d\d)(\d{4,5})(\d{4})$/, '+55 $1 $2-$3')
    .replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '+1 $1 $2-$3');
}

type Conversation = Pick<ChatRow, 'jid' | 'joined'>;

/** The JIDs a chat answers for: only the runtime says that two are one person. */
export const jidsOf = ({ jid, joined }: Conversation): readonly string[] =>
  joined?.jids ?? [jid];

/** Whether this chat has what is stored under that JID. */
export const covers = (chat: Conversation, jid: string): boolean =>
  jidsOf(chat).includes(jid);

/** Whether sends to this JID go on to the person's LID. */
const movedOn = (chat: ChatRow, jid: string): boolean =>
  isPn(jid) && (!!chat.joined || chat.contact?.mapping === 'known');

/** WhatsApp Web lists no chat that holds only system notices, and no status posts. */
const isListed = (chat: ChatRow): boolean =>
  chat.lastMessage !== null && chat.jid !== 'status@broadcast';

/** The rows to show, newest first. A row that moved between two pages shows once. */
function listed(rows: readonly ChatRow[]): ChatRow[] {
  const result: ChatRow[] = [];
  const jids = new Set<string>();
  for (const row of rows) {
    if (!isListed(row) || jidsOf(row).some((jid) => jids.has(jid))) continue;
    for (const jid of jidsOf(row)) jids.add(jid);
    result.push(row);
  }
  return result;
}

const previewKey = (chat: ChatRow): string =>
  `${chat.lastMessage?.id} ${chat.timestamp}`;

const isReaction = ({ contentType }: Message): boolean =>
  contentType === 'reactionMessage' || contentType === 'encReactionMessage';

/**
 * The reaction newer than the chat's last message. Its row names no emoji and
 * no target, so both come from the one loaded message that lists a reaction by
 * the same person at the same time. Anything ambiguous stays unknown.
 */
function latestReaction(
  rows: readonly Message[],
  lastId: string,
  activity: number | null,
): LatestReaction | undefined {
  const last = rows.findIndex(({ id }) => id === lastId);
  const row = rows.slice(0, last < 0 ? undefined : last).find(
    (item) =>
      isReaction(item) &&
      // One the runtime sent is no activity, and may not be accepted yet.
      !(item.fromMe && (item.timestamp ?? 0) > (activity ?? Infinity)),
  );
  if (!row) return undefined;
  const group = row.jid?.endsWith('@g.us');
  const matches = (
    fromMe: boolean | null,
    sender: string | null,
    timestamp: number | null,
  ) =>
    fromMe === row.fromMe &&
    (fromMe || !group || (!!sender && sender === row.participant)) &&
    timestamp !== null &&
    row.timestamp !== null &&
    // One clock is the sender's and the other is the server's.
    Math.abs(timestamp - row.timestamp) <= 5;
  const found = rows.flatMap((target) =>
    target.reactions
      .filter((item) => matches(item.fromMe, item.sender, item.timestamp))
      .map(({ emoji }) => ({ emoji, target })),
  );
  const events = rows.filter(
    (item) =>
      isReaction(item) &&
      matches(item.fromMe, item.participant, item.timestamp),
  );
  return found.length === 1 && events.length === 1
    ? { row, ...found[0]! }
    : { row, emoji: null, target: null };
}

/** Both halves of a person can store a message with the same ID. */
export const messageKey = (message: Message): string =>
  `${message.jid} ${message.fromMe} ${message.participant} ${message.id}`;

/** The emoji this account reacted to a message with, as the runtime reports it. */
export const ownReaction = (message: Message): string | null =>
  message.reactions.find(({ fromMe }) => fromMe)?.emoji ?? null;

/** The same emoji with or without its presentation selector. */
const sameEmoji = (a: string | null, b: string | null): boolean =>
  a?.replaceAll('\ufe0f', '') === b?.replaceAll('\ufe0f', '');

const sameFound = (a: FoundMessage, b: FoundMessage): boolean =>
  messageKey(a.message) === messageKey(b.message);

/** The chats WhatsApp lets this account write to, archive or mark. */
const writable = (jid: string): boolean =>
  isPn(jid) || isLid(jid) || jid.endsWith('@g.us');

type ChatState = Pick<
  ChatRow,
  'name' | 'unread' | 'unreadCount' | 'archived'
> & {
  joined?: Joined;
  pending: PendingChatState;
  latestIncoming: { id: string } | null;
  activity: { timestamp: number | null };
};

/** A pending intent is what was last asked for, unless a newer state retired it. */
function chatState(row: ChatState) {
  const { unread, archived } = row.pending;
  const asked = unread && !unread.superseded ? unread.value : undefined;
  const filed = archived && !archived.superseded ? archived.value : undefined;
  return {
    name: row.name,
    joined: row.joined,
    unread: asked ?? row.unread,
    unreadCount: row.unreadCount,
    archived: filed ?? row.archived,
    latestIncoming: row.latestIncoming?.id ?? null,
    timestamp: row.activity.timestamp,
  };
}

const quotable = new Set([
  'conversation',
  'extendedTextMessage',
  'imageMessage',
  'videoMessage',
  'documentMessage',
]);

/** Content that acts on another message, or that nobody reads as one. */
const unreactable = new Set([
  'reactionMessage',
  'encReactionMessage',
  'protocolMessage',
  'pollUpdateMessage',
  'encEventResponseMessage',
  'encCommentMessage',
  'pinInChatMessage',
  'keepInChatMessage',
  'secretEncryptedMessage',
]);

const separated = 'Os dois endereços desta pessoa se separaram.';
const mayBeForEither = `${separated} Confira o rascunho antes de enviar.`;

/** Why the runtime refused, for the owner. Refusals change nothing. */
const refusals: Record<string, string> = {
  'newer-incoming': 'chegou mensagem nova. Leia antes de tentar de novo.',
  'unavailable-incoming':
    'uma mensagem recebida ainda está sem conteúdo. Espere ela chegar.',
  'incomplete-message-key':
    'falta o autor de uma mensagem recente. Faça no celular.',
  'no-timestamped-message':
    'nenhuma mensagem com data foi guardada. Faça no celular.',
  'connection-not-open': 'sem conexão com o WhatsApp.',
  'mapping-conflict': 'o número desta conversa está em conflito.',
  'recipient-not-allowed': 'este runtime não pode mexer nesta conversa.',
  'recipient-not-observed': 'o runtime ainda não conhece esta conversa.',
  NOT_RUNNING: 'o runtime não está rodando.',
  ACCOUNT_MISMATCH: 'o número conectado aqui não é o esperado.',
};
const refusal = (error: CommandError): string =>
  refusals[String(error.details?.reason)] ??
  refusals[error.code] ??
  error.message;

const reactionRefusals: Record<string, string> = {
  'target-not-reactable': 'esta mensagem não aceita reação.',
  'incomplete-message-key':
    'falta o autor desta mensagem do grupo. Faça no celular.',
  'cross-domain-route':
    'a conversa mudou de endereço no WhatsApp, e ninguém veria uma reação a esta mensagem antiga. Faça no celular.',
  'recipient-not-observed':
    'só dá para reagir aqui depois que a pessoa responder. Faça no celular.',
  'community-announcement-group':
    'o grupo de avisos da comunidade não aceita reações daqui. Faça no celular.',
  'group-not-verified':
    'não deu para verificar este grupo no WhatsApp. Tente mais tarde.',
};
/** Always in Portuguese: a reason this program does not know has its own text. */
function reactionRefusal(error: CommandError): string {
  const reason = error.details?.reason;
  if (error.details?.storedIn)
    return 'esta mensagem está guardada no outro endereço desta pessoa. Abra a conversa de novo.';
  // What a runtime older than the command answers.
  if (error.code === 'INVALID_ARGUMENT' && error.message === 'Unknown command')
    return 'o runtime desta conta é antigo e ainda não sabe reagir. Atualize-o.';
  return (
    reactionRefusals[String(reason)] ??
    refusals[String(reason)] ??
    refusals[error.code] ??
    (error.code === 'PRECONDITION_FAILED' && !reason
      ? 'o runtime não tem mais esta mensagem, ou ela foi apagada.'
      : 'o runtime recusou esta reação.')
  );
}

/** The account's saved name wins; a name people gave themselves is marked "~" as in WhatsApp. */
function labelName(
  labels: readonly { field: string; value: string; jid: string }[],
  jid: string,
  conflict: boolean,
  title: string | null = null,
): string | null {
  const value = (field: string) =>
    labels
      .find(
        (label) =>
          label.field === field &&
          label.value.trim() &&
          (!conflict || label.jid === jid),
      )
      ?.value.trim();
  const notify = value('notify');
  const name =
    value('name') ??
    (title?.trim() || undefined) ??
    value('verifiedName') ??
    (notify ? `~${notify}` : null);
  return name === null ? null : safeText(name).replace(/\n/g, ' ');
}

export class Model {
  chats: ChatRow[] = [];
  current: ChatRow | null = null;
  messages: Message[] = [];
  outbox: Outgoing[] = [];
  /** Newest first. */
  attempts: Attempt[] = [];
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
  /** What the message search is doing; `short` also when nothing is searched. */
  searching: 'short' | 'waiting' | 'more' | 'done' | 'failed' = 'short';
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

  private readonly byMessage = new Map<string, Attempt>();
  private readonly byKey = new Map<string, Attempt>();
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
  private sequence = -1;
  private loadedAt = 0;
  /** The journal entry up to which arrivals were told, and when that was read. */
  private heard: { sequence: number; at: number } | null = null;
  private dirty = true;
  /** The selected chat changed: only its messages are needed. */
  private opened = false;
  private backfilled = false;
  private hasMoreChats = false;
  private wanted = listPage;
  private work: Promise<void> | undefined;
  private side: Promise<void> | undefined;
  private older: Promise<boolean> | undefined;
  private found: FoundMessage[] = [];
  /** The search on screen. Answers to any other one are dropped. */
  private lookup = { query: '', offset: 0, busy: false };
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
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
  ) {}

  stop(): void {
    this.stopped = true;
    clearTimeout(this.searchTimer);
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

  /** Message results, newest first, under the list's own rules. */
  get foundMessages(): FoundMessage[] {
    return this.found.filter(({ jid }) => {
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
    const attempt = message.fromMe
      ? this.byMessage.get(message.id ?? '')
      : undefined;
    if (!attempt) return 'device';
    if (attempt.key.startsWith(ownKey)) return 'here';
    return byOwner(attempt.key) ? 'device' : 'agent';
  }

  get agentAttempts(): Attempt[] {
    return this.attempts.filter((attempt) => !byOwner(attempt.key));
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
          this.loadAttempts(),
        ]);
        await Promise.all([this.loadCurrent(), this.loadMessages()]);
        this.sequence = sequence;
        this.loadedAt = this.now();
        this.reachable = true;
        this.changed();
        this.loadDetails();
      }
      if (this.arrived) await this.loadArrivals(this.arrived, sequence);
      this.reachable = true;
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
    const ids = new Set(page.map((message) => message.id));
    this.outbox = this.outbox.filter(
      (item) =>
        !this.has(item.jid) ||
        !item.request?.messageId ||
        !ids.has(item.request.messageId),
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

  private addAttempts(
    rows: { sequence: number; at: number; data: unknown }[],
  ): void {
    for (const { sequence, at, data } of rows) {
      const value = record(data);
      if (typeof value?.key !== 'string' || this.byKey.has(value.key)) continue;
      const attempt = { ...(value as Omit<Attempt, 'at'>), sequence, at };
      this.byKey.set(attempt.key, attempt);
      if (attempt.messageId) this.byMessage.set(attempt.messageId, attempt);
      this.attempts.push(attempt);
    }
    this.attempts.sort((a, b) => b.sequence - a.sequence);
  }

  private async loadAttempts(): Promise<void> {
    const kind = 'operation-attempt';
    const newest = this.attempts[0]?.sequence;
    if (newest === undefined) {
      this.addAttempts(
        await this.ask({ command: 'events', after: 0, tail: 100, kind }),
      );
      return;
    }
    for (let after = newest; ;) {
      const rows = await this.ask<
        { sequence: number; at: number; data: unknown }[]
      >({ command: 'events', after, kind });
      this.addAttempts(rows);
      if (rows.length < 100) return;
      after = rows.at(-1)!.sequence;
    }
  }

  /**
   * What the journal recorded as arriving now: `notify`, never the `append` of
   * history, own sends and messages that waited for a reconnection.
   */
  private async loadArrivals(
    arrived: (arrival: Arrival) => void,
    sequence: number,
  ): Promise<void> {
    const at = this.now();
    const { heard } = this;
    if (
      heard &&
      heard.sequence < sequence &&
      Math.abs(at - heard.at) <= missedMs
    ) {
      const chats = new Map<string, Map<string, number>>();
      for (let after = heard.sequence; ;) {
        const rows = await this.ask<
          { sequence: number; at: number; data: unknown }[]
        >({ command: 'events', after, kind: 'messages.upsert' });
        for (const row of rows) {
          const data = record(row.data);
          if (data?.type !== 'notify' || !Array.isArray(data.keys)) continue;
          for (const item of data.keys) {
            const { remoteJid: jid, id, fromMe } = record(item) ?? {};
            if (typeof jid !== 'string' || typeof id !== 'string') continue;
            if (fromMe !== false || (!isPn(jid) && !isLid(jid))) continue;
            chats.set(jid, (chats.get(jid) ?? new Map()).set(id, row.at));
          }
        }
        after = rows.at(-1)?.sequence ?? after;
        sequence = Math.max(sequence, after);
        if (rows.length < 100) break;
      }
      // Their newest activity puts these chats on the main list's first page.
      const rows = chats.size
        ? await this.readChats(this.chatQuery('all'))
        : [];
      const arrivals: Arrival[] = [];
      for (const chat of rows.filter(isListed)) {
        const ids = new Map(
          jidsOf(chat).flatMap((jid) => [...(chats.get(jid) ?? [])]),
        );
        if (!ids.size) continue;
        const messages = await this.ask<Message[]>({
          command: 'messages',
          jid: chat.jid,
          limit: messagePage,
          offset: 0,
        });
        arrivals.push({
          jid: chat.jid,
          jids: jidsOf(chat),
          name: this.title(chat),
          messages: messages.flatMap((message) => {
            const stored = ids.get(message.id ?? '');
            return stored === undefined || message.fromMe !== false
              ? []
              : [{ message, at: stored }];
          }),
        });
      }
      arrivals.forEach(arrived);
    }
    this.heard = { sequence, at };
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
      if (this.agents) for (const { jid } of recent) people.add(jid);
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
      await this.backfill();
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

  /** Older attempts, so older messages also show which ones agents sent. */
  private async backfill(): Promise<void> {
    if (this.backfilled) return;
    const oldest = this.attempts.at(-1)?.sequence ?? 0;
    try {
      for (let after = 0; after < oldest && !this.stopped;) {
        const rows = await this.ask<
          { sequence: number; at: number; data: unknown }[]
        >({ command: 'events', after, kind: 'operation-attempt' });
        this.addAttempts(rows);
        after = rows.at(-1)?.sequence ?? oldest;
      }
      this.backfilled = true;
      this.changed();
    } catch {
      // The next refresh tries again.
    }
  }

  private async loadPool(): Promise<void> {
    const pool: ChatRow[] = [];
    for (let offset = 0; !this.stopped && this.query; offset += chatPage) {
      const rows = await this.readChats({
        command: 'chats',
        limit: chatPage,
        offset,
        include: ['contact', 'last-message'],
      });
      pool.push(...rows);
      this.pool = [...pool];
      this.changed();
      if (rows.length < chatPage) break;
    }
    this.loadDetails();
  }

  /** Starts over for the text now in the box, once typing rests. */
  private searchMessages(): void {
    const query = this.searchText;
    if (query === this.lookup.query) return;
    clearTimeout(this.searchTimer);
    this.lookup = { query, offset: 0, busy: false };
    this.found = [];
    this.picked = null;
    this.searching = 'short';
    if (graphemes(query).length < searchMinimum) return;
    this.searching = 'waiting';
    this.searchTimer = setTimeout(() => {
      this.searching = 'more';
      void this.moreFound();
    }, searchDelayMs);
  }

  private retryFound(): void {
    if (this.searching !== 'failed') return;
    this.searching = 'more';
    void this.moreFound();
  }

  /** Reads the next page of message results. */
  async moreFound(): Promise<void> {
    const { lookup } = this;
    if (lookup.busy || this.searching !== 'more') return;
    lookup.busy = true;
    let page: Message[] | null = null;
    try {
      page = await this.ask<Message[]>({
        command: 'search',
        query: lookup.query,
        limit: foundPage,
        offset: lookup.offset,
      });
    } catch {
      // Said in the list, where scrolling or typing tries again.
    }
    if (lookup !== this.lookup || this.stopped) return;
    lookup.busy = false;
    if (page) {
      lookup.offset += page.length;
      for (const message of page) {
        if (message.jid === null) continue;
        const item: FoundMessage = {
          jid: message.jid,
          message,
          excerpt: excerpt(message.text ?? '', lookup.query),
        };
        // A message that arrived since moves the pages by one.
        if (!this.found.some((other) => sameFound(other, item)))
          this.found.push(item);
      }
      this.searching = page.length === foundPage ? 'more' : 'done';
    } else this.searching = 'failed';
    this.changed();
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
    if (delta > 0 && index >= total - 1) this.retryFound();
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
      if (direction > 0) this.retryFound();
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

  /** Opens the menu for what was drawn there, with the state drawn there. */
  openMenu(target: MenuTarget, at: Point, selected = -1): void {
    const items = target.message
      ? this.messageItems(target.message)
      : this.chatItems(target.chat);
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

  private chatItems(chat: ChatRow): MenuItem[] {
    const items: MenuItem[] = [];
    // Without the newest incoming message there is nothing to guard with.
    if (writable(chat.jid) && chat.latestIncoming !== undefined) {
      const read = chat.unread !== false;
      const archive = chat.archived !== true;
      items.push(
        {
          icon: read ? 'opened' : 'unopened',
          label: read ? 'Marcar como lida' : 'Marcar como não lida',
          run: () => void this.change(chat, 'mark-read', read),
        },
        {
          icon: archive ? 'archive' : 'unarchive',
          label: archive ? 'Arquivar' : 'Desarquivar',
          run: () => void this.change(chat, 'archive', archive),
        },
      );
    }
    const phone = chat.contact?.phone;
    if (phone && chat.contact?.mapping !== 'conflict')
      items.push({
        icon: 'copy',
        label: 'Copiar número',
        run: () => this.copyText(phone),
      });
    return items;
  }

  private messageItems(message: Message): MenuItem[] {
    const items: MenuItem[] = [];
    const target = this.reactionTarget(message);
    if (this.current && target) {
      const jid = message.jid ?? this.current.jid;
      const own = ownReaction(message);
      for (const emoji of quickEmoji) {
        const mine = sameEmoji(emoji, own);
        items.push({
          icon: null,
          mine,
          label: emoji,
          // What was drawn is what is done, also if the reaction changed since.
          run: () => void this.react(jid, message, target, mine ? null : emoji),
        });
      }
    }
    if (this.quoteSelector(message))
      items.push({
        icon: 'reply',
        label: 'Responder',
        run: () => {
          // The two JIDs can have separated since the menu opened.
          if (!this.quoteSelector(message)) return;
          this.quote = message;
          this.startDraft();
          this.focus = 'composer';
        },
      });
    const { text } = message;
    if (text)
      items.push({
        icon: 'copy',
        label: 'Copiar texto',
        run: () => this.copyText(text),
      });
    return items;
  }

  /**
   * The exact selector of a message the runtime can quote, else null. It quotes
   * text and captions, and own messages only where they carry the account's
   * phone number. A message stored under a number known to continue in a LID
   * cannot be quoted: the answer would go to the LID, which does not have it.
   */
  private quoteSelector(message: Message): MessageSelector | null {
    const chat = this.current;
    const { id, fromMe, text } = message;
    const jid = message.jid ?? chat?.jid ?? '';
    if (
      !chat ||
      !covers(chat, jid) ||
      !this.canWrite ||
      movedOn(chat, jid) ||
      !id ||
      fromMe === null ||
      message.deletion.source ||
      message.stubType ||
      message.editOf ||
      !quotable.has(message.contentType ?? '') ||
      !text ||
      Buffer.byteLength(text) > 65536
    )
      return null;
    const participant = message.participant || null;
    const group = jid.endsWith('@g.us');
    const own = this.phone && `${this.phone.slice(1)}@s.whatsapp.net`;
    const author = participant ?? (group ? null : fromMe ? own : jid);
    if (
      !author ||
      (fromMe
        ? author !== own || isLid(jid)
        : group
          ? !isPn(author) && !isLid(author)
          : author !== jid)
    )
      return null;
    return { id, fromMe, ...(participant ? { participant } : {}) };
  }

  /**
   * The exact selector of a message the runtime could react to, else null, as
   * far as it is known here. A message stored under a number known to continue
   * in a LID takes no reaction: devices would look for it under the LID.
   */
  private reactionTarget(message: Message): MessageSelector | null {
    const chat = this.current;
    const { id, fromMe, participant, status, contentType } = message;
    if (!chat || !this.canWrite || !id || fromMe === null) return null;
    const jid = message.jid ?? chat.jid;
    const group = jid.endsWith('@g.us');
    if (
      !covers(chat, jid) ||
      movedOn(chat, jid) ||
      message.deletion.source ||
      message.stubType ||
      message.editOf ||
      contentType === null ||
      unreactable.has(contentType) ||
      // Refused by WhatsApp, or on its way. A group never reports that it left.
      (fromMe && (status === 0 || (status === 1 && !group))) ||
      (group && !fromMe && !participant)
    )
      return null;
    const author =
      group &&
      !fromMe &&
      participant &&
      (isPn(participant) || isLid(participant))
        ? participant
        : null;
    return { id, fromMe, ...(author ? { participant: author } : {}) };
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
    const selector = quote && this.quoteSelector(quote);
    if (quote && !selector) {
      this.warn('Esta mensagem não pode mais ser citada. Cancele a resposta.');
      this.changed();
      return;
    }
    // An answer goes to the JID that stores the message chosen for it.
    const jid = quote?.jid ?? this.current.jid;
    const item: Outgoing = {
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
        key: `${ownKey}${randomUUID()}`,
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

  private step(direction: -1 | 1, word: boolean): number {
    if (word) {
      if (direction < 0)
        return this.draft.slice(0, this.cursor).search(/\S+\s*$/) < 0
          ? 0
          : this.draft.slice(0, this.cursor).search(/\S+\s*$/);
      const next = /^\s*\S+/.exec(this.draft.slice(this.cursor));
      return next ? this.cursor + next[0].length : this.draft.length;
    }
    if (direction < 0)
      return (
        this.cursor -
        (graphemes(this.draft.slice(0, this.cursor)).at(-1)?.length ?? 0)
      );
    return (
      this.cursor + (graphemes(this.draft.slice(this.cursor))[0]?.length ?? 0)
    );
  }

  private edit(name: string, word: boolean): boolean {
    const cut = (from: number, to: number) => {
      this.draft = this.draft.slice(0, from) + this.draft.slice(to);
      this.cursor = from;
    };
    const lineStart = this.draft.lastIndexOf('\n', this.cursor - 1) + 1;
    const nextBreak = this.draft.indexOf('\n', this.cursor);
    const lineEnd = nextBreak < 0 ? this.draft.length : nextBreak;
    if (name === 'left') this.cursor = this.step(-1, word);
    else if (name === 'right') this.cursor = this.step(1, word);
    else if (name === 'home') this.cursor = lineStart;
    else if (name === 'end') this.cursor = lineEnd;
    else if (name === 'backspace') cut(this.step(-1, word), this.cursor);
    else if (name === 'delete') cut(this.cursor, this.step(1, word));
    else if (name === 'up' || name === 'down') {
      const target =
        name === 'up'
          ? lineStart > 0
            ? this.draft.lastIndexOf('\n', lineStart - 2) + 1
            : -1
          : nextBreak < 0
            ? -1
            : nextBreak + 1;
      if (target < 0) return false;
      const end = this.draft.indexOf('\n', target);
      this.cursor = Math.min(
        target + this.cursor - lineStart,
        end < 0 ? this.draft.length : end,
      );
    } else return false;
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
    // The emoji are one row: Up and Down pass it whole, Left and Right move in it.
    const { selected } = menu;
    const emoji = menu.items.filter(isEmojiItem).length;
    const stops = menu.items.flatMap((item, index) =>
      index && isEmojiItem(item) ? [] : [index],
    );
    const inRow = selected < emoji;
    const at = inRow && selected > 0 ? 0 : stops.indexOf(selected);
    const go = (stop: number) => {
      if (stop !== at) this.point(stops[stop]!);
    };
    if (event.name === 'escape') this.closeMenu();
    else if (event.name === 'down') go((at + 1) % stops.length);
    else if (event.name === 'up') go(at > 0 ? at - 1 : stops.length - 1);
    else if (event.name === 'right') {
      if (emoji && inRow) this.point((selected + 1) % emoji);
    } else if (event.name === 'left') {
      if (emoji && inRow) this.point(selected > 0 ? selected - 1 : emoji - 1);
    } else if (event.name === 'enter') {
      if (selected >= 0) this.act({ do: 'choose', index: selected });
    } else this.point(-1);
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
      this.searchMessages();
      if (!before) {
        this.pool = null;
        void this.loadPool().catch(() => {});
      }
    }
    this.changed();
    return false;
  }
}
