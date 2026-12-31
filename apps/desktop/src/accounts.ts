import type { AccountState, BridgeEvent, Call } from './bridge.ts';
import { record } from './json.ts';
import { History } from './list/arriving.ts';
import type { Arriving } from './list/arriving.ts';
import { Pendings } from './list/pending.ts';
import { formatPhone } from './list/text.ts';
import type { ChatRow } from './list/rows.ts';
import { Listeners } from './listeners.ts';
import { unreadChats, unreadIn, unreadInWords, unreadQuery } from './unread.ts';
import type { Unread } from './unread.ts';
import type { Snoozes } from './snoozing/snoozes.ts';

/** What the interface shows of an account. `unread` is null while it is not known. */
export type AccountView = AccountState & {
  unread: Unread | null;
  /** The setting of its privacy, or null when the runtime did not see it or is older. */
  readReceipts: boolean | null;
  /** Its history that is still coming, or null when none is. */
  arriving: Arriving | null;
};

function readReceiptsIn(status: unknown): boolean | null {
  const known = record(status)?.readReceipts;
  return typeof known === 'boolean' ? known : null;
}

/** Nothing was asked of its runtime yet. */
const unknown = { unread: null, readReceipts: null, arriving: null };
const none: readonly ChatRow[] = [];

/** One that the person turned off stays in the bar, and in nothing else. */
export const isOn = ({ status }: AccountView): boolean => status !== 'inactive';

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
export class Accounts extends Listeners {
  private views: readonly AccountView[] = [];
  /** Accounts being read, and whether they changed again meanwhile. */
  private readonly reading = new Map<string, boolean>();
  private readonly call: Call;
  /** The unread chats of each account as last read, and the turn at which they were asked for. */
  private readonly unread = new Map<string, { data: unknown; turn: number }>();
  /** The chats that each count is of. */
  private readonly chats = new Map<string, readonly ChatRow[]>();
  private readonly histories = new Map<string, History>();
  /** The person took one out since the app opened. */
  removed = false;
  private readonly snoozes: Pick<Snoozes, 'until'> | undefined;
  private readonly pendings: Pendings;

  constructor(
    call: Call,
    snoozes?: Pick<Snoozes, 'until' | 'subscribe'>,
    pendings = new Pendings(),
  ) {
    super();
    this.call = call;
    this.snoozes = snoozes;
    this.pendings = pendings;
    // Counted again in the same moment that the lists change.
    pendings.subscribe((account) => {
      const before = this.find(account)?.unread;
      if (!before) return;
      const unread = this.count(account);
      if (unread?.count !== before.count) this.update(account, { unread });
    });
    // One that is away does not count, and no account changed.
    snoozes?.subscribe(() => {
      for (const { account } of this.views) this.read(account);
    });
  }

  /** The same array until something changes. */
  readonly snapshot = (): readonly AccountView[] => this.views;

  readonly receive = (event: BridgeEvent): void => {
    if (event.type === 'accounts') {
      this.show(event.accounts.map((state) => ({ ...state, ...unknown })));
      for (const state of event.accounts) this.follow(state, false);
      for (const { account } of event.accounts) this.read(account);
    } else if (event.type === 'state') {
      const { type: _, ...state } = event;
      const before = this.find(state.account);
      const connected = state.status === 'connected';
      if (before)
        this.update(
          state.account,
          connected ? state : { ...state, unread: null },
        );
      // The person has just added it.
      else this.show([...this.views, { ...state, ...unknown }]);
      if (!before || (state.online && !before.online))
        this.follow(state, !before);
      if (before?.status !== 'connected') this.read(state.account);
    } else this.read(event.account);
  };

  /** The person took it out of the app. */
  readonly remove = (account: string): void => {
    this.removed = true;
    this.histories.delete(account);
    this.show(this.views.filter((view) => view.account !== account));
  };

  /** Only the app itself links accounts whose history comes while it is open. */
  private follow({ account, addedHere }: AccountState, isNew: boolean): void {
    if (!addedHere) return;
    const history = this.histories.get(account);
    if (history) history.reached(Date.now());
    else this.histories.set(account, new History(Date.now(), isNew));
  }

  /** Puts them in this order. One that it does not name goes after the others. */
  readonly arrange = (accounts: readonly string[]): void => {
    const place = ({ account }: AccountView) => {
      const index = accounts.indexOf(account);
      return index < 0 ? accounts.length : index;
    };
    this.show(this.views.toSorted((one, other) => place(one) - place(other)));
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
    this.tell();
  }

  /** The unread chats as last read, the newest first. The same array until they are read again. */
  chatsUnread(account: string): readonly ChatRow[] {
    return this.chats.get(account) ?? none;
  }

  private count(account: string): Unread | null {
    const read = this.unread.get(account);
    const found =
      read &&
      unreadChats(
        read.data,
        (chat) => (this.snoozes?.until(account, chat) ?? null) !== null,
        this.pendings.of(account),
        read.turn,
      );
    this.chats.set(account, found?.chats ?? none);
    return found ? { count: found.chats.length, more: found.more } : null;
  }

  private read(account: string): void {
    if (this.find(account)?.status !== 'connected') return;
    if (this.reading.has(account)) {
      this.reading.set(account, true);
      return;
    }
    this.reading.set(account, false);
    const tell = (change: Partial<AccountView>) => {
      // An answer from before a disconnection says nothing about now.
      if (this.find(account)?.status === 'connected')
        this.update(account, change);
    };
    const { turn } = this.pendings.of(account);
    const history = this.histories.get(account);
    void Promise.all([
      this.call(account, unreadQuery).then(
        (data) => {
          this.unread.set(account, { data, turn });
          tell({ unread: this.count(account) });
        },
        () => tell({ unread: null }),
      ),
      this.call(account, { command: 'status' }).then(
        (status) => tell({ readReceipts: readReceiptsIn(status) }),
        // What was known stays: a read must not show by mistake.
        () => {},
      ),
      history?.isOpen(Date.now()) &&
        history.read(account, this.call, Date.now).then(
          (arriving) => tell({ arriving }),
          () => {},
        ),
    ]).then(() => {
      const again = this.reading.get(account);
      this.reading.delete(account);
      if (again) this.read(account);
    });
  }
}
