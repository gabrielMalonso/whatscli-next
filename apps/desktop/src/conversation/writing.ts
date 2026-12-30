import type { Act, BridgeEvent, Call } from '../bridge.ts';
import { isChange } from '../bridge.ts';
import { record as fields } from '../json.ts';
import { text as string } from '../list/rows.ts';
import { newKey } from '../actions/key.ts';
import { explain, refusalOf } from '../actions/refusals.ts';
import type { Refusal } from '../actions/refusals.ts';
import { isLid, isPn, selectorIn, writable } from './address.ts';
import type { ChatAddress, Selector } from './address.ts';
import type { Message } from './message.ts';
import { unquotable } from './quoted.ts';
import { mediaOf } from '../sending/attached.ts';
import type { Attached } from '../sending/attached.ts';
import type { SentSound } from '../sending/sent.ts';

// The rules and words below come from the CLI's terminal interface: apps/tui/src/tui-model.ts.

/** What the runtime takes in one message, in bytes. */
const longest = 64 * 1024;
export const tooLong = (text: string): boolean =>
  new TextEncoder().encode(text).length > longest;

const separated = 'Os dois endereços desta pessoa se separaram.';
const mayBeForEither = `${separated} Confira o rascunho antes de enviar.`;

/** Text not sent yet. It belongs to one address, and never moves to another. */
export type Draft = {
  readonly text: string;
  readonly quote: Message | null;
  /** Whether both addresses of a person were one chat while it was written. */
  readonly joined: boolean;
  /** It was sent and came back. */
  readonly refused: boolean;
};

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
  /**
   * Accepted is WhatsApp's own answer. Uncertain is never sent again. Only a file stays here
   * refused: a text goes back to its box.
   */
  readonly state: 'sending' | 'sent' | 'accepted' | 'uncertain' | 'refused';
  readonly messageId: string | null;
  /** Then the text is its caption. */
  readonly file?: Attached;
};

const words = new Set(['conversation', 'extendedTextMessage']);
/** These can be quoted without text too. */
const things = new Set([
  'imageMessage',
  'videoMessage',
  'ptvMessage',
  'audioMessage',
  'documentMessage',
  'stickerMessage',
  'lottieStickerMessage',
  'contactMessage',
  'contactsArrayMessage',
]);
/**
 * The exact selector of a message the runtime can quote, else null. An own message is the
 * account's under any identity, so its author does not matter. A message stored under a number
 * known to continue in a LID cannot be quoted: the answer would go to the LID, which does not
 * have it.
 */
export function quotable(message: Message, chat: ChatAddress): Selector | null {
  const { jid, fromMe, participant, text } = message;
  const type = message.contentType ?? '';
  if (!(things.has(type) || (words.has(type) && text)) || tooLong(text ?? ''))
    return null;
  const known = jid.endsWith('@g.us')
    ? participant !== null && (isPn(participant) || isLid(participant))
    : (participant ?? jid) === jid;
  if (!fromMe && !known) return null;
  // The runtime refuses the account's own name with a device in it, as it stores what it sent
  // to a group. Only an older one needs the name, and takes just the number.
  const named = !fromMe || participant === `${chat.account}@s.whatsapp.net`;
  return selectorIn(message, chat, named);
}

/** What is written and on its way in one account. It lives in memory only. */
export class Writing {
  private readonly act: Act;
  private readonly call: Call;
  private readonly account: string;
  private readonly now: () => number;
  private readonly sound: SentSound | undefined;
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
  private again = false;

  constructor(
    act: Act,
    call: Call,
    account: string,
    now: () => number = Date.now,
    sound?: SentSound,
  ) {
    this.act = act;
    this.call = call;
    this.account = account;
    this.now = now;
    this.sound = sound;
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

  /** Says in a chat why something else did not go. */
  warn(jid: string, notice: string): void {
    this.notices.set(jid, notice);
    this.changed();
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

  /** What the box held went out with a file. */
  empty(jid: string): void {
    this.notices.delete(jid);
    this.put(jid, this.addressOf(jid), {
      text: '',
      quote: null,
      joined: false,
      refused: false,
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
      : tooLong(text)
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
      key: newKey(),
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
    this.sound?.leaves(item.key);
    this.empty(jid);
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
      const refusal = await this.ask(next.item, next.quote);
      line.shift();
      // The ones behind it were never asked for, and must not go without it.
      if (refusal)
        this.refuse(
          [next.item, ...line.splice(0).map(({ item }) => item)],
          refusal,
        );
    }
    this.lines.delete(jid);
  }

  /** Asks once. Returns the failure only when it is proven that nothing was sent. */
  private async ask(
    item: Outgoing,
    quote: Selector | null,
  ): Promise<Refusal | null> {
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
      const refusal = refusalOf(error);
      if (refusal) return refusal;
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
    const state = outcomeOf(record);
    // First: the list can have it already, and then it is no longer here.
    this.sound?.learned(this.account, key, state);
    const before = this.outgoing.find((item) => item.key === key);
    if (!before) return;
    const change = {
      state,
      messageId: string(record?.messageId) ?? before.messageId,
    } as const;
    if (change.state !== before.state || change.messageId !== before.messageId)
      this.update(key, change);
  }

  /** The text of files that were given up, back where it was written. */
  takeBack(items: readonly Outgoing[]): void {
    this.putBack(items);
    // The two addresses can have separated while it was on its way.
    if (this.shown !== null)
      this.settle(this.shown, this.pairs.get(this.shown)!);
    this.changed();
  }

  /** Puts messages of one chat back where they were written, in order, before anything newer. */
  private putBack(items: readonly Outgoing[]): void {
    for (const item of items.toReversed()) {
      const newer = this.drafts.get(item.writtenFor);
      this.drafts.set(item.writtenFor, {
        text: newer?.text ? `${item.text}\n${newer.text}` : item.text,
        quote: item.quote ?? newer?.quote ?? null,
        joined: item.joined || !!newer?.joined,
        refused: true,
      });
      const { from } = item;
      const jids = this.pairs.get(from) ?? [from];
      if (!this.draft(from) && jids.includes(item.writtenFor))
        this.boxes.set(from, item.writtenFor);
    }
  }

  private refuse(items: readonly Outgoing[], refusal: Refusal): void {
    const [{ from, quote }] = items as [Outgoing];
    const keys = new Set(items.map(({ key }) => key));
    this.outgoing = this.outgoing.filter(({ key }) => !keys.has(key));
    this.putBack(items);
    const others = items.length > 1 ? 'Não enviadas' : 'Não enviada';
    // The runtime names no reason when it refuses the quote itself.
    const problem =
      quote && refusal.code === 'PRECONDITION_FAILED' && !refusal.reason
        ? `Não enviada: ${unquotable(quote)}. Cancele a resposta para enviar sem ela.`
        : `${others}: ${explain(refusal, 'o runtime recusou a mensagem.')}`;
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
    this.again = true;
    if (this.checking) return;
    this.checking = true;
    while (this.again) {
      this.again = false;
      try {
        for (const { key, state } of this.outgoing)
          if (state === 'uncertain') {
            const command = { command: 'request', key } as const;
            this.learn(key, fields(await this.call(this.account, command)));
          }
      } catch {
        // The next change asks again. Until then it is still not confirmed.
      }
    }
    this.checking = false;
  }
}

/** One for each account, so nothing written in one can reach another. */
export class Writings {
  private readonly accounts = new Map<string, Writing>();
  private readonly act: Act;
  private readonly call: Call;
  private readonly sound: SentSound | undefined;

  constructor(act: Act, call: Call, sound?: SentSound) {
    this.act = act;
    this.call = call;
    this.sound = sound;
  }

  of(account: string): Writing {
    const known = this.accounts.get(account);
    if (known) return known;
    const writing = new Writing(
      this.act,
      this.call,
      account,
      Date.now,
      this.sound,
    );
    this.accounts.set(account, writing);
    return writing;
  }

  readonly receive = (event: BridgeEvent): void => {
    if (isChange(event)) void this.accounts.get(event.account)?.check();
  };
}

/** What the record of a request proves. */
export const outcomeOf = (
  record: Record<string, unknown> | null,
): 'accepted' | 'sent' | 'uncertain' =>
  record?.acceptance === 'server-ack'
    ? 'accepted'
    : record?.attempt === 'sdk-returned'
      ? 'sent'
      : 'uncertain';

export type KeyOf = (messageId: string) => string | undefined;

/**
 * The IDs of the own messages the runtime lists, and the keys they were sent under. It can
 * list a message before it answers the send, and only the key tells that it is the same.
 */
export const sentNames = (
  messages: readonly Message[],
  keyOf: KeyOf,
): ReadonlySet<string> =>
  new Set(
    messages.flatMap(({ id, fromMe }) =>
      fromMe && id !== null ? [id, keyOf(id) ?? id] : [],
    ),
  );
export const isListed = (
  { key, messageId }: Outgoing,
  known: ReadonlySet<string>,
): boolean => known.has(key) || (messageId !== null && known.has(messageId));

/** A message on its way, drawn as the others are. */
const asMessage = (item: Outgoing, account: string): Message => ({
  key: item.key,
  jid: item.jid,
  id: null,
  receipts: null,
  times: { delivered: null, read: null, played: null },
  fromMe: true,
  participant: null,
  timestamp: item.at,
  deletion: null,
  text: item.text || null,
  contentType: item.file ? `${item.file.kind}Message` : 'conversation',
  stubType: null,
  // A clock until there is evidence, and nothing at all when nobody knows.
  status: { sending: 1, sent: 1, accepted: 2, uncertain: null, refused: 0 }[
    item.state
  ],
  heard: null,
  forwarded: false,
  starred: false,
  edited: false,
  edit: false,
  quote: item.quote && {
    jid: item.quote.jid,
    id: item.quote.id,
    participant: item.quote.fromMe
      ? `${account}@s.whatsapp.net`
      : (item.quote.participant ?? item.quote.jid),
    deleted: false,
    text: item.quote.text,
    mentions: item.quote.mentions,
    contentType: item.quote.contentType,
  },
  cards: [],
  card: null,
  media: item.file ? mediaOf(item.file) : null,
  mentions: [],
  reactions: [],
  reaction: null,
  pins: null,
});
const drawn = new WeakMap<Outgoing, Message>();

/**
 * The messages of a chat with those on their way, newest first. One without a known end, or
 * refused, stays at its time; the others are the newest.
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
      item.state === 'uncertain' || item.state === 'refused'
        ? result.findIndex(({ timestamp }) => (timestamp ?? 0) <= item.at)
        : 0;
    if (at >= 0) result.splice(at, 0, message);
    // Before everything loaded: it shows once its time loads.
    else if (!hasOlder) result.push(message);
  }
  return result;
}
