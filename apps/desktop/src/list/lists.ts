import { isChange } from '../bridge.ts';
import type { BridgeEvent, Call } from '../bridge.ts';
import type { Everyone } from '../conversation/people.ts';
import { AllChats } from './all.ts';
import { ListModel } from './model.ts';
import type { Snoozes } from '../snoozing/snoozes.ts';
import { Pendings } from './pending.ts';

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
  private readonly call: Call;
  private readonly everyone: Everyone;

  private readonly snoozes: Pick<Snoozes, 'of'> | undefined;
  private readonly pendings: Pendings;

  constructor(
    call: Call,
    everyone: Everyone,
    snoozes?: Pick<Snoozes, 'of'>,
    pendings = new Pendings(),
  ) {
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

  private create(account: string): ListModel {
    return new ListModel(
      (command) => this.call(account, command),
      this.everyone.of(account),
      undefined,
      this.snoozes?.of(account),
      this.pendings.of(account),
    );
  }

  private together(accounts: readonly string[]): AllChats {
    return new AllChats(
      new Map(accounts.map((account) => [account, this.create(account)])),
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
      finder = this.together(accounts);
      this.finders.set(names, finder);
    }
    return finder;
  }

  readonly receive = (event: BridgeEvent): void => {
    // The list can stay on screen while its account is down, and missed what changed.
    if (!isChange(event)) return;
    this.models.get(event.account)?.change();
    this.mixed?.list.of(event.account)?.change();
    for (const finder of this.finders.values())
      finder.of(event.account)?.change();
  };
}
