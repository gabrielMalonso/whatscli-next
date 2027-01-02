import type { Act, BridgeEvent, Call } from '../bridge.ts';
import { isChange } from '../bridge.ts';
import { record as fields } from '../json.ts';
import { text as string } from '../list/rows.ts';
import { safeText } from '../list/text.ts';
import { newKey } from '../actions/key.ts';
import {
  explain,
  isUnreached,
  refusalOf,
  unsentOf,
} from '../actions/refusals.ts';
import type { Refusal } from '../actions/refusals.ts';
import { Listeners } from '../listeners.ts';
import { isLid, isPn, selectorIn, writable } from './address.ts';
import type { ChatAddress, Selector } from './address.ts';
import {
  afterChange,
  asAsked,
  asSent,
  joined as together,
  silent,
  trimmed,
  withMention,
} from './mentions.ts';
import type { Mention, Words } from './mentions.ts';
import type { Message } from './message.ts';
import { unquotable } from './quoted.ts';
import { fromKept, toKeep } from './kept.ts';
import type { Keep } from './kept.ts';
import type { Attached } from '../sending/attached.ts';
import type { SentSound } from '../sending/sent.ts';

// The rules and words below come from the CLI's terminal interface (apps/tui/src).

/** What the runtime takes in one message, in bytes. */
const longest = 64 * 1024;
export const tooLong = (text: string): boolean =>
  new TextEncoder().encode(text).length > longest;

const separated = 'Os dois endereços desta pessoa se separaram.';
const mayBeForEither = `${separated} Confira o rascunho antes de enviar.`;

/** Text not sent yet. It belongs to one address, and never moves to another. */
export type Draft = Words & {
  readonly quote: Message | null;
  /** Whether both addresses of a person were one chat while it was written. */
  readonly joined: boolean;
  /** It was sent and came back. */
  readonly refused: boolean;
};

/** A message written here, shown until the runtime lists it. */
export type Outgoing = Words & {
  readonly key: string;
  /** Where it was sent: the address that stores the message it answers, if it answers one. */
  readonly jid: string;
  /** The chat it was sent from. */
  readonly from: string;
  /** Whose draft it was. */
  readonly writtenFor: string;
  readonly joined: boolean;
  readonly quote: Message | null;
  readonly at: number;
  /**
   * Waiting is for its turn or for the connection, and nothing of it left. Accepted is WhatsApp's
   * own answer. Uncertain is never sent again. Only a file stays here refused: a text goes back to
   * its box.
   */
  readonly state:
    'waiting' | 'sending' | 'sent' | 'accepted' | 'uncertain' | 'refused';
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

/** One in the line of its chat, with the exact name of what it answers. */
type Next = {
  key: string;
  readonly quote: Selector | null;
  /** Its account left the app, so it does not go again. */
  left?: true;
};

/** For how long nothing is asked again after a failure, unless the connection comes back. */
const moment = (): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, 5000);
  });

type Options = {
  now?: () => number;
  sound?: SentSound;
  online?: boolean | undefined;
  pause?: () => Promise<void>;
  keep?: Keep | undefined;
};

/** What is written and on its way in one account. What did not go outlives the app: `kept.ts`. */
export class Writing extends Listeners {
  private readonly act: Act;
  private readonly call: Call;
  private readonly account: string;
  private readonly now: () => number;
  private readonly sound: SentSound | undefined;

  /** By the address each was written for. */
  private readonly drafts = new Map<string, Draft>();
  /** When each of them was left. */
  private readonly times = new Map<string, number>();
  /** The address of the draft each chat shows, when it is not the chat's own. */
  private readonly boxes = new Map<string, string>();
  /** The addresses of each chat, as last read. */
  private readonly pairs = new Map<string, readonly string[]>();
  /** The chat on screen, as last settled. */
  private shown: string | null = null;
  /** What a link brings to the box of a chat that opens. */
  private offered: { jid: string; text: string } | null = null;
  private readonly notices = new Map<string, string>();
  private outgoing: readonly Outgoing[] = [];
  /** What did not go yet in each chat, in order, so that none overtakes another. */
  private readonly lines = new Map<string, Next[]>();
  private checking = false;
  private again = false;
  private online: boolean;
  /** Who waits for the connection to come back. */
  private readonly resting = new Set<() => void>();
  private readonly pause: () => Promise<void>;
  private readonly toDisk: Keep | undefined;
  /** What was last kept, and when the last keeping ends. */
  private kept = 'null';
  private keeping = Promise.resolve();

  constructor(
    act: Act,
    call: Call,
    account: string,
    {
      now = Date.now,
      sound,
      online = true,
      pause = moment,
      keep,
    }: Options = {},
  ) {
    super();
    this.act = act;
    this.call = call;
    this.account = account;
    this.now = now;
    this.sound = sound;
    this.online = online;
    this.pause = pause;
    this.toDisk = keep;
  }

  /**
   * Kept once what is being done is whole: a name that is chosen goes in the box first, and only
   * then is it a mention. An app that ended between the two would bring it back as plain text.
   */
  protected override tell(): void {
    queueMicrotask(() => void this.save(false));
    super.tell();
  }

  /** One keeping after another, so that the last state is the one that stays. */
  private save(now: boolean): Promise<void> {
    const { toDisk } = this;
    if (!toDisk) return this.keeping;
    const kept = toKeep(
      this.drafts,
      this.outgoing,
      this.now() / 1000,
      this.times,
    );
    const text = JSON.stringify(kept);
    if (now || text !== this.kept) {
      this.kept = text;
      this.keeping = this.keeping.then(() => toDisk(this.account, kept, now));
    }
    return this.keeping;
  }

  /**
   * What was left when the app ended. One that only waited is back in its box, before what is
   * written there, and the app sends nothing by itself as it opens. One that was asked for can
   * have left: it is not confirmed until the runtime says what became of it.
   */
  restore(before: unknown): void {
    const { drafts, outgoing } = fromKept(before);
    // So that what is too old, or not understood, leaves the disk too.
    this.kept = JSON.stringify(before);
    for (const [jid, draft, left] of drafts) {
      if (this.drafts.has(jid)) continue;
      this.drafts.set(jid, draft);
      if (left !== null) this.times.set(jid, left);
    }
    const isAsked = ({ state }: Outgoing) => state === 'uncertain';
    this.outgoing = [...outgoing.filter(isAsked), ...this.outgoing];
    this.takeBack(outgoing.filter((item) => !isAsked(item)));
    void this.check();
  }

  /** Whether a message can leave now: the runtime answers, and is connected to WhatsApp. */
  reach(online: boolean): void {
    if (online && !this.online) {
      for (const wake of this.resting) wake();
      this.resting.clear();
    }
    this.online = online;
  }

  /**
   * Until the connection comes back. After a failure, also for just a moment: the app can hear of
   * a loss later than the runtime, or not at all.
   */
  private rest(failed: boolean): Promise<void> {
    return new Promise((wake) => {
      this.resting.add(wake);
      if (failed)
        void this.pause().then(() => {
          this.resting.delete(wake);
          wake();
        });
    });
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

  /** The addresses with something in their box. */
  readonly unsent = (): readonly string[] => [...this.drafts.keys()];

  /** When the person left what is in a box, also before the app ended. */
  readonly leftAt = (jid: string): number | undefined => this.times.get(jid);

  readonly leave = (jid: string, at: number): void => {
    if (!this.drafts.has(jid)) return;
    this.times.set(jid, at);
    void this.save(false);
  };

  notice(jid: string): string | null {
    return this.notices.get(jid) ?? null;
  }

  /** Says in a chat why something else did not go. */
  warn(jid: string, notice: string): void {
    this.notices.set(jid, notice);
    this.tell();
  }

  dismiss(jid: string): void {
    if (this.notices.delete(jid)) this.tell();
  }

  /** Stores a draft, or forgets an empty one, whose box is then the chat's own again. */
  private put(jid: string, address: string, draft: Draft): void {
    if (draft.text || draft.quote) {
      this.drafts.set(address, draft);
      if (address === jid) this.boxes.delete(jid);
      else this.boxes.set(jid, address);
    } else {
      this.drafts.delete(address);
      this.times.delete(address);
      this.boxes.delete(jid);
    }
    this.tell();
  }

  /** `caret` is where the change ended, when that is known: see `afterChange`. */
  write(jid: string, text: string, caret: number | null = null): void {
    // Why it was not sent is old news, but not that it may be for someone else.
    if (!this.notices.get(jid)?.startsWith(separated)) this.notices.delete(jid);
    const before = this.draft(jid);
    this.put(jid, this.addressOf(jid), {
      text,
      mentions: afterChange(before ?? silent, text, caret),
      quote: before?.quote ?? null,
      joined: before?.joined || (this.pairs.get(jid)?.length ?? 1) > 1,
      refused: false,
    });
  }

  /** What the box holds has the name of someone there, who is mentioned once it is sent. */
  mention(jid: string, mention: Mention): void {
    const draft = this.draft(jid);
    if (!draft) return;
    this.put(jid, this.addressOf(jid), {
      ...draft,
      ...withMention(draft, mention),
    });
  }

  /** Answers a message, or nothing any more. Text already there keeps its address. */
  quote(jid: string, message: Message | null): void {
    const before = this.draft(jid);
    if (!before && !message) return;
    let address = this.addressOf(jid);
    let { text, mentions }: Words = before ?? silent;
    if (message && !text) {
      this.drafts.delete(address);
      this.times.delete(address);
      address = message.jid;
      ({ text, mentions } = this.drafts.get(address) ?? silent);
    }
    this.put(jid, address, {
      text,
      mentions,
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
    this.join(jid, jids);
    const { offered } = this;
    this.offered = null;
    if (!offered || !jids.includes(offered.jid)) return;
    // Only now is it known under which address a draft was left.
    if (!this.draft(jid)) return this.write(jid, offered.text);
    const left = 'O texto do link ficou de fora: já há um rascunho aqui.';
    // Such as that the draft may be for someone else, which is said only once.
    const before = this.notices.get(jid);
    if (!before?.endsWith(left))
      this.warn(jid, before ? `${before} ${left}` : left);
  }

  /**
   * The person goes to a chat by a link with a text, which is anybody's: it enters an empty box
   * once the chat is there, takes the place of nothing, and only the person sends it.
   */
  offer(jid: string, text: string): void {
    const words = safeText(text).trim();
    this.offered = words ? { jid, text: words } : null;
    const { shown } = this;
    const jids = shown === null ? undefined : this.pairs.get(shown);
    if (jids?.includes(jid)) this.settle(shown!, jids);
  }

  private join(jid: string, jids: readonly string[]): void {
    this.shown = jid;
    this.pairs.set(jid, jids);
    const address = this.addressOf(jid);
    if (!jids.includes(address)) {
      this.boxes.delete(jid);
      this.notices.set(jid, `${separated} O rascunho ficou na outra conversa.`);
      this.tell();
    }
    if (!this.draft(jid)) {
      const other = jids.find((item) => this.drafts.has(item));
      if (other === undefined) return;
      this.boxes.set(jid, other);
      this.tell();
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
      ...silent,
      quote: null,
      joined: false,
      refused: false,
    });
  }

  /**
   * Sends what the box holds, once, and empties it at once, so a second Enter finds nothing.
   * Without a connection it waits here for one. Returns whether the box was emptied.
   */
  send(
    jid: string,
    selectorOf: (message: Message) => Selector | null,
  ): boolean {
    const draft = this.draft(jid);
    const words = trimmed(draft ?? silent);
    if (!draft || !words.text || !writable(jid)) return false;
    const selector = draft.quote && selectorOf(draft.quote);
    const problem = tooLong(asSent(words).text)
      ? 'A mensagem é longa demais para uma só. Divida o texto.'
      : draft.quote && !selector
        ? 'Esta mensagem não pode mais ser citada. Cancele a resposta.'
        : null;
    if (problem) {
      this.notices.set(jid, problem);
      this.tell();
      return false;
    }
    const item: Outgoing = {
      key: newKey(),
      jid: draft.quote?.jid ?? jid,
      from: jid,
      writtenFor: this.addressOf(jid),
      joined: draft.joined,
      ...words,
      quote: draft.quote,
      at: Math.floor(this.now() / 1000),
      state: 'waiting',
      messageId: null,
    };
    this.outgoing = [...this.outgoing, item];
    this.sound?.leaves(item.key);
    this.empty(jid);
    const next = { key: item.key, quote: selector };
    const line = this.lines.get(jid);
    if (line) line.push(next);
    else {
      this.lines.set(jid, [next]);
      void this.deliver(jid);
    }
    return true;
  }

  /** Sends what waits in a chat, one after another, while there is a connection. */
  private async deliver(jid: string): Promise<void> {
    const line = this.lines.get(jid)!;
    for (let next; (next = line[0]);) {
      if (!this.online) {
        await this.rest(false);
        // The person can have given it up meanwhile.
        continue;
      }
      const refusal = await this.ask(next);
      if (refusal && isUnreached(refusal) && !next.left) {
        this.keep(next, refusal);
        await this.rest(true);
        continue;
      }
      line.shift();
      if (!refusal) continue;
      // The ones behind it were never asked for, and must not go without it.
      const keys = new Set([next, ...line.splice(0)].map(({ key }) => key));
      const items = this.outgoing.filter(({ key }) => keys.has(key));
      if (items.length) this.refuse(items, refusal);
    }
    // After the account left the app and came back, the chat can have another line.
    if (this.lines.get(jid) === line) this.lines.delete(jid);
  }

  /** Asks once. Returns the failure only when it is proven that nothing was sent. */
  private async ask(next: Next): Promise<Refusal | null> {
    const { key, quote } = next;
    this.update(key, {
      state: 'sending',
      at: Math.floor(this.now() / 1000),
    });
    const item = this.outgoing.find((item) => item.key === key)!;
    // If the app ends from here on, the next one must know that this can have left.
    await this.save(true);
    let record;
    try {
      record = fields(
        await this.act(this.account, {
          command: 'send',
          key,
          jid: item.jid,
          text: asAsked(item),
          ...(quote ? { quote } : {}),
        }),
      );
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal) return refusal;
      this.update(key, { state: 'uncertain' });
      record = await this.consult(next);
    }
    const unsent = unsentOf(record);
    if (!unsent) this.learn(key, record);
    return unsent;
  }

  /**
   * What the runtime recorded for a send that lost its answer. Until it says, nothing goes behind
   * that one, and nothing could: the runtime is out of reach.
   */
  private async consult(next: Next): Promise<Record<string, unknown> | null> {
    while (!next.left)
      try {
        const command = { command: 'request', key: next.key } as const;
        return fields(await this.call(this.account, command));
      } catch {
        await this.rest(true);
      }
    return null;
  }

  /** Nothing of it left for want of a connection, so it waits for one, still the first. */
  private keep(next: Next, { code }: Refusal): void {
    const { key } = next;
    // A key that the runtime recorded never sends again. One that it refused was not used.
    if (code === 'SEND_NOT_WRITTEN') {
      next.key = newKey();
      this.sound?.learned(this.account, key, 'uncertain');
      this.sound?.leaves(next.key);
    }
    this.update(key, { key: next.key, state: 'waiting' });
  }

  /** The account left the app. Added again, it sends nothing of before by itself. */
  end(): void {
    this.reach(false);
    this.giveUp();
    for (const [next] of this.lines.values()) if (next) next.left = true;
    this.lines.clear();
  }

  /** The person gives up one that waits, or all of them. The text goes back to its box. */
  giveUp(only?: string): void {
    const items = this.outgoing.filter(
      ({ key, state }) => state === 'waiting' && key === (only ?? key),
    );
    if (!items.length) return;
    this.outgoing = this.outgoing.filter((item) => !items.includes(item));
    for (const { key, from } of items) {
      const line = this.lines.get(from)!;
      line.splice(
        line.findIndex((next) => next.key === key),
        1,
      );
    }
    this.takeBack(items);
  }

  private update(key: string, change: Partial<Outgoing>): void {
    this.outgoing = this.outgoing.map((item) =>
      item.key === key ? { ...item, ...change } : item,
    );
    this.tell();
  }

  /** What the runtime recorded for a key. Without a record, nothing more is known. */
  private learn(key: string, record: Record<string, unknown> | null): void {
    const state = outcomeOf(record);
    // First: the list can have it already, and then it is no longer here.
    this.sound?.learned(this.account, key, state);
    const before = this.outgoing.find((item) => item.key === key);
    if (!before) return;
    const refusal = unsentOf(record);
    if (refusal) {
      // The first of a line is still being asked about there, and goes again.
      if (this.lines.get(before.from)?.[0]?.key !== key)
        this.refuse([before], refusal);
      return;
    }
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
    if (this.shown !== null) this.join(this.shown, this.pairs.get(this.shown)!);
    this.tell();
  }

  /** Puts messages of one chat back where they were written, in order, before anything newer. */
  private putBack(items: readonly Outgoing[]): void {
    for (const item of items.toReversed()) {
      const newer = this.drafts.get(item.writtenFor);
      this.drafts.set(item.writtenFor, {
        ...together(item, newer ?? silent),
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
        : `${others}: ${explain(refusal, 'a conta recusou a mensagem.')}`;
    this.notices.set(from, problem);
    // The two addresses can have separated while it was on its way.
    if (this.shown !== null) this.join(this.shown, this.pairs.get(this.shown)!);
    const warning = this.notices.get(from);
    if (warning !== problem) this.notices.set(from, `${warning} ${problem}`);
    this.tell();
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
    this.tell();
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
  private readonly online = new Map<string, boolean>();
  /** The accounts that the phone took this computer out of. */
  private readonly out = new Set<string>();
  private readonly act: Act;
  private readonly call: Call;
  private readonly options: Omit<Options, 'online'>;

  constructor(act: Act, call: Call, options: Omit<Options, 'online'> = {}) {
    this.act = act;
    this.call = call;
    this.options = options;
  }

  of(account: string): Writing {
    const known = this.accounts.get(account);
    if (known) return known;
    const writing = new Writing(this.act, this.call, account, {
      ...this.options,
      online: this.online.get(account),
    });
    this.accounts.set(account, writing);
    return writing;
  }

  /** What each account had when the app ended. */
  readonly restore = (kept: Readonly<Record<string, unknown>>): void => {
    for (const [account, before] of Object.entries(kept))
      this.of(account).restore(before);
  };

  forget(account: string): void {
    this.online.set(account, false);
    this.accounts.get(account)?.end();
  }

  private reach(account: string, online: boolean): void {
    this.online.set(account, online);
    this.accounts.get(account)?.reach(online);
  }

  readonly receive = (event: BridgeEvent): void => {
    if (event.type !== 'changed')
      for (const { account, status, online, next } of event.type === 'state'
        ? [event]
        : event.accounts) {
        // Linked again, the account sends nothing of before by itself.
        if (this.out.delete(account) || next === 'relink')
          this.accounts.get(account)?.giveUp();
        if (next === 'relink') this.out.add(account);
        this.reach(account, status === 'connected' && !!online);
      }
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
 * The own messages the runtime lists, by their IDs and by the keys they were sent under. It can
 * list a message before it answers the send, and only the key tells that it is the same.
 */
export const sentNames = (
  messages: readonly Message[],
  keyOf: KeyOf,
): ReadonlyMap<string, Message> =>
  new Map(
    messages.flatMap((message) => {
      const { id, fromMe } = message;
      if (!fromMe || id === null) return [];
      return [id, keyOf(id) ?? id].map((name) => [name, message] as const);
    }),
  );
export const isListed = (
  { key, messageId }: Outgoing,
  known: ReadonlyMap<string, Message>,
): boolean => known.has(key) || (messageId !== null && known.has(messageId));
