import {
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  toNumber,
} from 'baileys';
import type { AuthenticationCreds, WAMessage, WAMessageKey } from 'baileys';
import { isLid } from './identity.js';
import { messageParticipant } from './output.js';
import { isReactable } from './store-classify.js';
import { decode, decodeMessage, encode } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import type { StoredMessages } from './store-messages.js';
import { MESSAGE_PIN } from './store-schema.js';
import type { RequestRecord, StoreRecords } from './store-types.js';

/** `until` is null for a pin without an end. Both in milliseconds. */
export type MessagePin = { at: number; until: number | null };

/** What a pin or an unpin says: whether it pins, and which message. */
export type PinNotice = {
  value: boolean;
  /** As this account sees it; `fromMe` is null when the pin does not tell. */
  target: { id: string; fromMe: boolean | null; participant?: string };
};

type Change = MessagePin & {
  /** The message that the pin names. */
  target: string;
  /** Its stored rows: a person's two chats, or the history and the live one, can each have it. */
  copies: WAMessage[];
  pinned: boolean;
  /** Two changes of the same second. */
  sentAt: number;
};

type Source = Pick<StoreRecords, 'statement' | 'get'> &
  Pick<Contacts, 'halves'> &
  Pick<StoredMessages, 'visibleMessage' | 'deletion'>;

/** In the LID's chat, and with the author in the key, as WhatsApp names the message now. */
const namedFirst = ({ key: a }: WAMessage, { key: b }: WAMessage) =>
  Number(isLid(b.remoteJid!)) - Number(isLid(a.remoteJid!)) ||
  Number(!!b.participant) - Number(!!a.participant);

/** The pin or unpin that a message is. */
function pinOf(message: WAMessage) {
  const content = normalizeMessageContent(message.message)?.pinInChatMessage;
  if (!content) return undefined;
  // A stored one can have the name of the kind.
  const { PinInChatMessage } = proto.Message;
  const { key, type, senderTimestampMs } = PinInChatMessage.fromObject(content);
  const { PIN_FOR_ALL, UNPIN_FOR_ALL } = PinInChatMessage.Type;
  if (!key?.id || (type !== PIN_FOR_ALL && type !== UNPIN_FOR_ALL))
    return undefined;
  return {
    key: { ...key, id: key.id },
    value: type === PIN_FOR_ALL,
    sentAt: toNumber(senderTimestampMs ?? 0),
  };
}

/** Long enough for the server to answer a pin that this CLI just sent. */
const ANSWER_MS = 60_000;

const identity = ({ remoteJid, id, fromMe, participant }: WAMessageKey) =>
  encode([remoteJid, id, fromMe, participant || '']);

/**
 * The messages pinned in a chat, for everyone in it. A pin is itself a message,
 * so the stored ones are the record: the last of each target answers, until its
 * time is over. One of this CLI counts once the server accepted it.
 */
export class MessagePins {
  constructor(private readonly store: Source) {}

  /** The JIDs of the account. */
  private me(): string[] {
    const account = this.store.get<Pick<AuthenticationCreds, 'me'>>(
      'auth',
      'creds',
    )?.me;
    return [account?.id, account?.lid].flatMap((id) =>
      id ? jidNormalizedUser(id) : [],
    );
  }

  /** What a message pins or unpins, whatever became of it since. */
  notice(envelope: WAMessage): PinNotice | undefined {
    const pin = pinOf(envelope);
    const jid = envelope.key.remoteJid;
    if (!pin || !jid) return undefined;
    const me = this.me();
    const group = jid.endsWith('@g.us');
    const named = (fromMe: boolean | null, author?: string | null) => ({
      value: pin.value,
      target: {
        id: pin.key.id,
        fromMe,
        ...(group && fromMe === false && author
          ? { participant: jidNormalizedUser(author) }
          : {}),
      },
    });
    const stored = this.copies(envelope, pin.key, this.store.halves(jid), me);
    if (stored?.[0])
      return named(
        !!stored[0].key.fromMe,
        messageParticipant(stored[0]) ?? pin.key.participant,
      );
    // Not stored here, or it could be one of two: what the pin says itself.
    const author = pin.key.participant;
    if (author) return named(me.includes(jidNormalizedUser(author)), author);
    // A received one can name it as its sender sees it, or as this account does.
    if (!group) return named(envelope.key.fromMe ? !!pin.key.fromMe : null);
    if (!pin.key.fromMe) return named(null);
    return named(!!envelope.key.fromMe, messageParticipant(envelope));
  }

  /** The last pin of each message, while it lasts. */
  private live(jid: string, now: number): Change[] {
    const last = new Map<string, Change>();
    const halves = this.store.halves(jid);
    const me = this.me();
    for (const half of halves)
      for (const row of this.store
        .statement(
          `SELECT json FROM messages WHERE jid=? AND ${MESSAGE_PIN} ORDER BY timestamp,rowid`,
        )
        .all(half)) {
        const found = this.change(decodeMessage(String(row.json)), halves, me);
        if (!found) continue;
        const previous = last.get(found.target);
        if (
          !previous ||
          (found.at - previous.at || found.sentAt - previous.sentAt) >= 0
        )
          last.set(found.target, found);
      }
    return [...last.values()].filter(
      ({ pinned, until }) => pinned && (until === null || until > now),
    );
  }

  /** The pinned messages stored here and not deleted, the newest message first. */
  list(jid: string, now = Date.now()): WAMessage[] {
    const time = (message: WAMessage) =>
      toNumber(message.messageTimestamp ?? 0);
    return this.live(jid, now)
      .flatMap(({ copies }) => this.kept(copies)[0] ?? [])
      .sort((a, b) => time(b) - time(a))
      .map((message) => this.store.visibleMessage(message));
  }

  /** The pin of each message of a chat, by its key. */
  of(jid: string): (key: WAMessageKey) => MessagePin | undefined {
    const pins = new Map(
      this.live(jid, Date.now()).flatMap(({ copies, at, until }) =>
        this.kept(copies).map(({ key }) => [identity(key), { at, until }]),
      ),
    );
    return (key) => (pins.size ? pins.get(identity(key)) : undefined);
  }

  /** The IDs that take a place among those of the chat, also of messages not stored here. */
  taken(jid: string, now: number): string[] {
    return [
      ...this.live(jid, now).flatMap(({ target, copies }) =>
        !copies.length
          ? target
          : this.kept(copies).length
            ? copies[0]!.key.id!
            : [],
      ),
      ...this.waiting(jid, now),
    ];
  }

  private kept(copies: WAMessage[]): WAMessage[] {
    return copies.filter(({ key }) => !this.store.deletion(key));
  }

  /** The targets of pins that this CLI just sent, without an answer yet. */
  private waiting(jid: string, now: number): string[] {
    return this.store
      .statement(
        `SELECT json FROM requests WHERE json_extract(json,'$.operation.kind')='pin-message'
          AND json_extract(json,'$.acceptance')='unknown'`,
      )
      .all()
      .map((row) => decode<RequestRecord>(String(row.json)))
      .flatMap(({ operation, target, errorObserved }) =>
        operation.kind === 'pin-message' &&
        operation.value &&
        operation.at > now - ANSWER_MS &&
        !errorObserved &&
        target &&
        this.store.halves(jid).includes(target.jid)
          ? target.id
          : [],
      );
  }

  private change(
    envelope: WAMessage,
    halves: string[],
    me: string[],
  ): Change | undefined {
    const at = toNumber(envelope.messageTimestamp ?? 0) * 1000;
    const pin = pinOf(envelope);
    const { Status } = proto.WebMessageInfo;
    if (
      !pin ||
      // An own one that the server did not accept.
      (envelope.key.fromMe &&
        (envelope.status === Status.ERROR ||
          envelope.status === Status.PENDING))
    )
      return undefined;
    const copies = this.copies(envelope, pin.key, halves, me);
    if (!copies) return undefined;
    const seconds = toNumber(
      envelope.message?.messageContextInfo?.messageAddOnDurationInSecs ??
        normalizeMessageContent(envelope.message)?.messageContextInfo
          ?.messageAddOnDurationInSecs ??
        0,
    );
    return {
      target: copies[0] ? identity(copies[0].key) : pin.key.id,
      copies,
      pinned: pin.value,
      at,
      sentAt: pin.sentAt,
      until: seconds > 0 ? at + seconds * 1000 : null,
    };
  }

  /** The stored rows of the message that a pin names; undefined when its ID could be of two. */
  private copies(
    envelope: WAMessage,
    { id, fromMe, participant }: proto.IMessageKey,
    halves: string[],
    me: string[],
  ): WAMessage[] | undefined {
    const rows = halves
      .flatMap((half) =>
        this.store
          .statement('SELECT json FROM messages WHERE jid=? AND id=?')
          .all(half, id!)
          .map((row) => decodeMessage(String(row.json))),
      )
      .filter((row) => isReactable(row) || this.store.deletion(row.key));
    const author = participant ? jidNormalizedUser(participant) : '';
    const own = author
      ? me.includes(author)
      : // The key is as the sender of the pin sees it.
        !!fromMe === !!envelope.key.fromMe;
    const written = rows.filter((row) => !!row.key.fromMe === own);
    const group = envelope.key.remoteJid?.endsWith('@g.us');
    // The history can give the key as this account sees it, so in a direct chat
    // the direction only tells two messages with the same ID apart.
    if (!group && !author && !written.length) return this.sameAuthor(rows);
    if (own || !author || !group) return this.sameAuthor(written);
    const names = (row: WAMessage) =>
      this.store.halves(jidNormalizedUser(messageParticipant(row) ?? ''));
    const known = written.filter((row) => names(row).includes(author));
    if (known.length) return known.sort(namedFirst);
    // A number and a LID not known to be of one person: only when it is the only one.
    const unknown = written.filter(
      (row) => !names(row).some((name) => isLid(name) === isLid(author)),
    );
    return unknown.length < 2 ? unknown : undefined;
  }

  private sameAuthor(rows: WAMessage[]): WAMessage[] | undefined {
    const authors = new Set(
      rows.map((row) => {
        const [one = '', other = ''] = this.store.halves(
          row.key.fromMe || !row.key.remoteJid?.endsWith('@g.us')
            ? ''
            : jidNormalizedUser(messageParticipant(row) ?? ''),
        );
        return [one, other].sort().join(' ');
      }),
    );
    return authors.size < 2 ? rows.sort(namedFirst) : undefined;
  }
}
