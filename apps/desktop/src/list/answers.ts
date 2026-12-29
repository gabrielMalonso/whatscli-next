import type { Call, ReadCommand } from '../bridge.ts';
import { kindOf, readMessages } from '../conversation/message.ts';
import { isPerson } from '../conversation/people.ts';
import { list } from './rows.ts';
import type { ChatRow } from './rows.ts';
import { pinType } from './text.ts';

/** Reads at once. The bridge runs four calls per account, and the previews need theirs. */
const lanes = 2;
/** Messages of the first read, which is almost always enough, and of each one after it. */
const firstRead = 20;
const nextRead = 100;
/** Where it gives up, such as in a group that an agent wrote to long ago. */
const furthest = 420;

/** WhatsApp itself writes from it, and takes no answer. */
const whatsApp = '0@s.whatsapp.net';

/** Whether a chat waits for an answer if the person wrote last: one that shows as unread. */
export const canWait = ({ jid, unread, saidAt }: ChatRow): boolean =>
  unread === true && isPerson(jid) && jid !== whatsApp && saidAt !== null;

/** What the messages say. */
type Ends = {
  /** Whether the last message is of the account, or null without any. */
  last: boolean | null;
  /** The last message of the account, null when there is none, and undefined when too far. */
  own: string | null | undefined;
};
type Known = {
  /** The last message and activity it was read for. */
  key: string;
  turn: number;
  state: 'reading' | 'read' | 'failed';
  /** Stays while it is read again. */
  ends: Ends | null;
};

const keyOf = ({ last, timestamp }: ChatRow) => `${last.id} ${timestamp}`;
/** The notice of a pin takes the place of the last message, and answers nobody. */
const isPin = ({ last }: ChatRow) => last.contentType === pinType;

/**
 * Who wrote last in a chat, and which is the last message of the account there. The row of a
 * chat says it only of its last message: the rest is read from the messages, for the chats that
 * the list asks about.
 */
export class Answers {
  private readonly known = new Map<string, Known>();
  private queue: readonly ChatRow[] = [];
  private running = 0;
  /** One more for each change of the account. */
  private turn = 0;
  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  private readonly changed: () => void;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    changed: () => void,
  ) {
    this.call = call;
    this.changed = changed;
  }

  /** What failed is tried again. */
  change(): void {
    this.turn++;
  }

  /** Whether the last message is of the account. Undefined while nobody can tell. */
  lastIsOwn(chat: ChatRow): boolean | null | undefined {
    return isPin(chat)
      ? this.known.get(chat.jid)?.ends?.last
      : chat.last.fromMe;
  }

  /** The chats where the other person wrote last, the newest message first. */
  unanswered(chats: readonly ChatRow[]): ChatRow[] {
    return chats
      .filter((chat) => this.lastIsOwn(chat) === false)
      .sort((one, other) => other.saidAt! - one.saidAt!);
  }

  /** The last message of the account, null without any, and undefined while nobody can tell. */
  lastOwn(chat: ChatRow): string | null | undefined {
    if (!chat.last.fromMe || isPin(chat))
      return this.known.get(chat.jid)?.ends?.own;
    // Kept for when the person writes, so that the chat does not go and come back.
    const { id } = chat.last;
    this.known.set(chat.jid, {
      key: keyOf(chat),
      turn: this.turn,
      state: 'read',
      ends: { last: true, own: id },
    });
    return id;
  }

  /** Whether a read can still tell more than the row and what was read. */
  needs(chat: ChatRow, what: 'last' | 'own'): boolean {
    if (!isPin(chat) && (what === 'last' || chat.last.fromMe)) return false;
    const known = this.known.get(chat.jid);
    return (
      known?.key !== keyOf(chat) ||
      known.state === 'reading' ||
      (known.state === 'failed' && known.turn !== this.turn)
    );
  }

  /** Reads who wrote last, where the rows do not tell it. */
  readLast(chats: readonly ChatRow[]): void {
    this.read(chats.filter((chat) => this.needs(chat, 'last')));
  }

  /** Reads these chats, in this order. They take the place of what still waited. */
  read(chats: readonly ChatRow[]): void {
    this.queue = chats.filter((chat) => {
      const known = this.known.get(chat.jid);
      return known?.key !== keyOf(chat) || known.state !== 'reading';
    });
    while (this.running < lanes && this.queue.length) {
      const [chat, ...rest] = this.queue as [ChatRow, ...ChatRow[]];
      this.queue = rest;
      this.running++;
      void this.readOne(chat).finally(() => {
        this.running--;
        this.changed();
        this.read(this.queue);
      });
    }
  }

  private async readOne(chat: ChatRow): Promise<void> {
    const next: Known = {
      key: keyOf(chat),
      turn: this.turn,
      state: 'reading',
      ends: this.known.get(chat.jid)?.ends ?? null,
    };
    this.known.set(chat.jid, next);
    try {
      next.ends = await this.endsOf(chat.jid);
      next.state = 'read';
    } catch {
      next.state = 'failed';
    }
  }

  private async endsOf(jid: string): Promise<Ends> {
    let last: boolean | null = null;
    for (let offset = 0; offset < furthest;) {
      const limit = offset ? nextRead : firstRead;
      const data = await this.call({ command: 'messages', jid, limit, offset });
      const written = readMessages(data, jid).filter(
        (message) =>
          !message.edit && ['normal', 'waiting'].includes(kindOf(message)),
      );
      last ??= written[0]?.fromMe ?? null;
      const own = written.find(({ fromMe }) => fromMe);
      if (own) return { last, own: own.id ?? undefined };
      if (list(data).length < limit) return { last, own: null };
      offset += limit;
    }
    return { last, own: undefined };
  }
}
