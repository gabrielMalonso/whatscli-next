import type { Doing } from '../actions/doing.ts';
import type { BridgeEvent, Snooze } from '../bridge.ts';
import type { ChatRow } from '../list/rows.ts';
import { Listeners } from '../listeners.ts';
import { failureOf } from '../media/files.ts';
import type { Preferences } from '../settings/preferences.ts';
import { backAt } from './times.ts';

type Ask = (
  account: string,
  jids: readonly string[],
  until: Pick<Snooze, 'until' | 'incoming' | 'activity'> | null,
) => Promise<Snooze[]>;
type Chat = Pick<
  ChatRow,
  'jids' | 'latestIncoming' | 'archived' | 'timestamp'
> &
  Partial<Pick<ChatRow, 'title'>>;

/** What the list of one account asks. */
export type Away = {
  /** When the chat comes back, or null when it is not away. */
  until: (chat: Chat) => number | null;
  /** When its time came, or null when it did not or the chat was opened since. */
  back: (chat: Chat) => number | null;
  /** The person opens a chat. */
  open: (jids: readonly string[]) => void;
  /** An activity, in seconds, that no chat which is away or came back is older than. */
  oldest: () => number;
  /** Whether they show below their heading. */
  unfolded: () => boolean;
  subscribe: (listener: () => void) => () => void;
};

const isOf = (one: Snooze, account: string, jids: readonly string[]): boolean =>
  one.account === account && one.jids.some((jid) => jids.includes(jid));

/** Those that are away, each once, and when each comes back, the first one first. */
export function awayIn(
  rows: readonly ChatRow[],
  away: Away | undefined,
): { chat: ChatRow; until: number }[] {
  const seen = new Set<string>();
  return rows
    .flatMap((chat) => {
      const until = away?.until(chat) ?? null;
      if (until === null || chat.jids.some((jid) => seen.has(jid))) return [];
      for (const jid of chat.jids) seen.add(jid);
      return [{ chat, until }];
    })
    .sort((one, other) => one.until - other.until);
}

/** A timer does not count while the computer sleeps, nor see its clock change. */
const checkMs = 60_000;

/**
 * The chats snoozed in this app, of every account. The Rust side keeps them: here is what they
 * mean for the list, and what it answers is what is.
 */
export class Snoozes extends Listeners {
  private snoozes: readonly Snooze[] = [];
  /** How many were away when the listeners last heard. */
  private told = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether they show below their heading, in every list. */
  private unfolded = false;
  private preferences: Pick<Preferences, 'set'> | null = null;
  private readonly ask: Ask;

  constructor(ask: Ask) {
    super();
    this.ask = ask;
  }

  readonly receive = (event: BridgeEvent): void => {
    if (event.type === 'accounts') this.show(event.snoozed);
  };

  /** As the person left them before the app was closed. */
  remember(preferences: Pick<Preferences, 'snapshot' | 'set'>): void {
    this.preferences = preferences;
    this.unfolded = preferences.snapshot().awayOpen;
    this.tell();
  }

  /** Shows them, or only how many. Not kept, it is so until the app ends. */
  unfold(open: boolean): void {
    this.unfolded = open;
    void this.preferences?.set({ awayOpen: open });
    this.tell();
  }

  /** Any message that comes brings the chat back, and an archived one is not in the list. */
  until(account: string, chat: Chat): number | null {
    const until = this.timeOf(account, chat);
    return until !== null && until > Date.now() ? until : null;
  }

  /** Its time came and it was not opened since, so it stands where it is seen. */
  back(account: string, chat: Chat): number | null {
    const until = this.timeOf(account, chat);
    return until !== null && until <= Date.now() ? until : null;
  }

  private timeOf(account: string, chat: Chat): number | null {
    if (chat.archived === true) return null;
    const times = this.snoozes.flatMap((one) =>
      isOf(one, account, chat.jids) && one.incoming === chat.latestIncoming
        ? [one.until]
        : [],
    );
    // Two addresses can have one each, from before they were known to be of one person.
    return times.length ? Math.max(...times) : null;
  }

  /** One that came back goes to its own place. Not kept, it is back again the next time. */
  private open(account: string, jids: readonly string[]): void {
    const now = Date.now();
    const isBack = (one: Snooze) =>
      isOf(one, account, jids) && one.until <= now;
    const opened = this.snoozes.filter(isBack);
    if (!opened.length) return;
    this.show(this.snoozes.filter((one) => !isBack(one)));
    for (const one of opened)
      void this.ask(account, one.jids, null).catch(() => {});
  }

  of(account: string): Away {
    return {
      until: (chat) => this.until(account, chat),
      back: (chat) => this.back(account, chat),
      open: (jids) => this.open(account, jids),
      oldest: () =>
        Math.min(
          ...this.snoozes
            .filter((one) => one.account === account)
            .map(({ activity }) => activity ?? 0),
        ),
      unfolded: () => this.unfolded,
      subscribe: this.subscribe,
    };
  }

  /** Takes a chat out of the list until then, or brings it back with null. It can be undone. */
  async set(
    account: string,
    chat: Chat,
    until: number | null,
    doing: Doing,
  ): Promise<void> {
    const before = this.timeOf(account, chat);
    if (await this.keep(account, chat, until, doing)) {
      doing.outdate(
        ({ what, ids }) =>
          what === 'snoozed' && ids.some((jid) => chat.jids.includes(jid)),
      );
      doing.confirm(
        until === null
          ? 'Conversa de volta'
          : `Adiada: ${backAt(new Date(until), new Date())}`,
        {
          undo: () => void this.keep(account, chat, before, doing),
          name: chat.title,
          about: {
            what: 'snoozed',
            ids: chat.jids,
            incoming: chat.latestIncoming,
          },
        },
      );
    }
  }

  private async keep(
    account: string,
    { jids, latestIncoming, timestamp }: Chat,
    until: number | null,
    doing: Doing,
  ): Promise<boolean> {
    try {
      this.show(
        await this.ask(
          account,
          jids,
          until === null
            ? null
            : { until, incoming: latestIncoming ?? null, activity: timestamp },
        ),
      );
      return true;
    } catch (error) {
      doing.fail(
        `Não deu para ${until === null ? 'trazer de volta' : 'adiar'}: ${failureOf(error).reason || 'tente de novo.'}`,
      );
      return false;
    }
  }

  private show(snoozes: readonly Snooze[]): void {
    this.snoozes = snoozes;
    this.tell();
  }

  protected override tell(): void {
    this.told = this.away.length;
    super.tell();
    this.wait();
  }

  private get away(): number[] {
    const now = Date.now();
    return this.snoozes.flatMap(({ until }) =>
      until > now ? [until - now] : [],
    );
  }

  private wait(): void {
    clearTimeout(this.timer);
    const { away } = this;
    if (away.length !== this.told) return this.tell();
    if (away.length)
      this.timer = setTimeout(() => this.wait(), Math.min(checkMs, ...away));
  }
}
