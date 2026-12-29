import type { AccountState, BridgeEvent, Call } from './bridge.ts';
import { formatPhone } from './list/text.ts';
import { countUnread, unreadIn, unreadInWords, unreadQuery } from './unread.ts';
import type { Unread } from './unread.ts';

/** What the interface shows of an account. `unread` is null while it is not known. */
export type AccountView = AccountState & { unread: Unread | null };

/** Its name, and its number too when another account has the same one. */
export const nameIn = (
  views: readonly AccountView[],
  { account, name }: AccountView,
): string =>
  views.some((view) => view.account !== account && view.name === name)
    ? `${name} (${formatPhone(`+${account}`)})`
    : name;

/** What the button of all accounts says: how many are unread, and which accounts that misses. */
export function allInWords(views: readonly AccountView[]): string {
  const unread = unreadIn(views);
  const names = (which: (view: AccountView) => boolean) =>
    views
      .filter(which)
      .map((view) => nameIn(views, view))
      .join(', ');
  const uncounted = names(({ unread }) => !unread);
  const late = names(({ unread, online }) => !!unread && !online);
  return [
    'Todas as contas',
    unread.count > 0 && unreadInWords(unread),
    uncounted && `sem contar ${uncounted}`,
    late && `talvez faltem novas de ${late}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * Every account and its unread count, kept apart by account. It reads again only when the
 * bridge says that account changed: no timers.
 */
export class Accounts {
  private views: readonly AccountView[] = [];
  private readonly listeners = new Set<() => void>();
  /** Accounts being read, and whether they changed again meanwhile. */
  private readonly reading = new Map<string, boolean>();
  private readonly call: Call;

  constructor(call: Call) {
    this.call = call;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The same array until something changes. */
  readonly snapshot = (): readonly AccountView[] => this.views;

  readonly receive = (event: BridgeEvent): void => {
    if (event.type === 'accounts') {
      this.show(event.accounts.map((state) => ({ ...state, unread: null })));
      for (const { account } of event.accounts) this.read(account);
    } else if (event.type === 'state') {
      const { type: _, ...state } = event;
      const before = this.find(state.account);
      const connected = state.status === 'connected';
      this.update(
        state.account,
        connected ? state : { ...state, unread: null },
      );
      if (before?.status !== 'connected') this.read(state.account);
    } else this.read(event.account);
  };

  private find(account: string): AccountView | undefined {
    return this.views.find((view) => view.account === account);
  }

  private update(account: string, change: Partial<AccountView>): void {
    this.show(
      this.views.map((view) =>
        view.account === account ? { ...view, ...change } : view,
      ),
    );
  }

  private show(views: readonly AccountView[]): void {
    this.views = views;
    for (const listener of this.listeners) listener();
  }

  private read(account: string): void {
    if (this.find(account)?.status !== 'connected') return;
    if (this.reading.has(account)) {
      this.reading.set(account, true);
      return;
    }
    this.reading.set(account, false);
    void this.call(account, unreadQuery)
      .then(countUnread, () => null)
      .then((unread) => {
        const again = this.reading.get(account);
        this.reading.delete(account);
        // An answer from before a disconnection says nothing about now.
        if (this.find(account)?.status !== 'connected') return;
        this.update(account, { unread });
        if (again) this.read(account);
      });
  }
}
