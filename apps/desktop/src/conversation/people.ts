import { isChange } from '../bridge.ts';
import type { BridgeEvent, Call } from '../bridge.ts';
import { record as fields } from '../json.ts';
import { list, readLabels, text as string } from '../list/rows.ts';
import {
  addressPhone,
  formatPhone,
  labelName,
  oneLine,
  safeText,
  unnamed,
} from '../list/text.ts';
import type { Label } from '../list/text.ts';
import { rows } from './message.ts';
import type { Fields, Message } from './message.ts';

/** The owner writes here and in the CLI's terminal interface (apps/tui/src/tui-model.ts). */
const ownerKeys = ['whatscli-desktop-', 'whatscli-tui-'];
const isOfAgent = (key: string): boolean =>
  !ownerKeys.some((prefix) => key.startsWith(prefix));
const attemptKind = 'operation-attempt';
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
  /** Whether the runtime answered, even if only to say that it does not know them. */
  answered: boolean;
};

export const isPerson = (jid: string): boolean =>
  jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');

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
export class People {
  private readonly call: Call;
  private readonly account: string;
  private readonly listeners = new Set<() => void>();
  private version = 0;

  private readonly people = new Map<string, Person>();
  private wanted: string[] = [];
  private reading = 0;
  private self: readonly string[] = [];

  /** The key of each recorded send, by message ID. */
  private readonly sends = new Map<string, string>();
  /** Every address that an agent sent something to. */
  private readonly agentChats = new Set<string>();
  /** The oldest and newest recorded actions read, or null before the first read. */
  private range: { oldest: number; newest: number; key: unknown } | null = null;
  private complete = false;
  private started = false;
  private work: Promise<void> | undefined;
  /** Something changed while reading. */
  private again = false;

  constructor(call: Call, account: string) {
    this.call = call;
    this.account = account;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  /** A number that grows with each change. */
  readonly snapshot = (): number => this.version;
  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  /** Whether every recorded send was read, so that an unmarked message is the owner's. */
  get agentsKnown(): boolean {
    return this.complete;
  }

  /** Whether it is still finding out. If not, and they are not known, a read failed. */
  get findingAgents(): boolean {
    return this.work !== undefined;
  }

  /** The key a message was sent under, when the runtime recorded one. */
  keyOf(id: string): string | undefined {
    return this.sends.get(id);
  }

  /** Whether an agent sent this message of the account. */
  isAgent(id: string): boolean {
    const key = this.sends.get(id);
    return key !== undefined && isOfAgent(key);
  }

  /** Whether an agent ever sent a message to one of these addresses. */
  agentsWroteTo(jids: readonly string[]): boolean {
    return jids.some((jid) => this.agentChats.has(jid));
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
        addressPhone(jid) ??
        unnamed(jid));

  /** Whether the runtime already said what it knows about a person. */
  answered(jid: string): boolean {
    return !isPerson(jid) || (this.people.get(jid)?.answered ?? false);
  }

  phone(jid: string): string | null {
    const phone = this.people.get(jid)?.phone;
    return phone ? formatPhone(oneLine(phone)) : null;
  }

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
    if (!this.complete && !this.work) void this.update();
  }

  /** The account changed, or came back. */
  change(): void {
    if (this.started) void this.update();
  }

  /** Reads what agents did since the last time, and once everything from before. */
  update(): Promise<void> {
    this.again = true;
    this.work ??= (async () => {
      let failed = false;
      try {
        while (this.again) {
          this.again = false;
          await this.read();
        }
      } catch {
        // The next change tries again; until then it says that this is not known.
        failed = true;
      }
      this.work = undefined;
      if (failed) this.changed();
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
    if (this.range && !(await this.readNew(this.range))) this.forget();
    if (!this.range) {
      const latest = await this.attempts(0, pageOfAttempts);
      this.add(latest);
      const [oldest, newest] = [latest[0], latest.at(-1)];
      if (oldest && newest)
        this.range = {
          oldest: sequence(oldest),
          newest: sequence(newest),
          key: fields(newest.data)?.key,
        };
      // Fewer than asked for: there is nothing before them.
      this.complete = latest.length < pageOfAttempts;
      this.changed();
    }
    const { range } = this;
    if (this.complete || !range) return;
    for (let after = 0; after < range.oldest - 1;) {
      const page = await this.attempts(after);
      this.add(page);
      const last = page.at(-1);
      if (!last || sequence(last) <= after) break;
      after = sequence(last);
    }
    this.complete = true;
    this.changed();
  }

  /** False when the journal is not the one read before, such as after a restored backup. */
  private async readNew(range: NonNullable<People['range']>): Promise<boolean> {
    for (let after = range.newest - 1; ; after = range.newest) {
      const page = await this.attempts(after);
      if (after < range.newest) {
        const known = page.shift();
        if (
          !known ||
          sequence(known) !== range.newest ||
          fields(known.data)?.key !== range.key
        )
          return false;
      }
      const last = page.at(-1);
      if (!last || sequence(last) <= range.newest) return true;
      this.add(page);
      range.newest = sequence(last);
      range.key = fields(last.data)?.key;
      this.changed();
    }
  }

  private forget(): void {
    this.sends.clear();
    this.agentChats.clear();
    this.range = null;
    this.complete = false;
  }

  private async attempts(after: number, tail?: number): Promise<Fields[]> {
    return rows(
      await this.call(this.account, {
        command: 'events',
        after,
        kind: attemptKind,
        ...(tail === undefined ? {} : { tail }),
      }),
    );
  }

  private add(page: readonly Fields[]): void {
    for (const row of page) {
      const data = fields(row.data);
      const id = string(data?.messageId);
      const key = string(data?.key);
      const jid = string(data?.jid);
      if (id && key) this.sends.set(id, key);
      // Marks have no message, and a reaction answers nobody.
      if (id && jid && key && data?.kind !== 'react' && isOfAgent(key))
        this.agentChats.add(jid);
    }
  }
}

/** The most journal entries the runtime gives at once. */
const pageOfAttempts = 100;
const sequence = (row: Fields): number =>
  typeof row.sequence === 'number' ? row.sequence : 0;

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

  readonly receive = (event: BridgeEvent): void => {
    if (isChange(event)) this.accounts.get(event.account)?.change();
  };
}
