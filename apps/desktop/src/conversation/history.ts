import type { Call } from '../bridge.ts';
import { record as fields } from '../json.ts';
import {
  joinedOf,
  number,
  reasonOf,
  text as string,
  throughOf,
} from '../list/rows.ts';
import { Listeners } from '../listeners.ts';
import { Calls, callsAmong, callsQuery } from './calls.ts';
import {
  kindOf,
  messagesQuery,
  pageSize,
  place,
  readMessages,
  reuse,
  rows,
} from './message.ts';
import type { ChatCall, Fields, Message, Quote } from './message.ts';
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
  /** How the row of a day comes to its place, and lights. Without it, the row does, in the middle. */
  readonly land?: (row: Element, area: HTMLElement, onTop: HTMLElement) => void;
};
/**
 * A step on the way to a target, null when there is none. Undefined is that another step comes, after
 * what changed meanwhile was read, or that this one no longer matters.
 */
type Way = () => Promise<Target | null | undefined>;
type Messages = readonly Message[];
/** As the view says whether there are more there. */
export type Side = 'hasOlder' | 'hasNewer';
/** Messages that do not reach the newest ones: `Past`, in the file of the calendar. */
export type Far = {
  readonly list: Messages;
  readonly hasOlder: boolean;
  more(side: Side): Promise<void>;
  reread(keys: Iterable<string | undefined>): Promise<void>;
  favored(change: (messages: Messages) => Messages): void;
  /** Asks for what is around a message in place of a page, which counts from the newest. */
  around(message: Message): Call;
  /** The newest ones changed: they can reach them now. */
  join(): void;
};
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
  /** The newest ones. The same, unless the person went to a day before all of them. */
  recent: readonly Message[];
  /** Those between `messages` and `recent` were not read. */
  hasNewer: boolean;
  /** Whether the runtime can tell the days and go to one. */
  dated: boolean;
  /** The pinned ones, also newest first. Not all need to be among `messages`. */
  pinned: readonly Message[];
  /** Those that were read, newest first. Some can be from before `messages`. */
  calls: readonly ChatCall[];
  /** Null until read; also when the runtime knows no such chat. */
  chat: Chat | null;
  /** Whether the newest messages were read at least once. */
  loaded: boolean;
  hasOlder: boolean;
  reading: Side | 'message' | null;
  /** The message to show and highlight: another object each time it is chosen. */
  target: Target | null;
  notice: string | null;
  /** Why the last read failed. Reading again is up to the person or to a change. */
  problem: string | null;
};

/**
 * The messages of one open chat. One read at a time: the newest ones after each change,
 * then older ones when asked for. It never asks for anything that marks, sends or changes.
 */
export class History extends Listeners {
  private view: HistoryView = {
    messages: [],
    recent: [],
    hasNewer: false,
    dated: false,
    pinned: [],
    calls: [],
    chat: null,
    loaded: false,
    hasOlder: false,
    reading: null,
    target: null,
    notice: null,
    problem: null,
  };
  readonly call: Call;
  private readonly people: People;
  readonly account: string;
  /** The chat asked for. The runtime answers the same under either identifier. */
  readonly jid: string;
  private pins: readonly Pin[] = [];
  private ending: ReturnType<typeof setTimeout> | undefined;
  private open = true;
  /** Who needs its messages without the chat on screen. */
  private holders = 0;
  private working = false;
  private task = Promise.resolve();
  private stale = false;
  /** From the newest one on, without a gap. On screen, while there is no `past`. */
  list: Messages = [];
  /** Whether the runtime has others before `list`. */
  hasOlder = false;
  past: Far | null = null;
  private readonly calls = new Calls((offset) =>
    this.call(this.account, callsQuery(this.jid, offset)),
  );
  /** Messages that something was done to, to be read again. */
  private readonly changed = new Set<string>();
  private sought: Way | null = null;
  /** The last choice in the list that `seek` answered. */
  private turn: number | null = null;
  /** Kept while the chat is not on screen; null at the end. */
  place: Place | null = null;

  constructor(call: Call, people: People, account: string, jid: string) {
    super();
    this.call = call;
    this.people = people;
    this.account = account;
    this.jid = jid;
  }

  readonly snapshot = (): HistoryView => this.view;

  /** Whether that chat is this one, also under the person's other identifier. */
  covers(account: string, jid: string): boolean {
    return (
      account === this.account &&
      (jid === this.jid || (this.view.chat?.joined.includes(jid) ?? false))
    );
  }

  get isOpen(): boolean {
    return this.open;
  }

  /** It can be read until the returned function runs, also when the chat is not on screen. */
  hold(): () => void {
    this.holders++;
    return () => void this.holders--;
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
  readonly favored = (sha256: string, favorite: boolean): void => {
    const change = (messages: Messages) =>
      messages.map((message) => {
        const { media } = message;
        return media?.sticker?.sha256 === sha256
          ? { ...message, media: { ...media, sticker: { sha256, favorite } } }
          : message;
      });
    this.list = change(this.list);
    this.past?.favored(change);
    this.put();
  };

  readonly ask = (side: Side): void => {
    const { view } = this;
    if (!view[side] || view.problem || view.reading) return;
    this.show({ reading: side });
    void this.work();
  };

  /** Goes that way instead of any other. Returns whether it is still wanted. */
  take(way: Way): () => boolean {
    this.sought = way;
    this.show({ target: null, notice: null, problem: null });
    void this.work();
    return () => this.sought === way;
  }

  /** Goes back to the newest messages, which were kept up to date, and gives up any other way. */
  readonly present = (): void => {
    this.past = this.sought = null;
    this.put({ reading: null });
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
    else this.start(id, true, true);
  };

  /** A quoted message is before what is on screen. Any other is looked for from the newest on. */
  private start(id: string, glides: boolean, quoted = false): void {
    let pages = 0;
    this.take(async () => {
      const { past } = this;
      const isIt = (message: Message) => message.id === id;
      const isCall = (call: ChatCall) => call.id === id;
      const far = past?.list.find(isIt);
      const found = far ?? this.list.find(isIt);
      const from = quoted && past ? past : this;
      let notice = gone;
      if (found) {
        // It shows as the call that it was made up for.
        await this.calls.reach(found.timestamp ?? 0);
        const call = this.calls.list.find(isCall);
        if (call) {
          if (!far) this.past = null;
          return { key: call.key, glides };
        }
        const kind = kindOf(found);
        if (kind !== 'hidden' && kind !== 'system') {
          if (!far) this.past = null;
          return { key: found.key, glides };
        }
        if (!found.deletion || kind !== 'hidden')
          notice = 'A mensagem não pode ser mostrada aqui. Veja no celular.';
      } else if (from.hasOlder) {
        if (pages++ < pageLimit) {
          this.show({ reading: 'message' });
          await from.more('hasOlder');
          this.put();
          return undefined;
        }
        notice =
          'A mensagem é antiga demais para ser alcançada aqui. Veja no celular.';
      }
      this.show({ notice });
      return null;
    });
  }

  /** The highlight ended, or the person closed the notice. */
  readonly landed = (): void => this.show({ target: null });
  readonly dismiss = (): void => this.show({ notice: null });

  readonly keep = (place: Place | null): void => {
    this.place = place;
  };

  show(change: Partial<HistoryView>): void {
    const changed = Object.entries(change).some(
      ([name, value]) => this.view[name as keyof HistoryView] !== value,
    );
    if (!changed) return;
    this.view = { ...this.view, ...change };
    this.tell();
  }

  /** The calls among the messages on screen, newest first. */
  callsNow(): readonly ChatCall[] {
    const { list, hasOlder } = this.past ?? this;
    return callsAmong(this.calls.list, list, hasOlder, !!this.past);
  }

  /** Reads the calls from when the messages on screen are. */
  async reachCalls(): Promise<void> {
    const { list, hasOlder } = this.past ?? this;
    await this.calls.reach(hasOlder ? (list.at(-1)?.timestamp ?? 0) : 0);
  }

  /** Whether there is a call from a second on, and before the messages on screen. */
  async beginsWithCall(from: number): Promise<boolean> {
    await this.calls.reach(from);
    const oldest = (this.past ?? this).list.at(-1)?.timestamp ?? 0;
    return this.calls.list.some(
      ({ at }) => at !== null && at >= from && at < oldest,
    );
  }

  private put(change?: Partial<HistoryView>): void {
    const { past } = this;
    const { list, hasOlder } = past ?? this;
    this.show({
      messages: list,
      recent: this.list,
      hasOlder,
      hasNewer: !!past,
      calls: this.calls.list,
      ...change,
    });
  }

  /** One at a time: what is asked for meanwhile, the one that runs does too. */
  private work(): Promise<void> {
    if (!this.working) this.task = this.run();
    return this.task;
  }

  private async run(): Promise<void> {
    this.working = true;
    try {
      while (this.open || this.holders) {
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
          const { sought } = this;
          const target = await sought();
          await this.reachCalls();
          if (target !== undefined && this.sought === sought) {
            this.sought = null;
            this.put({ target, reading: null });
          }
        } else {
          const { reading } = this.view;
          if (!reading || reading === 'message') break;
          await (this.past ?? this).more(reading);
          await this.reachCalls();
          this.put({ reading: null });
        }
      }
    } catch (error) {
      this.show({ reading: null, problem: reasonOf(error) });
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
    const known = this.list;
    const [first, chat, pins, dated] = await Promise.all([
      this.page(0),
      this.chat(this.jid),
      this.readPins(),
      this.view.dated || this.canDate(),
      this.calls.refresh(),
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
    this.list = messages;
    // Even when the oldest was known: a history sync can add others before it.
    this.hasOlder = full;
    await this.past?.reread([this.place?.key, ...changed]);
    // Before what is on screen, where something can be done to it.
    if (chat)
      this.people.reach(
        [this.jid, ...joinedOf(chat)],
        await throughOf(this.chat, this.jid, chat),
      );
    this.pins = pins;
    await this.reachCalls();
    this.put({
      dated,
      pinned: this.pinnedNow(),
      chat: chat && {
        name: string(chat.name),
        archived: chat.archived === true,
        unread: chat.unread === true,
        joined: joinedOf(chat),
      },
    });
  }

  /** Whether the runtime knows the days. One from before them refuses to say. */
  private canDate(): Promise<boolean> {
    return this.call(this.account, {
      command: 'message-days',
      jid: this.jid,
      month: '1970-01',
      timeZone: 'UTC',
    }).then(
      () => true,
      () => false,
    );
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

  /** One page before `list`, or what it takes to get one. Nothing comes after it. */
  async more(_side: Side): Promise<void> {
    const known = this.list;
    const end = known.at(-1)?.key;
    let offset = Math.max(0, known.length - overlap);
    // Only known messages come back when many arrived meanwhile: go further.
    for (let count = 0; count < pageLimit; count++) {
      const page = await this.page(offset);
      const messages = place(this.list, page);
      if (!messages) {
        // The runtime no longer has what is on screen: start over.
        this.list = [];
        this.hasOlder = false;
        this.put();
        this.stale = true;
        return;
      }
      const more = page.length >= pageSize;
      this.list = messages;
      this.hasOlder = more;
      this.past?.join();
      this.put();
      if (!more || messages.at(-1)?.key !== end) return;
      offset += pageSize - overlap;
    }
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
