import type { Act, BridgeEvent, Call } from '../bridge.ts';
import { isChange } from '../bridge.ts';
import { record as fields } from '../json.ts';
import { text as string } from '../list/rows.ts';
import type { Message } from './message.ts';

// The rules and words below come from the CLI's terminal interface: apps/tui/src/tui-model.ts.

/** Starts every key of this app, so that its sends count as the owner's (people.ts). */
const ownKey = 'whatscli-desktop-';
/** What the runtime takes in one message, in bytes. */
const longest = 64 * 1024;
const bytes = (text: string): number => new TextEncoder().encode(text).length;

const separated = 'Os dois endereços desta pessoa se separaram.';
const mayBeForEither = `${separated} Confira o rascunho antes de enviar.`;

/** Why the runtime refused, for the owner. A refusal changes nothing. */
const refusals: Record<string, string> = {
  'connection-not-open': 'sem conexão com o WhatsApp.',
  'mapping-conflict': 'o número desta conversa está em conflito.',
  'recipient-not-allowed': 'este runtime não pode mexer nesta conversa.',
  'recipient-not-observed': 'o runtime ainda não conhece esta conversa.',
  NOT_CONNECTED: 'esta conta não está conectada.',
  NOT_RUNNING: 'o runtime não está rodando.',
  ACCOUNT_MISMATCH: 'o número conectado aqui não é o esperado.',
  TIMEOUT: 'o runtime demorou demais para aceitar o pedido.',
};

/** Text not sent yet. It belongs to one address, and never moves to another. */
export type Draft = {
  readonly text: string;
  readonly quote: Message | null;
  /** Whether both addresses of a person were one chat while it was written. */
  readonly joined: boolean;
  /** It was sent and came back. */
  readonly refused: boolean;
};

/** One exact message, as the runtime names it. */
export type Selector = { id: string; fromMe: boolean; participant?: string };

/** A message written here, shown until the runtime lists it. */
export type Outgoing = {
  readonly key: string;
  /** Where it was sent: the address that stores the message it answers, if it answers one. */
  readonly jid: string;
  /** The chat it was sent from. */
  readonly from: string;
  /** Whose draft it was. */
  readonly writtenFor: string;
  readonly joined: boolean;
  readonly text: string;
  readonly quote: Message | null;
  readonly at: number;
  /** Accepted is WhatsApp's own answer. Uncertain is never sent again. */
  readonly state: 'sending' | 'sent' | 'accepted' | 'uncertain';
  readonly messageId: string | null;
};

const quotableTypes = new Set([
  'conversation',
  'extendedTextMessage',
  'imageMessage',
  'videoMessage',
  'documentMessage',
]);
const isPn = (jid: string) => jid.endsWith('@s.whatsapp.net');
const isLid = (jid: string) => jid.endsWith('@lid');

/** The chats WhatsApp lets this account write to. */
export const writable = (jid: string): boolean =>
  isPn(jid) || isLid(jid) || jid.endsWith('@g.us');

/**
 * The exact selector of a message the runtime can quote, else null. It quotes text and
 * captions, and own messages only where they carry the account's number. A message stored
 * under a number known to continue in a LID cannot be quoted: the answer would go to the
 * LID, which does not have it.
 */
export function quotable(
  message: Message,
  chat: {
    account: string;
    jids: readonly string[];
    movedOn: (jid: string) => boolean;
  },
): Selector | null {
  const { id, jid, fromMe, participant, text } = message;
  if (
    !chat.jids.includes(jid) ||
    !writable(jid) ||
    (isPn(jid) && (chat.jids.length > 1 || chat.movedOn(jid))) ||
    !id ||
    message.deletion ||
    message.stubType ||
    message.edit ||
    !quotableTypes.has(message.contentType ?? '') ||
    !text ||
    bytes(text) > longest
  )
    return null;
  const group = jid.endsWith('@g.us');
  const own = `${chat.account}@s.whatsapp.net`;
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

/** What is written and on its way in one account. It lives in memory only. */
export class Writing {
  private readonly act: Act;
  private readonly call: Call;
  private readonly account: string;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();

  /** By the address each was written for. */
  private readonly drafts = new Map<string, Draft>();
  /** The address of the draft each chat shows, when it is not the chat's own. */
  private readonly boxes = new Map<string, string>();
  /** The addresses of each chat, as last read. */
  private readonly pairs = new Map<string, readonly string[]>();
  /** The chat on screen, as last settled. */
  private shown: string | null = null;
  private readonly notices = new Map<string, string>();
  private outgoing: readonly Outgoing[] = [];
  /** What waits in each chat, the one being sent first, so that none overtakes another. */
  private readonly lines = new Map<
    string,
    { item: Outgoing; quote: Selector | null }[]
  >();
  private checking = false;

  constructor(
    act: Act,
    call: Call,
    account: string,
    now: () => number = Date.now,
  ) {
    this.act = act;
    this.call = call;
    this.account = account;
    this.now = now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** Everything on its way, oldest first. The same array until something changes. */
  readonly outbox = (): readonly Outgoing[] => this.outgoing;

  private addressOf(jid: string): string {
    return this.boxes.get(jid) ?? jid;
  }

  /** What the text box of a chat holds. The same object until it changes. */
  draft(jid: string): Draft | null {
    return this.drafts.get(this.addressOf(jid)) ?? null;
  }

  /** What was left unsent in a chat of the list, under any of its addresses. */
  left(jids: readonly string[]): Draft | null {
    for (const jid of jids) {
      const draft = this.drafts.get(jid);
      if (draft) return draft;
    }
    return null;
  }

  notice(jid: string): string | null {
    return this.notices.get(jid) ?? null;
  }

  dismiss(jid: string): void {
    if (this.notices.delete(jid)) this.changed();
  }

  /** Stores a draft, or forgets an empty one, whose box is then the chat's own again. */
  private put(jid: string, address: string, draft: Draft): void {
    if (draft.text || draft.quote) {
      this.drafts.set(address, draft);
      if (address === jid) this.boxes.delete(jid);
      else this.boxes.set(jid, address);
    } else {
      this.drafts.delete(address);
      this.boxes.delete(jid);
    }
    this.changed();
  }

  write(jid: string, text: string): void {
    // Why it was not sent is old news, but not that it may be for someone else.
    if (!this.notices.get(jid)?.startsWith(separated)) this.notices.delete(jid);
    const before = this.draft(jid);
    this.put(jid, this.addressOf(jid), {
      text,
      quote: before?.quote ?? null,
      joined: before?.joined || (this.pairs.get(jid)?.length ?? 1) > 1,
      refused: false,
    });
  }

  /** Answers a message, or nothing any more. Text already there keeps its address. */
  quote(jid: string, message: Message | null): void {
    const before = this.draft(jid);
    if (!before && !message) return;
    let address = this.addressOf(jid);
    let text = before?.text ?? '';
    if (message && !text) {
      this.drafts.delete(address);
      address = message.jid;
      text = this.drafts.get(address)?.text ?? '';
    }
    this.put(jid, address, {
      text,
      quote: message,
      joined: before?.joined || (this.pairs.get(jid)?.length ?? 1) > 1,
      refused: false,
    });
  }

  /**
   * The runtime said which addresses a chat has. A draft left under the other address of a
   * person comes back to the box; when the two separate it stays with its own address.
   */
  settle(jid: string, jids: readonly string[]): void {
    this.shown = jid;
    this.pairs.set(jid, jids);
    const address = this.addressOf(jid);
    if (!jids.includes(address)) {
      this.boxes.delete(jid);
      this.notices.set(jid, `${separated} O rascunho ficou na outra conversa.`);
      this.changed();
    }
    if (!this.draft(jid)) {
      const other = jids.find((item) => this.drafts.has(item));
      if (other === undefined) return;
      this.boxes.set(jid, other);
      this.changed();
    }
    const draft = this.draft(jid)!;
    const joined = jids.length > 1;
    const lost = draft.quote !== null && !jids.includes(draft.quote.jid);
    if (!lost && joined === draft.joined) return;
    if (lost)
      this.notices.set(
        jid,
        `${separated} A resposta foi cancelada${draft.text ? ', e o texto continua aqui' : ''}.`,
      );
    else if (!joined) this.notices.set(jid, mayBeForEither);
    this.put(jid, this.addressOf(jid), {
      ...draft,
      joined,
      quote: lost ? null : draft.quote,
    });
  }

  /**
   * Sends what the box holds, once, and empties it at once, so a second Enter finds nothing.
   * Returns whether something went out.
   */
  send(
    jid: string,
    online: boolean,
    selectorOf: (message: Message) => Selector | null,
  ): boolean {
    const draft = this.draft(jid);
    const text = draft?.text.trim();
    if (!draft || !text || !writable(jid)) return false;
    const selector = draft.quote && selectorOf(draft.quote);
    const problem = !online
      ? 'Sem conexão com o WhatsApp. A mensagem continua aqui.'
      : bytes(text) > longest
        ? 'A mensagem é longa demais para uma só. Divida o texto.'
        : draft.quote && !selector
          ? 'Esta mensagem não pode mais ser citada. Cancele a resposta.'
          : null;
    if (problem) {
      this.notices.set(jid, problem);
      this.changed();
      return false;
    }
    const item: Outgoing = {
      key: `${ownKey}${crypto.randomUUID()}`,
      jid: draft.quote?.jid ?? jid,
      from: jid,
      writtenFor: this.addressOf(jid),
      joined: draft.joined,
      text,
      quote: draft.quote,
      at: Math.floor(this.now() / 1000),
      state: 'sending',
      messageId: null,
    };
    this.outgoing = [...this.outgoing, item];
    this.notices.delete(jid);
    this.put(jid, item.writtenFor, {
      text: '',
      quote: null,
      joined: false,
      refused: false,
    });
    const line = this.lines.get(jid);
    if (line) line.push({ item, quote: selector });
    else {
      this.lines.set(jid, [{ item, quote: selector }]);
      void this.deliver(jid);
    }
    return true;
  }

  /** Sends what waits in a chat, one after another. */
  private async deliver(jid: string): Promise<void> {
    const line = this.lines.get(jid)!;
    for (let next; (next = line[0]);) {
      const failure = await this.ask(next.item, next.quote);
      line.shift();
      // The ones behind it were never asked for, and must not go without it.
      if (failure)
        this.refuse(
          [next.item, ...line.splice(0).map(({ item }) => item)],
          failure,
        );
    }
    this.lines.delete(jid);
  }

  /** Asks once. Returns the failure only when it is proven that nothing was sent. */
  private async ask(
    item: Outgoing,
    quote: Selector | null,
  ): Promise<Record<string, unknown> | null> {
    try {
      const answer = fields(
        await this.act(this.account, {
          command: 'send',
          key: item.key,
          jid: item.jid,
          text: item.text,
          ...(quote ? { quote } : {}),
        }),
      );
      this.learn(item.key, answer);
    } catch (error) {
      const failure = fields(error);
      // Only an explicit "no" gives the text back. Anything else may have been sent.
      if (failure?.sent === 'no') return failure;
      this.update(item.key, { state: 'uncertain' });
      // The runtime may have finished it, and its change was heard before this failure.
      await this.check();
    }
    return null;
  }

  private update(key: string, change: Partial<Outgoing>): void {
    this.outgoing = this.outgoing.map((item) =>
      item.key === key ? { ...item, ...change } : item,
    );
    this.changed();
  }

  /** What the runtime recorded for a key. Without a record, nothing more is known. */
  private learn(key: string, record: Record<string, unknown> | null): void {
    const before = this.outgoing.find((item) => item.key === key);
    if (!before) return;
    const change = {
      state:
        record?.acceptance === 'server-ack'
          ? 'accepted'
          : record?.attempt === 'sdk-returned'
            ? 'sent'
            : 'uncertain',
      messageId: string(record?.messageId) ?? before.messageId,
    } as const;
    if (change.state !== before.state || change.messageId !== before.messageId)
      this.update(key, change);
  }

  /** Puts messages of one chat back where they were written, in order, before anything newer. */
  private refuse(
    items: readonly Outgoing[],
    failure: Record<string, unknown>,
  ): void {
    const [{ from, quote }] = items as [Outgoing];
    const keys = new Set(items.map(({ key }) => key));
    this.outgoing = this.outgoing.filter(({ key }) => !keys.has(key));
    for (const item of items.toReversed()) {
      const newer = this.drafts.get(item.writtenFor);
      this.drafts.set(item.writtenFor, {
        text: newer?.text ? `${item.text}\n${newer.text}` : item.text,
        quote: item.quote ?? newer?.quote ?? null,
        joined: item.joined || !!newer?.joined,
        refused: true,
      });
      const jids = this.pairs.get(from) ?? [from];
      if (!this.draft(from) && jids.includes(item.writtenFor))
        this.boxes.set(from, item.writtenFor);
    }
    const reason = string(failure.reason);
    const code = string(failure.code) ?? '';
    // The runtime names no reason when it refuses the quote itself.
    const problem =
      quote && code === 'PRECONDITION_FAILED' && !reason
        ? 'Não enviada: esta mensagem não pode ser citada. Cancele a resposta para enviar sem ela.'
        : `${items.length > 1 ? 'Não enviadas' : 'Não enviada'}: ${refusals[reason ?? ''] ?? refusals[code] ?? 'o runtime recusou a mensagem.'}`;
    this.notices.set(from, problem);
    // The two addresses can have separated while it was on its way.
    if (this.shown !== null)
      this.settle(this.shown, this.pairs.get(this.shown)!);
    const warning = this.notices.get(from);
    if (warning !== problem) this.notices.set(from, `${warning} ${problem}`);
    this.changed();
  }

  /** Forgets what the runtime lists by now, given the messages of a chat, newest first. */
  listed(
    jids: readonly string[],
    messages: readonly Message[],
    keyOf: KeyOf,
  ): void {
    const known = sentNames(messages, keyOf);
    const oldest = messages.at(-1)?.timestamp ?? -Infinity;
    const left = this.outgoing.filter(
      (item) =>
        !jids.includes(item.jid) ||
        !(
          isListed(item, known) ||
          // Sent, and before what is loaded: it is further back in the history.
          (item.state === 'sent' && item.at < oldest)
        ),
    );
    if (left.length === this.outgoing.length) return;
    this.outgoing = left;
    this.changed();
  }

  /** The account changed: a send without an answer may have one now. It only reads. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      for (const { key, state } of this.outgoing)
        if (state === 'uncertain')
          this.learn(
            key,
            fields(await this.call(this.account, { command: 'request', key })),
          );
    } catch {
      // The next change asks again. Until then it is still not confirmed.
    } finally {
      this.checking = false;
    }
  }
}

/** One for each account, so nothing written in one can reach another. */
export class Writings {
  private readonly accounts = new Map<string, Writing>();
  private readonly act: Act;
  private readonly call: Call;

  constructor(act: Act, call: Call) {
    this.act = act;
    this.call = call;
  }

  of(account: string): Writing {
    const known = this.accounts.get(account);
    if (known) return known;
    const writing = new Writing(this.act, this.call, account);
    this.accounts.set(account, writing);
    return writing;
  }

  readonly receive = (event: BridgeEvent): void => {
    if (isChange(event)) void this.accounts.get(event.account)?.check();
  };
}

type KeyOf = (messageId: string) => string | undefined;

/**
 * The IDs of the own messages the runtime lists, and the keys they were sent under. It can
 * list a message before it answers the send, and only the key tells that it is the same.
 */
const sentNames = (
  messages: readonly Message[],
  keyOf: KeyOf,
): ReadonlySet<string> =>
  new Set(
    messages.flatMap(({ id, fromMe }) =>
      fromMe && id !== null ? [id, keyOf(id) ?? id] : [],
    ),
  );
const isListed = (
  { key, messageId }: Outgoing,
  known: ReadonlySet<string>,
): boolean => known.has(key) || (messageId !== null && known.has(messageId));

/** A message on its way, drawn as the others are. */
const asMessage = (item: Outgoing, account: string): Message => ({
  key: item.key,
  jid: item.jid,
  id: null,
  fromMe: true,
  participant: null,
  timestamp: item.at,
  deletion: null,
  text: item.text,
  contentType: 'conversation',
  stubType: null,
  // A clock until there is evidence, and nothing at all when nobody knows.
  status: { sending: 1, sent: 1, accepted: 2, uncertain: null }[item.state],
  edit: false,
  quote: item.quote && {
    participant: item.quote.fromMe
      ? `${account}@s.whatsapp.net`
      : (item.quote.participant ?? item.quote.jid),
    deleted: false,
    text: item.quote.text,
    contentType: item.quote.contentType,
  },
  cards: [],
  media: null,
  reactions: [],
});
const drawn = new WeakMap<Outgoing, Message>();

/**
 * The messages of a chat with those on their way, newest first. One without a known end
 * stays at its time; the others are the newest.
 */
export function withOutgoing(
  messages: readonly Message[],
  outgoing: readonly Outgoing[],
  account: string,
  hasOlder: boolean,
  keyOf: KeyOf,
): readonly Message[] {
  if (!outgoing.length) return messages;
  const known = sentNames(messages, keyOf);
  const result = [...messages];
  for (const item of outgoing) {
    if (isListed(item, known)) continue;
    let message = drawn.get(item);
    if (!message) drawn.set(item, (message = asMessage(item, account)));
    const at =
      item.state === 'uncertain'
        ? result.findIndex(({ timestamp }) => (timestamp ?? 0) <= item.at)
        : 0;
    if (at >= 0) result.splice(at, 0, message);
    // Before everything loaded: it shows once its time loads.
    else if (!hasOlder) result.push(message);
  }
  return result;
}
