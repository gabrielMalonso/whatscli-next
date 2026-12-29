import type { Call } from '../bridge.ts';
import { record as fields } from '../json.ts';
import {
  joinedOf,
  number,
  strange,
  text as string,
  throughOf,
} from '../list/rows.ts';
import {
  kindOf,
  messagesQuery,
  pageSize,
  place,
  readMessages,
  reuse,
  rows,
} from './message.ts';
import type { Fields, Message, Quote } from './message.ts';
import type { People } from './people.ts';
import type { Window } from './window.ts';

const gone = 'A mensagem não aparece mais nesta conversa.';
const elsewhere = 'A mensagem citada não é desta conversa.';
/** How far a page goes over what is known, since messages can arrive while reading. */
const overlap = 10;
/** The most pages read at once for one purpose, such as reaching a message: 2000 messages. */
const pageLimit = 20;
/** A longer one would end at once. */
const longestTimer = 2 ** 31 - 1;

type Chat = {
  name: string | null;
  archived: boolean;
  /** False also when nobody knows. */
  unread: boolean;
  /** Both identifiers of a proven person, whose two chats the runtime reads as one. */
  joined: readonly string[];
};
/** `until` is null for one without an end. */
type Pin = { message: Message; until: number | null };
export type Target = {
  readonly key: string;
  /** The chat was already open, so the messages glide a little on the way to it. */
  readonly glides: boolean;
};
/** A message on the way to be a target. */
type Sought = { id: string; pages: number; glides: boolean };
/** Where the person is reading: the rows in the document, and one of them on screen. */
export type Place = Window & {
  key: string;
  /** Its lower edge, from the top of the visible area. */
  bottom: number;
  /** The newest row when the person left the end. */
  leftAt: string | null;
};
export type HistoryView = {
  /** Newest first, as the runtime gives them. */
  messages: readonly Message[];
  /** The pinned ones, also newest first. Not all need to be among `messages`. */
  pinned: readonly Message[];
  /** Null until read; also when the runtime knows no such chat. */
  chat: Chat | null;
  /** Whether the newest messages were read at least once. */
  loaded: boolean;
  hasOlder: boolean;
  reading: 'older' | 'message' | null;
  /** The message to show and highlight: another object each time it is chosen. */
  target: Target | null;
  notice: string | null;
  /** Why the last read failed. Reading again is up to the person or to a change. */
  problem: string | null;
};

/** The bridge explains its own failures; anything else is an answer nobody expected. */
const explain = (error: unknown): string =>
  string(fields(error)?.code)
    ? (string(fields(error)?.message) ?? '')
    : strange;

/**
 * The messages of one open chat. One read at a time: the newest ones after each change,
 * then older ones when asked for. It never asks for anything that marks, sends or changes.
 */
export class History {
  private view: HistoryView = {
    messages: [],
    pinned: [],
    chat: null,
    loaded: false,
    hasOlder: false,
    reading: null,
    target: null,
    notice: null,
    problem: null,
  };
  private readonly listeners = new Set<() => void>();
  private readonly call: Call;
  private readonly people: People;
  private readonly account: string;
  /** The chat asked for. The runtime answers the same under either identifier. */
  readonly jid: string;
  private pins: readonly Pin[] = [];
  private ending: ReturnType<typeof setTimeout> | undefined;
  private open = true;
  private working = false;
  private task = Promise.resolve();
  private stale = false;
  private wantsOlder = false;
  /** Messages that something was done to, to be read again. */
  private readonly changed = new Set<string>();
  private sought: Sought | null = null;
  /** The last choice in the list that `seek` answered. */
  private turn: number | null = null;
  /** Kept while the chat is not on screen; null at the end. */
  place: Place | null = null;

  constructor(call: Call, people: People, account: string, jid: string) {
    this.call = call;
    this.people = people;
    this.account = account;
    this.jid = jid;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): HistoryView => this.view;

  /** Whether that chat is this one, also under the person's other identifier. */
  covers(account: string, jid: string): boolean {
    return (
      account === this.account &&
      (jid === this.jid || (this.view.chat?.joined.includes(jid) ?? false))
    );
  }

  /** Reads stop while the chat is not on screen, and so does the highlight. */
  setOpen(open: boolean): void {
    this.open = open;
    if (!open) this.landed();
    this.show({ pinned: this.pinnedNow() });
  }

  /**
   * Reads the newest messages, what is on screen and the message of `key`, wherever it is, again.
   * Ends when all were read.
   */
  readonly refresh = (key?: string): Promise<void> => {
    if (key) this.changed.add(key);
    this.stale = true;
    this.people.start();
    return this.work();
  };

  /** WhatsApp has this now, also for the messages that are not read again. */
  readonly favored = (sha256: string, favorite: boolean): void =>
    this.show({
      messages: this.view.messages.map((message) => {
        const { media } = message;
        return media?.sticker?.sha256 === sha256
          ? { ...message, media: { ...media, sticker: { sha256, favorite } } }
          : message;
      }),
    });

  readonly older = (): void => {
    const { hasOlder, problem, reading } = this.view;
    if (!hasOlder || problem || reading) return;
    this.wantsOlder = true;
    void this.work();
  };

  /** Goes to the message chosen in the list, once for each `turn`. */
  seek(id: string, turn: number): void {
    if (turn === this.turn) return;
    this.turn = turn;
    this.start(id, false);
  }

  /** Goes back to a message, within `pageLimit` pages. */
  readonly go = (id: string): void => this.start(id, true);

  /** Goes to what a message quotes, or says that it is not here. */
  readonly goQuoted = ({ id, jid }: Quote): void => {
    if (id === null) this.show({ notice: gone });
    else if (jid !== null && !this.covers(this.account, jid))
      this.show({ notice: elsewhere });
    else this.go(id);
  };

  private start(id: string, glides: boolean): void {
    this.sought = { id, pages: 0, glides };
    this.show({ target: null, notice: null });
    void this.work();
  }

  /** The highlight ended, or the person closed the notice. */
  readonly landed = (): void => this.show({ target: null });
  readonly dismiss = (): void => this.show({ notice: null });

  readonly keep = (place: Place | null): void => {
    this.place = place;
  };

  private show(change: Partial<HistoryView>): void {
    const changed = Object.entries(change).some(
      ([name, value]) => this.view[name as keyof HistoryView] !== value,
    );
    if (!changed) return;
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }

  /** One at a time: what is asked for meanwhile, the one that runs does too. */
  private work(): Promise<void> {
    if (!this.working) this.task = this.run();
    return this.task;
  }

  private async run(): Promise<void> {
    this.working = true;
    try {
      while (this.open) {
        if (this.stale) {
          this.stale = false;
          // Taken out now: one asked for meanwhile is for the next read.
          const changed = [...this.changed];
          this.changed.clear();
          try {
            await this.readNewest(changed);
          } catch (error) {
            this.stale = true;
            for (const key of changed) this.changed.add(key);
            throw error;
          }
          this.show({ loaded: true, problem: null });
        } else if (!this.view.loaded) break;
        else if (this.sought) {
          await this.approach(this.sought);
        } else if (this.wantsOlder) {
          this.wantsOlder = false;
          this.show({ reading: 'older' });
          await this.readOlder();
          this.show({ reading: null });
        } else break;
      }
    } catch (error) {
      this.wantsOlder = false;
      this.show({ reading: null, problem: explain(error) });
    } finally {
      this.working = false;
    }
  }

  private async page(offset: number): Promise<Message[]> {
    return readMessages(
      await this.call(this.account, messagesQuery(this.jid, offset)),
      this.jid,
    );
  }

  private async readNewest(changed: readonly string[]): Promise<void> {
    const known = this.view.messages;
    const [first, chat, pins] = await Promise.all([
      this.page(0),
      this.chat(this.jid),
      this.readPins(),
    ]);
    let page: readonly Message[] = first;
    let full = page.length >= pageSize;
    let messages = full ? place(known, page, true) : null;
    // Many arrived since the last read: go on until something known.
    for (
      let count = 1;
      known.length && full && !messages && count < pageLimit;
      count++
    ) {
      // Others can arrive between two reads, so each page goes a little over the last.
      const next = await this.page(count * (pageSize - overlap));
      const longer = place(page, next);
      // Nobody knows what is between the two: start over, as in a chat just opened.
      if (!longer) break;
      page = longer;
      full = next.length >= pageSize;
      messages = place(known, page, true);
    }
    messages ??= reuse(known, page);
    // What is on screen can also have changed: ticks, reactions, deletions.
    for (const wanted of new Set([this.place?.key, ...changed])) {
      const index = messages.findIndex(({ key }) => key === wanted);
      if (index < pageSize / 2) continue;
      const around = await this.page(index - pageSize / 2);
      messages = place(messages, around) ?? messages;
    }
    // Before what is on screen, where something can be done to it.
    if (chat)
      this.people.reach(
        [this.jid, ...joinedOf(chat)],
        await throughOf(this.chat, this.jid, chat),
      );
    this.pins = pins;
    this.show({
      messages,
      pinned: this.pinnedNow(),
      // Even when the oldest was known: a history sync can add others before it.
      hasOlder: full,
      chat: chat && {
        name: string(chat.name),
        archived: chat.archived === true,
        unread: chat.unread === true,
        joined: joinedOf(chat),
      },
    });
  }

  private readonly chat = async (jid: string): Promise<Fields | null> =>
    fields(await this.call(this.account, { command: 'chat', jid }));

  private async readPins(): Promise<readonly Pin[]> {
    try {
      const answer = await this.call(this.account, {
        command: 'pinned-messages',
        jid: this.jid,
      });
      const ends = rows(answer).map(({ pinned }) =>
        number(fields(pinned)?.until),
      );
      return readMessages(answer, this.jid).map((message, index) => ({
        message,
        until: ends[index] ?? null,
      }));
    } catch (error) {
      // A runtime from before the pins has none. Any other failure is no reason to hold the
      // messages, and the pins stay as they were.
      return string(fields(error)?.code) === 'INVALID_ARGUMENT'
        ? []
        : this.pins;
    }
  }

  /** The messages that are still pinned. Nothing reports the end of a pin, so a timer waits. */
  private pinnedNow(): readonly Message[] {
    clearTimeout(this.ending);
    const now = Date.now();
    const left = this.pins.filter(({ until }) => (until ?? Infinity) > now);
    const next = Math.min(...left.map(({ until }) => until ?? Infinity));
    if (this.open && next < Infinity)
      this.ending = setTimeout(
        () => this.show({ pinned: this.pinnedNow() }),
        Math.min(next - now, longestTimer),
      );
    return reuse(
      this.view.pinned,
      left.map(({ message }) => message),
    );
  }

  private async readOlder(): Promise<void> {
    const known = this.view.messages;
    const end = known.at(-1)?.key;
    let offset = Math.max(0, known.length - overlap);
    // Only known messages come back when many arrived meanwhile: go further.
    for (let count = 0; count < pageLimit; count++) {
      const page = await this.page(offset);
      const messages = place(this.view.messages, page);
      if (!messages) {
        // The runtime no longer has what is on screen: start over.
        this.show({ messages: [], hasOlder: false });
        this.stale = true;
        return;
      }
      const more = page.length >= pageSize;
      this.show({ messages, hasOlder: more });
      if (!more || messages.at(-1)?.key !== end) return;
      offset += pageSize - overlap;
    }
  }

  private async approach(sought: Sought): Promise<void> {
    const found = this.view.messages.find(({ id }) => id === sought.id);
    const finish = (change: Partial<HistoryView>) => {
      this.sought = null;
      this.show({ reading: null, ...change });
    };
    if (found) {
      const kind = kindOf(found);
      if (found.deletion && kind === 'hidden') return finish({ notice: gone });
      return finish(
        kind === 'hidden' || kind === 'system'
          ? {
              notice: 'A mensagem não pode ser mostrada aqui. Veja no celular.',
            }
          : { target: { key: found.key, glides: sought.glides } },
      );
    }
    if (!this.view.hasOlder) return finish({ notice: gone });
    if (sought.pages >= pageLimit)
      return finish({
        notice:
          'A mensagem é antiga demais para ser alcançada aqui. Veja no celular.',
      });
    this.show({ reading: 'message' });
    sought.pages++;
    await this.readOlder();
  }
}

/**
 * The chat open in each account, kept with its place while another account is on screen, and the
 * one open in the list of all, which lets go of none of the others. A chat open in both is one,
 * with one place: two would know different things about it.
 */
export class Histories {
  private readonly open = new Map<string, History>();
  private readonly call: Call;

  constructor(call: Call) {
    this.call = call;
  }

  /** Another chat is another history: what the last one loaded is let go. */
  of(people: People, account: string, jid: string, inAll = false): History {
    const history =
      [...this.open.values()].find((open) => open.covers(account, jid)) ??
      new History(this.call, people, account, jid);
    this.open.set(inAll ? 'all' : account, history);
    return history;
  }
}
