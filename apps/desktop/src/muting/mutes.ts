import type { BridgeEvent, Lasts, Mute } from '../bridge.ts';
import type { Doing } from '../actions/doing.ts';
import { record } from '../json.ts';

type Ask = (
  account: string,
  jids: readonly string[],
  lasts: Lasts | null,
) => Promise<Mute[]>;

/**
 * The chats muted in this app, of every account. The Rust side keeps them and decides what
 * notifies: here they are only shown, and what it answers is what is.
 */
export class Mutes {
  private mutes: readonly Mute[] = [];
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly ask: Ask;

  constructor(ask: Ask) {
    this.ask = ask;
  }

  readonly receive = (event: BridgeEvent): void => {
    if (event.type === 'accounts') this.show(event.muted);
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Those that still last. */
  readonly snapshot = (): readonly Mute[] => this.mutes;

  has(account: string, jids: readonly string[]): boolean {
    return this.mutes.some(
      (mute) =>
        mute.account === account &&
        (mute.until === null || mute.until > Date.now()) &&
        mute.jids.some((jid) => jids.includes(jid)),
    );
  }

  /** With null, it notifies again. */
  async set(
    account: string,
    jids: readonly string[],
    lasts: Lasts | null,
    doing: Pick<Doing, 'confirm' | 'warn'>,
  ): Promise<void> {
    try {
      this.show(await this.ask(account, jids, lasts));
      doing.confirm(
        lasts ? 'Notificações silenciadas' : 'Som das notificações reativado',
      );
    } catch (error) {
      const why = record(error)?.message;
      doing.warn(
        `Não deu para ${lasts ? 'silenciar' : 'reativar o som'}: ${typeof why === 'string' ? why : 'tente de novo.'}`,
      );
    }
  }

  private show(mutes: readonly Mute[]): void {
    clearTimeout(this.timer);
    const now = Date.now();
    this.mutes = mutes.filter(({ until }) => until === null || until > now);
    const ends = this.mutes.flatMap(({ until }) =>
      until === null ? [] : [until - now],
    );
    // The longest is a week, which a timer can count.
    if (ends.length)
      this.timer = setTimeout(() => this.show(this.mutes), Math.min(...ends));
    for (const listener of this.listeners) listener();
  }
}
