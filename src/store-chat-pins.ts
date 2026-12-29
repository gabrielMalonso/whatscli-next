import type { ChatUpdate } from 'baileys';
import { isLid } from './identity.js';
import { byteCount } from './output.js';
import { decode } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import type { StoreRecords } from './store-types.js';

/** When the account pinned the chat, in milliseconds; null when it is not pinned. */
type PinTime = number | null;
type Pin = {
  at: PinTime;
  /** The version of the app state that brought the change; 0 for the history. */
  version: number;
  /** When the change was made, in milliseconds. */
  time: number;
  /** For a change of this CLI: where the last one that was not stood. */
  others?: string;
};

type Source = Pick<StoreRecords, 'statement' | 'get' | 'set'> &
  Pick<Contacts, 'halves' | 'knownPeer'>;

/** The app state gives milliseconds and the history seconds. */
function pinTime(value: ChatUpdate['pinned']): PinTime {
  const at = byteCount(value) ?? 0;
  return at === 0 ? null : at < 1e11 ? at * 1000 : at;
}

/** Whether `a` is the last of two changes. With equal ones, the half with the pin answers. */
const newer = (a: Pin, b: Pin) =>
  (a.version - b.version || a.time - b.time || (a.at ?? 0) - (b.at ?? 0)) >= 0;

/**
 * Which chats the account pinned. The server gives each change a version, also
 * to those of this CLI, so the order in which they arrive does not matter.
 * WhatsApp keeps one pin per person: a change on either half is of both.
 */
export class ChatPins {
  constructor(private readonly store: Source) {}

  private save(jid: string, pin: Pin): void {
    const halves = this.store.halves(jid);
    const named = this.recordJid(jid);
    // If the halves stop being one person, only one with a chat keeps the pin.
    const holder = [named, ...halves].find((half) => this.row(half)) ?? named;
    for (const half of halves)
      this.store.set(
        'chat-pin',
        half,
        half === holder ? pin : { ...pin, at: null },
      );
  }

  /** A pin or unpin of the app state: of another device, or of this CLI (`own`) once accepted. */
  changed(
    jid: string,
    value: boolean,
    version: number,
    time: number,
    own = false,
  ): void {
    const pin: Pin = { at: value ? time : null, version, time };
    if (own) pin.others = this.position(jid);
    const last = this.last(jid);
    if (!last || newer(pin, last)) this.save(jid, pin);
  }

  /** The history says what was pinned when it was made, and a zero says nothing. */
  history(jid: string, pinned: ChatUpdate['pinned']): void {
    const at = pinTime(pinned);
    if (at) this.changed(jid, true, 0, at);
  }

  /** WhatsApp has one chat per person, under the LID when both have one. */
  deleted(jid: string): void {
    const named = this.recordJid(jid);
    if (jid !== named && this.row(named)) {
      this.store.set('chat-pin', jid, null);
      return;
    }
    const last = this.last(jid);
    if (last)
      this.save(jid, { at: null, version: last.version, time: Date.now() });
  }

  private last(jid: string): Pin | undefined {
    return this.store
      .halves(jid)
      .flatMap(
        (half) =>
          this.store.get<Pin>('chat-pin', half) ?? this.unversioned(half) ?? [],
      )
      .reduce<Pin | undefined>(
        (last, pin) => (last && newer(last, pin) ? last : pin),
        undefined,
      );
  }

  private row(jid: string) {
    return this.store.statement('SELECT json FROM chats WHERE jid=?').get(jid);
  }

  /** What a database from before these records has. An unpin there has no time. */
  private unversioned(jid: string): Pin | undefined {
    const row = this.row(jid);
    const pinned = row && decode<ChatUpdate>(String(row.json)).pinned;
    const at = pinTime(pinned);
    if (at) return { at, version: 0, time: at };
    // WhatsApp unpins a person under the LID.
    return pinned === null && isLid(jid)
      ? { at: null, version: 0, time: Infinity }
      : undefined;
  }

  /** Null when the chat is not pinned, or WhatsApp never said. */
  at(jid: string): PinTime {
    return this.last(jid)?.at ?? null;
  }

  /** Moves with every change of the pin that another device made. */
  position(jid: string): string {
    const last = this.last(jid);
    return last ? (last.others ?? `${last.version} ${last.time}`) : '';
  }

  /** The JID that WhatsApp names in the record of a pin: the LID of a person, when it is known. */
  recordJid(jid: string): string {
    return isLid(jid) ? jid : (this.store.knownPeer(jid) ?? jid);
  }

  /** The JIDs of every pinned chat, with both halves of a person. */
  all(): string[] {
    return this.store
      .statement(
        `SELECT jid FROM chats WHERE json_extract(json,'$.pinned') IS NOT NULL
          UNION SELECT id FROM values_store WHERE category='chat-pin'`,
      )
      .all()
      .map(({ jid }) => String(jid))
      .filter((jid) => this.at(jid))
      .flatMap((jid) => this.store.halves(jid));
  }
}
