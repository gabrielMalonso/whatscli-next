import { isOn } from '../accounts.ts';
import type { Accounts, AccountView } from '../accounts.ts';
import { isChange } from '../bridge.ts';
import type { BridgeEvent, Call } from '../bridge.ts';
import type { Everyone } from '../conversation/people.ts';
import type { Preferences } from '../settings/preferences.ts';
import { askMs, Desk } from './desk.ts';
import { dayOf, isIn, newest, tally } from './fields.ts';
import type { Field, Filter, Hour, Reason, Tally } from './fields.ts';
import type { Act } from './journal.ts';

/** Where the person is on the page, kept while they are in a conversation opened from it. */
export type Place = {
  filter: Filter;
  hour: Hour | null;
  /** The fields that show all of their messages. */
  unfolded: ReadonlySet<string>;
  /** How many rows are there, those near the screen, and the heights of the others. */
  reach: number;
  near: ReadonlySet<string>;
  heights: Map<string, number>;
  /** The first row on screen and where it stands, or null at the top. */
  anchor: Anchor | null;
  /**
   * The fields that stood first when the person went down the page, or null at the top. While they
   * read there, no field goes from one place to the other.
   */
  onTop: ReadonlySet<string> | null;
  /** Where the person was before they chose an hour. */
  before: Pick<Place, 'anchor' | 'reach' | 'onTop'> | null;
  /** The field that a conversation was opened from. It stays where it was until another is. */
  opened: { key: string; onTop: boolean } | null;
};
export type Anchor = { key: string; top: number };
export const rowsAtOnce = 40;
/** As many as `preferences.rs` takes. */
const mostSeen = 100;
const start = (): Place => ({
  filter: 'all',
  hour: null,
  unfolded: new Set(),
  reach: rowsAtOnce,
  near: new Set(),
  heights: new Map(),
  anchor: null,
  onTop: null,
  before: null,
  opened: null,
});

/**
 * What agents did in every account, for one page and for the mark that calls the person to it.
 * With the page closed it reads only what the mark needs.
 */
export class Agents {
  place: Place = start();

  private readonly desks = new Map<string, Desk>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private told = false;
  /** The sends not confirmed that the person went to see, by their keys. */
  private readonly seen = new Set<string>();
  /** The same by the IDs of the messages, kept for the next time that the app opens. */
  private preferences: Pick<Preferences, 'snapshot' | 'set'> | null = null;
  private readonly call: Call;
  private readonly everyone: Everyone;
  private readonly accounts: Accounts;
  private tallied: {
    of: readonly (readonly Act[])[];
    days: Map<number, Tally>;
  } = { of: [], days: new Map() };

  constructor(call: Call, everyone: Everyone, accounts: Accounts) {
    this.call = call;
    this.everyone = everyone;
    this.accounts = accounts;
    accounts.subscribe(() => this.follow());
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  /** A number that grows with each change. */
  readonly snapshot = (): number => this.version;
  /** Whether something of any account needs the person. */
  readonly needsYou = (): boolean =>
    [...this.desks.values()].some((desk) => desk.needsYou(this.isSeen));

  private readonly isSeen = ({ key, messageId }: Act): boolean =>
    this.seen.has(key) ||
    (messageId !== null &&
      !!this.preferences &&
      Object.hasOwn(this.preferences.snapshot().agentsSeen, messageId));

  /** What was seen before the app was closed. */
  remember(preferences: Pick<Preferences, 'snapshot' | 'set'>): void {
    this.preferences = preferences;
    this.changed();
  }

  /** Never the key, where an agent can write a name. What no longer asks for anyone is let go. */
  private keepSeen(acts: readonly Act[]): void {
    const { preferences } = this;
    if (!preferences || !acts.length) return;
    const since = Date.now() - askMs;
    void preferences.set({
      agentsSeen: Object.fromEntries(
        [
          ...Object.entries(preferences.snapshot().agentsSeen),
          ...acts.flatMap(({ messageId, at }): [string, number][] =>
            messageId ? [[messageId, at]] : [],
          ),
        ]
          .filter(([, at]) => at >= since)
          .sort(([, one], [, other]) => other - one)
          .slice(0, mostSeen),
      ),
    });
  }

  /** Many answers come together, and are drawn once. */
  private readonly changed = (): void => {
    if (this.told) return;
    this.told = true;
    queueMicrotask(() => {
      this.told = false;
      this.version++;
      for (const listener of this.listeners) listener();
    });
  };

  readonly receive = (event: BridgeEvent): void => {
    if (isChange(event)) this.desks.get(event.account)?.change();
  };

  /** One for each account that is on, from its first count of unread chats: the list comes first. */
  private follow(): void {
    const views = this.accounts.snapshot().filter(isOn);
    for (const [account, desk] of this.desks)
      if (!views.some((view) => view.account === account)) {
        desk.stop();
        this.desks.delete(account);
        this.changed();
      }
    for (const { account, unread } of views) {
      let desk = this.desks.get(account);
      if (!desk && unread) {
        desk = new Desk(this.call, this.everyone.of(account), this.changed);
        this.desks.set(account, desk);
        desk.people.start();
      }
      desk?.hear(this.accounts.chatsUnread(account));
    }
  }

  of(account: string): Desk | undefined {
    return this.desks.get(account);
  }

  keep(place: Partial<Place>): void {
    this.place = { ...this.place, ...place };
  }

  /** The person is no longer here, nor in a conversation opened from here. */
  readonly close = (): void => {
    this.place = start();
    for (const desk of this.desks.values()) desk.forget();
  };

  /** The person goes to a conversation from here, and what was not confirmed in it is seen. */
  leaveFor(field: Field, onTop: boolean): void {
    this.keep({ opened: { key: field.key, onTop } });
    const desk = this.desks.get(field.account);
    const acts = field.messages.filter(
      (act) => !this.isSeen(act) && desk?.isInDoubt(act),
    );
    for (const { key } of acts) this.seen.add(key);
    this.keepSeen(acts);
    this.changed();
  }

  /** What is on screen, or near it. Null when it is not the page. */
  show(fields: readonly Field[] | null): void {
    for (const [account, desk] of this.desks)
      desk.show(
        fields &&
          fields.flatMap((field) =>
            field.account === account ? field.acts : [],
          ),
      );
  }

  /** The fields of every account, the newest first, or only what was done in one hour. */
  fields(hour: Hour | null): Field[] {
    return [...this.desks.values()]
      .flatMap((desk) =>
        hour
          ? desk.group(desk.acts.filter(({ at }) => isIn(hour, at)))
          : desk.fields,
      )
      .sort(newest);
  }

  /** Why each field needs the person. */
  needs(): Map<string, readonly Reason[]> {
    return new Map(
      [...this.desks.values()].flatMap((desk) => [...desk.needs(this.isSeen)]),
    );
  }

  get days(): ReadonlyMap<number, Tally> {
    const of = [...this.desks.values()].map(({ acts }) => acts);
    const { tallied } = this;
    if (
      of.length !== tallied.of.length ||
      of.some((acts, index) => acts !== tallied.of[index])
    ) {
      this.tallied = { of, days: new Map() };
      for (const acts of of) tally(acts, this.tallied.days);
    }
    return this.tallied.days;
  }

  /** Whether an account can still have more of that day, or of any before it. */
  isPartial(day: number): boolean {
    return [...this.desks.values()].some(
      ({ acts, people }) =>
        !people.agentsKnown && (!acts[0] || dayOf(acts[0].at) >= day),
    );
  }
}

/** Why an account shows nothing here, or nothing new, or null. */
export function missing(
  view: AccountView,
  desk: Desk | undefined,
): 'reading' | 'old' | 'failed' | null {
  if (view.status !== 'connected') return null;
  if (!desk) return 'reading';
  const { people } = desk;
  if (people.journalProblem) return people.journalProblem;
  return people.agentsKnown ? null : 'reading';
}
