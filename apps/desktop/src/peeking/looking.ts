import type { Part } from '../account.tsx';
import type { Message } from '../conversation/message.ts';
import type { ListModel } from '../list/model.ts';
import type { ChatRow } from '../list/rows.ts';
import { glanceOf } from './glances.ts';
import type { Glances } from './glances.ts';
import { Peek } from './peek.ts';
import type { By, Peeked } from './peek.ts';

/** The chat of a row that can be looked at, and whose it is. */
type Find = (key: string) => {
  item: { chat: ChatRow };
  part: Pick<Part, 'account'> & { model: Pick<ListModel, 'people'> };
} | null;

type Page = readonly Message[];

/** Whose names it takes to show these messages. */
const peopleIn = (messages: readonly Message[]): string[] =>
  messages.flatMap(({ fromMe, participant, mentions, quote }) => [
    ...(participant && !fromMe ? [participant] : []),
    ...mentions,
    ...(quote?.participant ? [quote.participant] : []),
    ...(quote?.mentions ?? []),
  ]);

/**
 * What shows of a chat that is looked at. How many wait comes from its row as it is now, which can
 * hear of a new message after the page has it.
 */
export function drawnOf<Found extends NonNullable<ReturnType<Find>>>(
  view: Peeked<Page> | null,
  at: (key: string) => Found | null,
) {
  const found = view && at(view.key);
  const glance = found && glanceOf(view.shows, found.item.chat);
  return glance && { ...found, by: view.by, glance };
}

/**
 * Looks at the chats of a list without opening them, each one in its account. It has nothing that
 * marks, sends or downloads: only `Glances`, and the names of who wrote.
 */
export class Looking {
  readonly peek: Peek<Page>;
  private readonly glances: Glances;
  private at: Find = () => null;

  constructor(glances: Glances, inSight: (key: string, by: By) => boolean) {
    this.glances = glances;
    this.peek = new Peek({
      known: this.known,
      bring: this.bring,
      allowed: (key, by) => this.at(key) !== null && inSight(key, by),
    });
  }

  /** The list as it is on screen from here on. */
  look(at: Find): void {
    this.at = at;
    const view = this.peek.snapshot();
    // It left the list, or was opened.
    if (view && !this.at(view.key)) this.peek.stop();
  }

  /** Hears of the changes of every account. Returns how to stop. */
  readonly hear = (): (() => void) =>
    this.glances.subscribe((account) => {
      const view = this.peek.snapshot();
      if (view && this.at(view.key)?.part.account.account === account)
        this.peek.refresh();
    });

  private readonly known = (key: string): Page | null | undefined => {
    const found = this.at(key);
    if (!found) return null;
    const { account, status } = found.part.account;
    return this.glances.known(account, status === 'connected', found.item.chat);
  };

  private readonly bring = async (key: string): Promise<Page | null> => {
    const found = this.at(key);
    if (!found) return null;
    const { account, model } = found.part;
    const page = await this.glances.read(account.account, found.item.chat);
    // Of all of it: the row can say later that more of them wait.
    if (page) model.people.want(peopleIn(page));
    return page;
  };
}
