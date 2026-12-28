import type { Call } from '../bridge.ts';
import { fields, oneLine, rows, string } from './message.ts';
import type { Fields, Message } from './message.ts';

/** Sends of the CLI's terminal interface are the owner's own (apps/tui/src/tui-model.ts). */
const ownerKey = 'whatscli-tui-';
const attemptKind = 'operation-attempt';
/** Contacts read at once, so the messages keep their turn at the bridge. */
const readsAtOnce = 2;
const staleAfter = 5 * 60_000;

type Person = {
  labels: { field: string; value: string; jid: string }[];
  phone: string | null;
  conflict: boolean;
  readAt: number;
  /** Whether the runtime answered, even if only to say that it does not know them. */
  answered: boolean;
};

/** Shown in the place of a name. A raw identifier says nothing to the owner. */
export const unnamed = {
  person: 'Contato sem nome',
  group: 'Grupo sem nome',
  reading: 'Carregando o nome…',
};

export const isPerson = (jid: string): boolean =>
  jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');

/** Grouped as WhatsApp writes it, for display only (apps/tui/src/tui-model.ts). */
export const formatPhone = (phone: string): string =>
  phone
    .replace(/^\+55(\d\d)(\d{4,5})(\d{4})$/, '+55 $1 $2-$3')
    .replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '+1 $1 $2-$3');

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
  /** The oldest and newest recorded actions read, or null before the first read. */
  private range: { oldest: number; newest: number; key: unknown } | null = null;
  private complete = false;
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

  isAgent({ fromMe, id }: Message): boolean {
    const key = fromMe && id !== null ? this.sends.get(id) : undefined;
    return key !== undefined && !key.startsWith(ownerKey);
  }

  isSelf(jid: string): boolean {
    return this.self.includes(
      jid.split(/[:@]/)[0]! + jid.slice(jid.indexOf('@')),
    );
  }

  /**
   * The name of a person or chat. The account's saved name wins, and a name people gave
   * themselves is marked "~". Without one, a phone number, or that there is no name:
   * a number is never guessed from a LID.
   */
  name(jid: string, title: string | null = null): string {
    const person = this.people.get(jid);
    const value = (field: string) =>
      person?.labels.find(
        (label) =>
          label.field === field && (!person.conflict || label.jid === jid),
      )?.value;
    const notify = value('notify');
    return (
      value('name') ||
      oneLine(title ?? '') ||
      value('verifiedName') ||
      (notify && `~${notify}`) ||
      (person?.phone && !person.conflict && formatPhone(person.phone)) ||
      (jid.endsWith('@s.whatsapp.net')
        ? formatPhone(`+${jid.split('@')[0]}`)
        : !isPerson(jid)
          ? unnamed.group
          : person?.answered
            ? unnamed.person
            : unnamed.reading)
    );
  }

  phone(jid: string): string | null {
    const phone = this.people.get(jid)?.phone;
    return phone ? formatPhone(phone) : null;
  }

  conflict(jid: string): boolean {
    return this.people.get(jid)?.conflict ?? false;
  }

  /** Reads the contacts on screen that are not known, or were read long ago. */
  want(jids: Iterable<string>): void {
    const now = Date.now();
    this.wanted = [...new Set(jids)].filter((jid) => {
      const known = this.people.get(jid);
      return isPerson(jid) && (!known || now - known.readAt > staleAfter);
    });
    while (this.reading < readsAtOnce && this.wanted.length)
      void this.readContacts();
  }

  private async readContacts(): Promise<void> {
    this.reading++;
    for (let jid; (jid = this.wanted.shift());) {
      const known = this.people.get(jid);
      // Until the answer comes it is not asked again, nor for a while after a refusal.
      const waiting = {
        labels: [],
        phone: null,
        conflict: false,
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

  /** Reads what agents did since the last time, and once everything from before. */
  update(): Promise<void> {
    this.again = true;
    this.work ??= (async () => {
      try {
        while (this.again) {
          this.again = false;
          await this.read();
        }
      } catch {
        // The next change tries again; until then it says that this is not known.
      }
      this.work = undefined;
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
      if (id && key) this.sends.set(id, key);
    }
  }
}

/** The most journal entries the runtime gives at once. */
const pageOfAttempts = 100;
const sequence = (row: Fields): number =>
  typeof row.sequence === 'number' ? row.sequence : 0;

function readPerson(answer: unknown): Person {
  const view = fields(answer);
  const contacts = Array.isArray(view?.contacts) ? view.contacts : [];
  return {
    labels: contacts.flatMap((item: unknown) => {
      const contact = fields(item);
      return Object.entries(fields(contact?.metadata) ?? {}).flatMap(
        ([field, entry]) => {
          const value = oneLine(string(fields(entry)?.value) ?? '');
          return value
            ? [{ field, value, jid: string(contact?.jid) ?? '' }]
            : [];
        },
      );
    }),
    phone: string(view?.phone),
    conflict: fields(view?.mapping)?.status === 'conflict',
    readAt: Date.now(),
    answered: true,
  };
}
