import { jidNormalizedUser, normalizeMessageContent, toNumber } from 'baileys';
import type { proto, WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import { isMessageEdit } from './message-edits.js';
import { messageParticipant } from './output.js';
import {
  inReadRange,
  isChatRow,
  isOwnRangeMessage,
  isRevocation,
  isSystemNotice,
} from './store-classify.js';
import { decodeMessage } from './store-codec.js';
import type { StoredMessages } from './store-messages.js';
import type { StoreRecords } from './store-types.js';

/**
 * Own messages stored up to this many seconds before a range's boundary
 * also enter it: the CLI stores its send clock, which can trail the server
 * stamp other devices see by a second.
 */
export const OWN_CLOCK_MARGIN_SECONDS = 2;

/** WhatsApp Web lists at most this many messages in a message range. */
const MESSAGE_RANGE_LIMIT = 1000;

const authorOf = (message: WAMessage): string | null => {
  const author = messageParticipant(message);
  return author ? jidNormalizedUser(author) : null;
};

/** The author a chat mutation range names; a group cannot cite an unknown one. */
function rangeAuthor(jid: string, message: WAMessage): string | null {
  const participant = authorOf(message);
  if (!message.key.fromMe && !participant && jid.endsWith('@g.us'))
    throw new CommandError(
      'PRECONDITION_FAILED',
      'An incoming group message in the message range has no recorded author; nothing was changed',
      { details: { reason: 'incomplete-message-key' } },
    );
  return participant;
}

/** An own edit is listed, but does not set the boundary. */
const isOwnEdit = (message: WAMessage): boolean =>
  message.key.fromMe === true && isMessageEdit(message);

const canCite = (jid: string, message: WAMessage): boolean =>
  !jid.endsWith('@g.us') || Boolean(authorOf(message));

type RangeMessage = proto.SyncActionValue.ISyncActionMessage;

/** A stored message: its JSON as it is, whatever deleted it. */
type Row = {
  stored: WAMessage;
  id: string;
  fromMe: boolean;
  timestamp: number;
};

const seconds = (message: WAMessage): number =>
  toNumber(message.messageTimestamp ?? 0);

/** What it needs from the store. */
type Source = Pick<StoreRecords, 'statement' | 'get'> &
  Pick<StoredMessages, 'visibleMessage' | 'deletion'>;

/** The messages that archiving a chat, or marking it as read or unread, cites. */
export class MessageRanges {
  constructor(private readonly store: Source) {}

  /** Older builds reordered equal-second rowids; keep the whole newest boundary. */
  chatMutationMessages(jid: string): WAMessage[] {
    return this.store
      .statement(
        `SELECT json FROM messages WHERE jid=? AND timestamp=(
          SELECT MAX(timestamp) FROM messages WHERE jid=?
        ) ORDER BY rowid DESC`,
      )
      .all(jid, jid)
      .map((row) => this.store.visibleMessage(decodeMessage(String(row.json))));
  }

  /** The rows of a chat from a second on, the newest first. */
  private *rows(jid: string, from: number): Generator<Row> {
    for (const row of this.store
      .statement(
        `SELECT id,timestamp,from_me,json FROM messages
          WHERE jid=? AND timestamp>=?
          ORDER BY timestamp DESC,rowid DESC`,
      )
      .iterate(jid, from))
      yield {
        stored: decodeMessage(String(row.json)),
        id: String(row.id),
        fromMe: Number(row.from_me) === 1,
        timestamp: Number(row.timestamp),
      };
  }

  /**
   * How a message left the chat: `everyone`, `account` (only for the account),
   * `chat` (with the whole chat), or not at all. One that only may have gone
   * with the chat counts as still there.
   */
  private removal(
    jid: string,
    stored: WAMessage,
  ): 'everyone' | 'account' | 'chat' | undefined {
    const deletion = this.store.deletion(stored.key);
    if (deletion?.source === 'revoke') return 'everyone';
    if (deletion?.source !== 'messages.delete') return undefined;
    const cleared = this.store.get<number>('chat-delete-boundary', jid) ?? 0;
    return deletion.observedAt! > cleared ? 'account' : 'chat';
  }

  /**
   * The message that a deletion for everyone took out. An administrator's of
   * another person's message changes nothing here, but WhatsApp Web applies it.
   */
  private original(
    jid: string,
    envelope: WAMessage,
  ): { fromMe: boolean; timestamp: number; id: string } | undefined {
    const id = normalizeMessageContent(envelope.message)?.protocolMessage?.key
      ?.id;
    if (!id || !canCite(jid, envelope)) return undefined;
    for (const row of this.store
      .statement(
        'SELECT timestamp,from_me,json FROM messages WHERE jid=? AND id=?',
      )
      .all(jid, id)) {
      const removal = this.removal(jid, decodeMessage(String(row.json)));
      const byAdministrator =
        !removal && jid.endsWith('@g.us') && !envelope.key.fromMe;
      if (removal === 'everyone' || byAdministrator)
        return {
          id,
          fromMe: Number(row.from_me) === 1,
          timestamp: Number(row.timestamp),
        };
    }
    return undefined;
  }

  /** The key that a range names; an own message goes without an unknown author. */
  private cite(jid: string, { stored, id, fromMe, timestamp }: Row) {
    const participant = rangeAuthor(jid, stored);
    return {
      key: {
        remoteJid: stored.key.remoteJid ?? jid,
        fromMe,
        id,
        ...(participant ? { participant } : {}),
      },
      timestamp,
    } satisfies RangeMessage;
  }

  /**
   * The messages at or after `last` as WhatsApp Web lists them, the own ones
   * from the clock margin before it. A message deleted for everyone is there
   * under the ID of its deletion, at its own time; under its own ID only when
   * no deletion of it is stored. Without the time of the original, a deletion
   * is left out. Then come those deleted only for the account, whatever their
   * kind, at the time of the message.
   */
  private listed(jid: string, last: number) {
    const incoming: RangeMessage[] = [];
    const own: RangeMessage[] = [];
    const forAccount: RangeMessage[] = [];
    const rows = [...this.rows(jid, last - OWN_CLOCK_MARGIN_SECONDS)];
    const replaced = new Set<string>();
    const add = (row: Row, fromMe: boolean): void => {
      if (fromMe) own.push(this.cite(jid, row));
      else if (row.timestamp === last && canCite(jid, row.stored))
        incoming.push(this.cite(jid, row));
    };
    for (const row of rows) {
      if (!isRevocation(row.stored)) continue;
      const original = this.original(jid, row.stored);
      if (!original) continue;
      replaced.add(`${original.fromMe} ${original.id}`);
      if (original.timestamp >= last - OWN_CLOCK_MARGIN_SECONDS)
        add({ ...row, timestamp: original.timestamp }, original.fromMe);
    }
    for (const row of rows) {
      const { stored, fromMe, id, timestamp } = row;
      if (replaced.has(`${fromMe} ${id}`)) continue;
      const removal = this.removal(jid, stored);
      if (removal === 'account') {
        if (timestamp >= last && (fromMe || canCite(jid, stored))) {
          const { key } = this.cite(jid, row);
          // The record of an own message names no author.
          if (fromMe) delete key.participant;
          forAccount.push({ key, timestamp });
        }
      } else if (
        removal === 'everyone'
          ? fromMe || canCite(jid, stored)
          : !removal && isChatRow(stored)
      )
        add(row, fromMe);
    }
    const newestFirst = (a: RangeMessage, b: RangeMessage) =>
      toNumber(b.timestamp!) - toNumber(a.timestamp!);
    return [...incoming, ...forAccount, ...own.sort(newestFirst)].slice(
      0,
      MESSAGE_RANGE_LIMIT,
    );
  }

  /**
   * The message range of an `archive` patch. Its boundary is the newest second,
   * whatever is in it, and it cites every message of that second and the own
   * ones up to `OWN_CLOCK_MARGIN_SECONDS` before it. WhatsApp Web ignores an
   * archive that leaves out a message it has in that second, where the server
   * may have put an own one that we stored earlier. As in a read range, a
   * message deleted for everyone goes under the ID of its deletion. The SDK
   * sends a ready range unchecked, so an incoming group message without an
   * author is refused here; the caller refuses a chat without a timestamped
   * message.
   */
  chatArchiveRange(jid: string): proto.SyncActionValue.ISyncActionMessageRange {
    const newest = this.chatMutationMessages(jid);
    const last = newest[0] ? seconds(newest[0]) : null;
    const originals = new Map<string, { id: string; timestamp: number }>();
    for (const { stored, id } of this.rows(
      jid,
      Math.max(1, (last ?? 0) - OWN_CLOCK_MARGIN_SECONDS),
    )) {
      const original = isRevocation(stored) && this.original(jid, stored);
      if (original) originals.set(id, original);
    }
    const replaced = new Set([...originals.values()].map(({ id }) => id));
    const messages = newest.map((message) => {
      const { key } = message;
      // History sync can carry a group author only on the message.
      const participant =
        key.fromMe || !jid.endsWith('@g.us')
          ? key.participant
          : rangeAuthor(jid, message);
      return {
        key: participant
          ? { ...key, participant: jidNormalizedUser(participant) }
          : key,
        timestamp: originals.get(key.id!)?.timestamp ?? seconds(message),
      };
    });
    const before = last
      ? this.listed(jid, last).filter(
          ({ key }) => !messages.some((cited) => cited.key.id === key!.id),
        )
      : [];
    return {
      lastMessageTimestamp: last,
      messages: [
        ...messages.filter(({ key }) => !replaced.has(key.id!)),
        ...before.filter(({ key }) => key!.fromMe),
      ],
    };
  }

  /**
   * The message range of a `read`/`unread` patch, as WhatsApp Web sends it: the
   * newest incoming message sets the boundary, also when it was deleted for
   * everyone and not when it was deleted only for the account, and `listed`
   * says what it cites. Without an incoming one the newest own message sets it.
   * `lastSystemMessageTimestamp` is the newest notice that is stored, when
   * later: some of WhatsApp Web's never come here. Null when the chat has no
   * message either way.
   */
  chatReadRange(
    jid: string,
  ): proto.SyncActionValue.ISyncActionMessageRange | null {
    let last: number | undefined;
    let system: number | undefined;
    for (const { stored, fromMe, timestamp } of this.rows(jid, 1)) {
      const removal = this.removal(jid, stored);
      if (!removal && isSystemNotice(stored)) system ??= timestamp;
      const isThere =
        removal === 'everyone'
          ? fromMe || canCite(jid, stored)
          : !removal && isChatRow(stored) && !isOwnEdit(stored);
      if (!isThere) continue;
      if (fromMe) last ??= timestamp;
      else {
        last = timestamp;
        break;
      }
    }
    // Also the one place that refuses an incoming message without an author.
    const covered = this.readCoverage(jid);
    last ??= covered?.timestamp;
    if (last === undefined) return null;
    return {
      lastMessageTimestamp: last,
      ...(system !== undefined && system > last
        ? { lastSystemMessageTimestamp: system }
        : {}),
      messages: this.listed(jid, last),
    };
  }

  /**
   * What a `read` covers here, which decides whether the chat counts as read
   * once accepted. It is not what the patch cites: a message deleted here, or a
   * pin, cannot be unread, so one that is written again takes nothing back. An
   * incoming group message among them without an author refuses the change.
   */
  readCoverage(jid: string): { timestamp: number; ids: string[] } | null {
    const covers = ({ stored, fromMe }: Row): boolean =>
      !fromMe &&
      (inReadRange(this.store.visibleMessage(stored)) ||
        (this.store.deletion(stored.key)?.source === 'revoke' &&
          canCite(jid, stored)));
    let last: number | undefined;
    for (const row of this.rows(jid, 1)) {
      if (covers(row)) {
        last = row.timestamp;
        break;
      }
    }
    if (last === undefined)
      for (const { stored, timestamp } of this.rows(jid, 1))
        if (isOwnRangeMessage(stored)) {
          last = timestamp;
          break;
        }
    if (last === undefined) return null;
    const ids: string[] = [];
    for (const row of this.rows(jid, last - OWN_CLOCK_MARGIN_SECONDS))
      if (row.fromMe || (row.timestamp === last && covers(row))) {
        rangeAuthor(jid, row.stored);
        ids.push(row.id);
      }
    return { timestamp: last, ids };
  }
}
