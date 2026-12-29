import type { Call } from '../bridge.ts';
import { rows } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import type { People } from '../conversation/people.ts';
import { record } from '../json.ts';
import { list, text } from '../list/rows.ts';
import type { Member } from './group.ts';
import type { Someone } from './someone.ts';

export type Seen = { jid: string; read: boolean };

/**
 * Who a receiver is, as the page of the group says it: WhatsApp gives a name or a number beside an
 * address that the account may not know by itself. `members` is null while nobody said.
 */
export function receiverOf(
  people: Pick<People, 'known' | 'name' | 'conflict'>,
  members: readonly Member[] | null,
  jid: string,
): Pick<Someone, 'name' | 'title'> {
  const name = people.known(jid);
  const member =
    name === null && !people.conflict(jid)
      ? members?.find(({ addresses }) => addresses.includes(jid))
      : undefined;
  return member?.name || member?.phone
    ? member
    : { name, title: people.name(jid) };
}

/** Others can arrive or go while it is asked, so its neighbors come too. */
const around = 3;

/**
 * Who was seen to receive an own message of a group, and whether they read it. `index` is its
 * place in the chat, newest first. Null when the message was not found there.
 */
export async function seenBy(
  call: Call,
  account: string,
  { jid, id }: Pick<Message, 'jid' | 'id'>,
  index: number,
): Promise<Seen[] | null> {
  const answer = await call(account, {
    command: 'messages',
    jid,
    limit: 2 * around,
    offset: Math.max(0, index - around),
    include: ['receipt-people'],
  });
  const own = rows(answer).find((row) => row.id === id && row.fromMe === true);
  if (!own) return null;
  // Without receipts, a deletion took them away: there is nobody to name.
  return list(record(own.receipts)?.people).flatMap((value) => {
    const row = record(value);
    const person = text(row?.jid);
    return person === null ? [] : [{ jid: person, read: row?.read === true }];
  });
}

/** The same, kept current while the panel is open. What was known stays until there is more. */
export class Receivers {
  private view: readonly Seen[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly ask: () => Promise<Seen[] | null>;
  /** Changes when what is on its way no longer counts. */
  private turn = 0;
  private running = false;
  private again = false;
  /** The last request brought nothing, for a reason that can pass. */
  private missed = false;

  constructor(ask: () => Promise<Seen[] | null>) {
    this.ask = ask;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  /** Empty while nobody said, and where the runtime does not. */
  readonly snapshot = (): readonly Seen[] => this.view;

  /** One at a time: in a burst of receipts each answer is shown, and then the next is asked. */
  readonly refresh = (): void => {
    this.again = true;
    if (!this.running) void this.run();
  };

  /** The account came back, or the message moved in the chat. */
  readonly retry = (): void => {
    if (this.missed) this.refresh();
  };

  /** What is still on its way no longer counts. */
  readonly stop = (): void => {
    this.turn++;
    this.running = false;
  };

  private async run(): Promise<void> {
    const { turn } = this;
    this.running = true;
    while (turn === this.turn && this.again) {
      this.again = false;
      let seen: Seen[] | null = null;
      let refused = false;
      try {
        seen = await this.ask();
      } catch (error) {
        // As an older runtime does. It would refuse it again.
        refused = record(error)?.code === 'INVALID_ARGUMENT';
      }
      if (turn !== this.turn) return;
      this.missed = !seen && !refused;
      if (!seen) continue;
      this.view = seen;
      for (const listener of this.listeners) listener();
    }
    if (turn === this.turn) this.running = false;
  }
}
