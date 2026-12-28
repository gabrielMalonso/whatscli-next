import { setOpenChat } from './bridge.ts';
import type { Accounts } from './accounts.ts';
import type { Lists } from './list/model.ts';

export type Choice = {
  /** Null until one is chosen: then the first is on screen. */
  account: string | null;
  /** One more for each notification clicked, which shows its chat in place of the list. */
  clicks: number;
  /** The chat came from a notification, and no account was chosen since. */
  clicked: boolean;
};

/** Which account is on screen: the one chosen there, or that of a clicked notification. */
export class Choices {
  private choice: Choice = { account: null, clicks: 0, clicked: false };
  private readonly listeners = new Set<() => void>();
  private readonly accounts: Pick<Accounts, 'snapshot'>;
  private readonly lists: Pick<Lists, 'of'>;

  constructor(accounts: Pick<Accounts, 'snapshot'>, lists: Pick<Lists, 'of'>) {
    this.accounts = accounts;
    this.lists = lists;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): Choice => this.choice;

  private set(choice: Partial<Choice>): void {
    this.choice = { ...this.choice, ...choice };
    for (const listener of this.listeners) listener();
  }

  readonly choose = (account: string): void =>
    this.set({ account, clicked: false });

  /** A notification can be older than the accounts file. */
  readonly open = (account: string, jid: string): void => {
    if (!this.accounts.snapshot().some((view) => view.account === account))
      return;
    this.lists.of(account).openChat(jid);
    this.set({ account, clicks: this.choice.clicks + 1, clicked: true });
  };
}

type OpenChat = [account: string, jid: string] | null;

/**
 * Tells which chat is on screen, once per change: leaving one and entering another happen
 * together, and only the last counts.
 */
export function watcher(
  tell: (open: OpenChat) => void,
): (account: string, jid: string) => () => void {
  let open: OpenChat = null;
  let waiting = false;
  const set = (next: OpenChat) => {
    open = next;
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => {
      waiting = false;
      tell(open);
    });
  };
  return (account, jid) => {
    const own: OpenChat = [account, jid];
    set(own);
    return () => {
      if (open === own) set(null);
    };
  };
}

/** The chat is on screen until the returned function runs. */
export const watch = watcher((open) => void setOpenChat(open));
