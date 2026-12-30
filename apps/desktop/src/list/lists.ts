import { isChange } from '../bridge.ts';
import type { BridgeEvent, Call, ReadCommand } from '../bridge.ts';
import type { Everyone } from '../conversation/people.ts';
import { AllChats } from './all.ts';
import { EveryChat } from './every.ts';
import { ListModel } from './model.ts';
import type { Snoozes } from '../snoozing/snoozes.ts';
import { Pendings } from './pending.ts';
import { Unsent } from './unsent.ts';
import type { Source } from './unsent.ts';

/** The same in any order: the list stays as it is when the person arranges the accounts. */
const namesOf = (accounts: readonly string[]): string =>
  accounts.toSorted().join(' ');

/** One list per account, so each keeps its filter, chosen chat and place. */
export class Lists {
  private readonly models = new Map<string, ListModel>();
  /** The one list of all of them, for the accounts there are. */
  private mixed: { accounts: string; list: AllChats } | null = null;
  /** What the search window reads from, by its accounts. */
  private readonly finders = new Map<string, AllChats>();
  /** Every chat of each account, which all its lists share. */
  private readonly every = new Map<string, EveryChat>();
  private readonly call: Call;
  private readonly everyone: Everyone;

  private readonly snoozes: Pick<Snoozes, 'of'> | undefined;
  private readonly pendings: Pendings;
  private readonly sources: (account: string) => readonly Source[];
  private readonly unsent = new Map<string, Unsent>();

  constructor(
    call: Call,
    everyone: Everyone,
    snoozes?: Pick<Snoozes, 'of'>,
    pendings = new Pendings(),
    sources: (account: string) => readonly Source[] = () => [],
  ) {
    this.sources = sources;
    this.snoozes = snoozes;
    this.pendings = pendings;
    this.call = call;
    this.everyone = everyone;
  }

  of(account: string): ListModel {
    let model = this.models.get(account);
    if (!model) {
      model = this.create(account);
      this.models.set(account, model);
    }
    return model;
  }

  /** `whole` shows the chats that are away too, as the person left them. */
  private create(account: string, whole = true): ListModel {
    const call = (command: ReadCommand) => this.call(account, command);
    const pending = this.pendings.of(account);
    let every = this.every.get(account);
    if (!every) {
      every = new EveryChat(call, pending);
      this.every.set(account, every);
    }
    let unsent = this.unsent.get(account);
    if (!unsent) {
      unsent = new Unsent(this.sources(account));
      this.unsent.set(account, unsent);
    }
    const away = this.snoozes?.of(account);
    return new ListModel(
      call,
      this.everyone.of(account),
      undefined,
      away && !whole ? { ...away, unfolded: () => false } : away,
      pending,
      every,
      unsent,
    );
  }

  private together(accounts: readonly string[], whole = true): AllChats {
    return new AllChats(
      new Map(
        accounts.map((account) => [account, this.create(account, whole)]),
      ),
    );
  }

  /** It has lists of its own, so a filter or search there changes nothing in each account. */
  all(accounts: readonly string[]): AllChats {
    const names = namesOf(accounts);
    if (this.mixed?.accounts !== names)
      this.mixed = { accounts: names, list: this.together(accounts) };
    return this.mixed.list;
  }

  /** For the search window, also of one account alone: the list behind it keeps its own search. */
  finder(accounts: readonly string[]): AllChats {
    const names = namesOf(accounts);
    let finder = this.finders.get(names);
    if (!finder) {
      finder = this.together(accounts, false);
      this.finders.set(names, finder);
    }
    return finder;
  }

  readonly receive = (event: BridgeEvent): void => {
    // One that is removed is turned off first.
    if (event.type === 'state' && event.status === 'inactive')
      this.every.get(event.account)?.drop();
    // The list can stay on screen while its account is down, and missed what changed.
    if (!isChange(event)) return;
    this.every.get(event.account)?.touch();
    this.models.get(event.account)?.change();
    this.mixed?.list.of(event.account)?.change();
    for (const finder of this.finders.values())
      finder.of(event.account)?.change();
  };
}
