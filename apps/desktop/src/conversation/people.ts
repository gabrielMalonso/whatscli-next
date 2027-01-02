import { Journal, OldRuntime } from '../agents/journal.ts';
import { isChange } from '../bridge.ts';
import type { Act, BridgeEvent, Call } from '../bridge.ts';
import { record as fields } from '../json.ts';
import { list, numberOfLid, readLabels, text as string } from '../list/rows.ts';
import {
  addressPhone,
  formatPhone,
  labelName,
  labelOf,
  oneLine,
  safeText,
  unnamed,
} from '../list/text.ts';
import type { Label } from '../list/text.ts';
import { Listeners } from '../listeners.ts';
import { isLid, isPn } from './address.ts';
import { pnOf } from './contacts.ts';
import type { Item, Message } from './message.ts';

/** Contacts read at once, so the messages keep their turn at the bridge. */
const readsAtOnce = 2;
const staleAfter = 5 * 60_000;

type Person = {
  labels: readonly Label[];
  phone: string | null;
  /** What they wrote about themselves, when the runtime saw it. */
  about: string | null;
  conflict: boolean;
  /** Whether a number is proven to be one person with a LID. */
  paired: boolean;
  readAt: number;
  /** When the runtime said this, or 0: `readAt` is also of a question on its way. */
  knownAt: number;
  /** Whether the runtime answered, even if only to say that it does not know them. */
  answered: boolean;
};

export const isPerson = (jid: string): boolean => isPn(jid) || isLid(jid);

/**
 * Whose names a chat shows in these rows, which are oldest first. Those of the newest come first:
 * they are the ones on screen as the chat opens, and only two are read at once.
 */
export function peopleOf(jid: string, rows: readonly Item[]): string[] {
  const group = jid.endsWith('@g.us');
  const people = rows.toReversed().flatMap(({ message, pin, call }) => {
    const { participant, fromMe } = message ?? pin ?? {};
    return [
      ...(group && call?.caller ? [call.caller] : []),
      ...(group && participant && !fromMe ? [participant] : []),
      ...(message?.quote?.participant ? [message.quote.participant] : []),
      ...(message?.mentions ?? []),
      ...(message?.quote?.mentions ?? []),
      ...(message?.contacts ?? []).flatMap(({ phones }) =>
        phones.flatMap((phone) => pnOf(phone) ?? []),
      ),
    ];
  });
  return [jid, ...people];
}

/** The status that the ticks show: an account without read receipts sees none in a direct chat. */
export const tickOf = (
  status: number | null,
  jid: string,
  readReceipts: boolean | null,
): number | null =>
  status !== null && status > 3 && readReceipts === false && isPerson(jid)
    ? 3
    : status;

/** Who reacted, the account first. Null is someone that nobody can name. */
export function reactorsOf(
  { jid, reactions }: Pick<Message, 'jid' | 'reactions'>,
  isSelf: (jid: string) => boolean,
): { emoji: string; own: boolean; sender: string | null }[] {
  return reactions
    .map(({ emoji, fromMe, sender }) => ({
      emoji,
      own: fromMe ?? (sender !== null && isSelf(sender)),
      // In a direct chat the runtime does not always name the other person.
      sender: sender ?? (fromMe === false && isPerson(jid) ? jid : null),
    }))
    .sort((a, b) => Number(b.own) - Number(a.own));
}

/**
 * Who is who in one account: contact names, its own identifiers, and which messages agents
 * sent. It is small, so it stays when a conversation closes.
 */
export class People extends Listeners {
  private readonly call: Call;
  readonly account: string;
  private version = 0;

  private readonly people = new Map<string, Person>();
  private wanted: string[] = [];
  private reading = 0;
  private self: readonly string[] = [];

  /** What agents did, for the page that shows it. */
  readonly journal: Journal;
  /** Why it is not known what they did, when the last read of it failed. */
  journalProblem: 'old' | 'failed' | null = null;
  private started = false;
  private work: Promise<void> | undefined;
  /** Something changed while reading. */
  private again = false;

  private readonly numbers = new Map<string, string>();
  /** The names that a group gave to who was mentioned from here. */
  private readonly introduced = new Map<string, string>();

  constructor(call: Call, account: string) {
    super();
    this.call = call;
    this.account = account;
    this.journal = new Journal(
      (command) => call(account, command),
      () => this.changed(),
    );
  }

  /** A number that grows with each change. */
  readonly snapshot = (): number => this.version;
  private changed(): void {
    this.version++;
    this.tell();
  }

  /** Whether every recorded send was read, so that an unmarked message is the owner's. */
  get agentsKnown(): boolean {
    return this.journal.complete;
  }

  /** Whether it is still finding out. If not, and they are not known, a read failed. */
  get findingAgents(): boolean {
    return this.work !== undefined;
  }

  isSelf(jid: string): boolean {
    return this.self.includes(
      jid.split(/[:@]/)[0]! + jid.slice(jid.indexOf('@')),
    );
  }

  /** The name of a person or chat, or null. `title` is the chat's own. */
  known(jid: string, title: string | null = null): string | null {
    const person = this.people.get(jid);
    return labelName(
      person?.labels ?? [],
      jid,
      person?.conflict ?? false,
      title,
    );
  }

  private said(jid: string, field: string): string | null {
    const { labels = [], conflict = false } = this.people.get(jid) ?? {};
    return labelOf(labels, field, jid, conflict) ?? null;
  }

  /** The name that this account saved for a person, not one they gave themselves. */
  readonly saved = (jid: string): string | null => this.said(jid, 'name');
  /** The name that this account saved, if the runtime said it after this moment. */
  savedSince(jid: string, moment: number): string | null {
    const { knownAt = 0 } = this.people.get(jid) ?? {};
    return knownAt > moment ? this.saved(jid) : null;
  }
  /** What they call themselves, or null. */
  readonly profile = (jid: string): string | null =>
    this.said(jid, 'notify') ?? this.said(jid, 'verifiedName');

  /** What to show for a person or chat, as the list says it (`readRow` in list/rows.ts). */
  name(jid: string, title: string | null = null): string {
    return (
      this.known(jid, title) ??
      this.phone(jid) ??
      addressPhone(jid) ??
      (this.answered(jid) ? unnamed(jid) : 'Carregando o nome…')
    );
  }

  /** Who a text mentions: never the number of a LID, which means nothing to a person. */
  readonly mentioned = (jid: string): string =>
    this.isSelf(jid)
      ? 'Você'
      : (this.known(jid) ??
        this.phone(jid) ??
        // Two people can be behind it by now, and the name was of one.
        (this.conflict(jid) ? null : this.introduced.get(jid)) ??
        addressPhone(jid) ??
        unnamed(jid));

  /**
   * Someone is mentioned by the name that their group shows. A group can tell the number of a LID,
   * and so a name, where the contact alone has none: the message would then call them nameless.
   */
  introduce(jid: string, name: string): void {
    this.introduced.set(jid, name);
    this.changed();
    this.want([jid]);
  }

  /** Whether the runtime already said what it knows about a person. */
  answered(jid: string): boolean {
    return !isPerson(jid) || (this.people.get(jid)?.answered ?? false);
  }

  phone(jid: string): string | null {
    const phone = this.people.get(jid)?.phone;
    return phone ? formatPhone(oneLine(phone)) : null;
  }

  /** The address of the number that is proven to be the person of a LID. */
  number(jid: string): string | null {
    const person = this.people.get(jid);
    return numberOfLid(jid, !!person?.paired, person?.phone ?? null);
  }

  /** The runtime said how the LID of an open chat is reached: see `throughOf`. */
  reach(jids: readonly string[], through: string | null): void {
    for (const lid of jids.filter(isLid))
      if (through) this.numbers.set(lid, through);
      else this.numbers.delete(lid);
  }

  /** The address to name for a message of this one: a LID can take nothing by its own yet. */
  readonly placeOf = (jid: string): string => this.numbers.get(jid) ?? jid;

  about(jid: string): string | null {
    const about = this.people.get(jid)?.about;
    return about ? safeText(about) : null;
  }

  /** Whether what is sent to this number goes on to the person's LID. */
  readonly movedOn = (jid: string): boolean =>
    this.people.get(jid)?.paired ?? false;

  conflict(jid: string): boolean {
    return this.people.get(jid)?.conflict ?? false;
  }

  /** Reads these contacts, unless they were read a short time ago. */
  want(jids: Iterable<string>): void {
    const now = Date.now();
    this.wanted = [...new Set([...this.wanted, ...jids])].filter((jid) => {
      const known = this.people.get(jid);
      return isPerson(jid) && (!known || now - known.readAt > staleAfter);
    });
    while (this.reading < readsAtOnce && this.wanted.length)
      void this.readContacts();
  }

  /** Reads a contact now: who they are may have changed. What was known stays meanwhile. */
  reread(jid: string): void {
    const known = this.people.get(jid);
    if (known) this.people.set(jid, { ...known, readAt: 0 });
    this.want([jid]);
  }

  /**
   * Someone was saved by this number: whoever is known to have it has another name by now, and so
   * have the other addresses that somebody else, as a group, said are theirs.
   */
  renamed(jid: string, addresses: readonly string[]): void {
    const number = jid.split('@')[0]!;
    const theirs = [...this.people].filter(
      ([, { phone }]) => phone?.replace(/\D/g, '') === number,
    );
    for (const one of new Set([
      jid,
      ...addresses,
      ...theirs.map(([one]) => one),
    ]))
      this.reread(one);
  }

  private async readContacts(): Promise<void> {
    this.reading++;
    for (let jid; (jid = this.wanted.shift());) {
      const known = this.people.get(jid);
      // Until the answer comes it is not asked again, nor for a while after a refusal.
      const waiting = {
        labels: [],
        phone: null,
        about: null,
        conflict: false,
        paired: false,
        knownAt: 0,
        answered: false,
      };
      this.people.set(jid, { ...(known ?? waiting), readAt: Date.now() });
      try {
        const answer = await this.call(this.account, {
          command: 'contact',
          jid,
        });
        this.people.set(jid, readPerson(answer));
        this.changed();
      } catch (error) {
        // The runtime does not take every identifier that a quote can name.
        if (string(fields(error)?.code) === 'INVALID_ARGUMENT') {
          this.people.set(jid, {
            ...(known ?? waiting),
            readAt: Date.now(),
            answered: true,
          });
          this.changed();
          continue;
        }
        if (known) this.people.set(jid, known);
        else this.people.delete(jid);
        break;
      }
    }
    this.reading--;
  }

  /** Knows what agents did from now on. Again after a failure, it tries again. */
  start(): void {
    this.started = true;
    if (!this.agentsKnown && !this.work) void this.update();
  }

  /** The account changed, or came back. */
  change(): void {
    if (this.started) void this.update();
  }

  /** Reads what agents did since the last time, and once everything from before. */
  update(): Promise<void> {
    this.again = true;
    this.work ??= (async () => {
      const before = this.journalProblem;
      try {
        while (this.again) {
          this.again = false;
          await this.read();
        }
        this.journalProblem = null;
      } catch (error) {
        // The next change tries again; until then it says that this is not known.
        this.journalProblem =
          error instanceof OldRuntime ||
          string(fields(error)?.code) === 'INVALID_ARGUMENT'
            ? 'old'
            : 'failed';
      }
      this.work = undefined;
      if (before || this.journalProblem) this.changed();
    })();
    return this.work;
  }

  private async read(): Promise<void> {
    if (!this.self.length) {
      const status = fields(
        await this.call(this.account, { command: 'status' }),
      );
      this.self = [status?.accountJid, status?.accountLid].flatMap((jid) => {
        const [, user, server] =
          /^(\d+)(?::\d+)?(@.+)$/.exec(string(jid) ?? '') ?? [];
        return user && server ? [user + server] : [];
      });
      this.changed();
    }
    await this.journal.read();
  }
}

function readPerson(answer: unknown): Person {
  const view = fields(answer);
  return {
    labels: list(view?.contacts).flatMap((item) => {
      const contact = fields(item);
      return readLabels(
        Object.entries(fields(contact?.metadata) ?? {}).map(
          ([field, entry]) => ({
            field,
            value: fields(entry)?.value,
            jid: contact?.jid,
          }),
        ),
      );
    }),
    phone: string(view?.phone),
    about:
      list(view?.contacts)
        .map((item) =>
          string(fields(fields(fields(item)?.metadata)?.status)?.value),
        )
        .find((text) => text && oneLine(text)) ?? null,
    conflict: fields(view?.mapping)?.status === 'conflict',
    paired: fields(view?.mapping)?.status === 'known',
    readAt: Date.now(),
    knownAt: Date.now(),
    answered: true,
  };
}

/** One for each account, shared by its list and its conversation. */
export class Everyone {
  private readonly accounts = new Map<string, People>();
  private readonly call: Call;

  constructor(call: Call) {
    this.call = call;
  }

  of(account: string): People {
    const people = this.accounts.get(account) ?? new People(this.call, account);
    this.accounts.set(account, people);
    return people;
  }

  /** Names the address that takes each thing: see `placeOf`. */
  readonly reached =
    (act: Act): Act =>
    (account, command) =>
      act(
        account,
        // The runtime finds a sticker only where its message is kept.
        'jid' in command && command.command !== 'favorite-sticker'
          ? { ...command, jid: this.of(account).placeOf(command.jid) }
          : command,
      );

  readonly receive = (event: BridgeEvent): void => {
    if (isChange(event)) this.accounts.get(event.account)?.change();
  };
}
