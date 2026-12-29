import type { Call, ReadCommand } from '../bridge.ts';
import { rows } from '../conversation/message.ts';
import { isPerson } from '../conversation/people.ts';
import type { People } from '../conversation/people.ts';
import { record as fields } from '../json.ts';
import { byAgents } from '../list/agents.ts';
import { Answers, canWait } from '../list/answers.ts';
import { list, text as string } from '../list/rows.ts';
import type { ChatRow } from '../list/rows.ts';
import { fieldsOf } from './fields.ts';
import type { Field, Reason } from './fields.ts';
import { pageOfEvents } from './journal.ts';
import type { Act } from './journal.ts';
import { Reads } from './reads.ts';
import { inDoubt, isMessage, lateAt, readTold } from './told.ts';
import type { Told } from './told.ts';

const hourMs = 60 * 60_000;
const dayMs = 24 * hourMs;
/** How long a send that nobody confirmed asks for the person. */
export const askMs = 7 * dayMs;
/** Below this, reading each request takes no longer than reading which ones were taken. */
const few = 10;

type Chat = { title: string | null; jids: readonly string[] };

/** What the agents of one account did, and what of it needs the person. */
export class Desk {
  readonly people: People;
  private readonly account: string;
  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  private readonly changed: () => void;
  private readonly clock: () => number;

  private readonly requests: Reads<Told | null>;
  private readonly chats: Reads<Chat>;
  private readonly answers: Answers;
  /** Every act by its key, to know how old one is. */
  private readonly byKey = new Map<string, Act>();

  /** The sends of the last days that WhatsApp did not confirm yet, as far as is known. */
  private readonly open = new Map<string, Act>();
  /** The acts among which those were looked for. */
  private weighed: readonly Act[] | null = null;
  private weighing = false;
  private readonly leave: () => void;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private unread: readonly ChatRow[] = [];
  /** The people who wrote after an agent and wait, each as every address of theirs. */
  private waiting: readonly (readonly string[])[] = [];
  /** What the page shows of this account, or null while it is closed. */
  private seen: readonly Act[] | null = null;
  /** The address that stands for a conversation that has two. */
  private readonly other = new Map<string, string>();
  private made: { acts: readonly Act[]; others: number; fields: Field[] } = {
    acts: [],
    others: 0,
    fields: [],
  };

  constructor(
    call: Call,
    people: People,
    changed: () => void,
    clock: () => number = Date.now,
  ) {
    this.people = people;
    this.account = people.account;
    this.call = (command) => call(people.account, command);
    this.changed = changed;
    this.clock = clock;
    this.requests = new Reads(
      async (key) => readTold(await this.call({ command: 'request', key })),
      (told, key) => this.moves(told, key),
      () => {
        this.weigh();
        this.changed();
      },
    );
    this.chats = new Reads(
      (jid) => this.readChat(jid),
      () => false,
      this.changed,
    );
    this.answers = new Answers(this.call, () => this.look());
    this.leave = people.subscribe(() => {
      this.update();
      changed();
    });
  }

  get acts(): readonly Act[] {
    return this.people.journal.acts;
  }

  /** The account has something new, or came back. */
  change(): void {
    this.requests.change();
    this.chats.change();
    this.answers.change();
    this.update();
  }

  /** What agents did, or who they are, is known better now. */
  update(): void {
    this.look();
    void this.sift();
    this.read();
  }

  hear(unread: readonly ChatRow[]): void {
    if (this.unread === unread) return;
    this.unread = unread;
    this.look();
  }

  /** Who wrote after an agent, and is still not read. Never by what the messages say. */
  private look(): void {
    const asking = this.unread.filter(
      (chat) => canWait(chat) && this.answers.lastIsOwn(chat) !== true,
    );
    const { rows, reads } = byAgents(
      asking,
      this.people,
      this.answers,
      () => false,
      Infinity,
      Infinity,
    );
    const waiting = rows
      .filter((chat) => this.answers.lastIsOwn(chat) === false)
      .map(({ jids, phone, conflict }) => [
        ...jids,
        // An agent can have named the number of someone whose chat has only a LID.
        ...(phone && !conflict
          ? [`${phone.replace(/\D/g, '')}@s.whatsapp.net`]
          : []),
      ]);
    const before = this.waiting.join(' ');
    this.waiting = waiting;
    this.answers.read(reads);
    if (before !== waiting.join(' ')) this.changed();
  }

  /** Finds the sends that nobody confirmed, among the new ones, and once among the last days. */
  private async sift(): Promise<void> {
    const { acts, people } = this;
    if (this.weighing || this.weighed === acts || !people.agentsKnown) return;
    this.weighing = true;
    const last = this.weighed?.at(-1);
    // Another journal, such as that of a restored backup, is looked at from its beginning.
    const from = last && acts.includes(last) ? last.sequence : 0;
    const since = this.clock() - askMs;
    let sends = acts.filter(
      (act) => act.sequence > from && act.at >= since && isMessage(act),
    );
    if (sends.length > few) {
      const taken = await this.takenSince(sends[0]!.sequence);
      sends = sends.filter(({ messageId }) => !taken.has(messageId ?? ''));
    }
    for (const act of sends) this.open.set(act.key, act);
    this.weighed = acts;
    this.weighing = false;
    this.weigh();
    // Others can have come meanwhile.
    void this.sift();
  }

  /** The messages that WhatsApp said it took. A runtime from before that says it of none. */
  private async takenSince(sequence: number): Promise<Set<string>> {
    const taken = new Set<string>();
    try {
      for (let after = sequence; ;) {
        const page = rows(
          await this.call({ command: 'events', after, kind: 'server-ack' }),
        );
        for (const { data } of page) {
          const id = string(fields(fields(data)?.key)?.id);
          if (id) taken.add(id);
        }
        const last = page.at(-1)?.sequence;
        if (page.length < pageOfEvents || typeof last !== 'number') break;
        after = last;
      }
    } catch {
      // Then each one is asked for by itself.
    }
    return taken;
  }

  /** Lets go of the sends that were confirmed, and looks again when a late one is no longer that. */
  private weigh(): void {
    const now = this.clock();
    let next = Infinity;
    for (const [key, act] of this.open) {
      const told = this.requests.get(key);
      if (
        act.at < now - askMs ||
        (told && ['read', 'delivered', 'accepted'].includes(told.proof))
      )
        this.open.delete(key);
      else if (told?.proof === 'uncertain' && lateAt(act) > now)
        next = Math.min(next, lateAt(act) - now);
    }
    clearTimeout(this.timer);
    if (next < Infinity)
      this.timer = setTimeout(() => {
        this.requests.change();
        this.read();
        this.changed();
      }, next);
    this.read();
  }

  /** Whether a request can still change. After a day, what was read stays until the page closes, or, of a send that nobody confirmed, until the app does. */
  private moves(told: Told | null, key: string): boolean {
    if (!told || told.proof === 'read') return false;
    const act = this.byKey.get(key) ?? this.open.get(key);
    if (!act) return false;
    const age = this.clock() - act.at;
    if (isMessage(act)) return age < (this.seen ? dayMs : hourMs);
    return told.proof !== 'accepted' && age < hourMs;
  }

  private read(): void {
    this.requests.want([
      ...(this.seen ?? []).map(({ key }) => key),
      ...this.open.keys(),
    ]);
  }

  /** What is on screen, or near it, so that only that is read. Null when the page closed. */
  show(acts: readonly Act[] | null): void {
    this.seen = acts;
    if (!acts) return;
    this.byKey.clear();
    for (const act of acts) this.byKey.set(act.key, act);
    const jids = [...new Set(acts.map(({ jid }) => jid))].filter(Boolean);
    this.chats.want(jids);
    this.people.want([
      ...jids,
      ...acts.flatMap(({ key }) => this.requests.get(key)?.mentions ?? []),
    ]);
    this.read();
  }

  /** The words of messages do not outlive the page. */
  forget(): void {
    this.requests.keep(new Set(this.open.keys()));
    this.chats.keep(new Set());
    this.byKey.clear();
  }

  private async readChat(jid: string): Promise<Chat> {
    const chat = fields(await this.call({ command: 'chat', jid }));
    const jids = list(fields(chat?.joined)?.jids).filter(
      (one) => typeof one === 'string',
    );
    const [first] = jids.toSorted();
    for (const one of first ? jids : [])
      if (one !== first) this.other.set(one, first!);
    return { title: string(chat?.name), jids };
  }

  get fields(): readonly Field[] {
    const { acts, other } = this;
    if (this.made.acts !== acts || this.made.others !== other.size)
      this.made = {
        acts,
        others: other.size,
        fields: this.group(acts),
      };
    return this.made.fields;
  }

  group(acts: readonly Act[]): Field[] {
    return fieldsOf(this.account, acts, (jid) => this.other.get(jid) ?? jid);
  }

  toldOf({ key }: Act): Told | null | undefined {
    return this.requests.get(key);
  }

  isInDoubt(act: Act): boolean {
    const told = this.requests.get(act.key);
    return !!told && inDoubt(act, told, this.clock());
  }

  /** The sends that ask for the person because nobody confirmed them. */
  get unconfirmed(): Act[] {
    return [...this.open.values()].filter((act) => this.isInDoubt(act));
  }

  /** The fields that need the person, and why. */
  needs(isSeen: (act: Act) => boolean): Map<string, Reason[]> {
    const found = new Map<string, Reason[]>();
    const add = (field: Field | undefined, reason: Reason) => {
      if (field)
        found.set(field.key, [...(found.get(field.key) ?? []), reason]);
    };
    const unsure = new Set(
      this.unconfirmed.filter((act) => !isSeen(act)).map(({ key }) => key),
    );
    if (unsure.size)
      for (const field of this.fields)
        if (field.messages.some(({ key }) => unsure.has(key)))
          add(field, 'unconfirmed');
    // Only where the agent wrote last in each conversation: the newest field comes first.
    for (const jids of this.waiting)
      add(
        this.fields.find(({ messages }) =>
          messages.some(({ jid }) => jids.includes(jid)),
        ),
        'answered',
      );
    return found;
  }

  needsYou(isSeen: (act: Act) => boolean): boolean {
    return (
      this.waiting.length > 0 || this.unconfirmed.some((act) => !isSeen(act))
    );
  }

  /** As the list and the conversation say it. A group has none before it was read. */
  nameOf(jid: string): string {
    if (!jid) return 'Figurinhas';
    const chat = this.chats.get(jid);
    return chat || isPerson(jid) || !this.chats.asks(jid)
      ? this.people.name(jid, chat?.title)
      : '…';
  }

  stop(): void {
    this.leave();
    clearTimeout(this.timer);
  }
}
