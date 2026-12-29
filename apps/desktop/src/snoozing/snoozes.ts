import type { Doing } from '../actions/doing.ts';
import type { BridgeEvent, Snooze } from '../bridge.ts';
import { record } from '../json.ts';
import type { ChatRow } from '../list/rows.ts';
import { backAt } from './times.ts';

type Ask = (
  account: string,
  jids: readonly string[],
  until: Pick<Snooze, 'until' | 'incoming' | 'activity'> | null,
) => Promise<Snooze[]>;
type Chat = Pick<ChatRow, 'jids' | 'latestIncoming' | 'archived' | 'timestamp'>;

/** What the list of one account asks. */
export type Away = {
  /** When the chat comes back, or null when it is not away. */
  until: (chat: Chat) => number | null;
  /** An activity, in seconds, that no chat which is away is older than. */
  oldest: () => number;
  subscribe: (listener: () => void) => () => void;
};

/** A timer does not count while the computer sleeps, nor see its clock change. */
const checkMs = 60_000;

/**
 * The chats snoozed in this app, of every account. The Rust side keeps them: here is what they
 * mean for the list, and what it answers is what is.
 */
export class Snoozes {
  private snoozes: readonly Snooze[] = [];
  /** How many were away when the listeners last heard. */
  private told = 0;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly ask: Ask;

  constructor(ask: Ask) {
    this.ask = ask;
  }

  readonly receive = (event: BridgeEvent): void => {
    if (event.type === 'accounts') this.show(event.snoozed);
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Any message that comes brings the chat back, and an archived one is not in the list. */
  until(account: string, chat: Chat): number | null {
    if (chat.archived === true) return null;
    const now = Date.now();
    const found = this.snoozes.find(
      (snooze) =>
        snooze.account === account &&
        snooze.until > now &&
        snooze.incoming === chat.latestIncoming &&
        snooze.jids.some((jid) => chat.jids.includes(jid)),
    );
    return found?.until ?? null;
  }

  of(account: string): Away {
    return {
      until: (chat) => this.until(account, chat),
      oldest: () =>
        Math.min(
          ...this.snoozes
            .filter((one) => one.account === account && one.until > Date.now())
            .map(({ activity }) => activity ?? 0),
        ),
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
    const before = this.until(account, chat);
    if (await this.keep(account, chat, until, doing))
      doing.confirm(
        until === null
          ? 'Conversa de volta'
          : `Adiada: ${backAt(new Date(until), new Date())}`,
        () => void this.keep(account, chat, before, doing),
      );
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
      const why = record(error)?.message;
      doing.warn(
        `Não deu para ${until === null ? 'trazer de volta' : 'adiar'}: ${typeof why === 'string' ? why : 'tente de novo.'}`,
      );
      return false;
    }
  }

  private show(snoozes: readonly Snooze[]): void {
    this.snoozes = snoozes;
    this.tell();
  }

  private tell(): void {
    this.told = this.away.length;
    for (const listener of this.listeners) listener();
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
