import { jidNormalizedUser, normalizeMessageContent, toNumber } from 'baileys';
import type { proto, WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import { isLid } from './identity.js';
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
import { deletionJoin } from './store-sql.js';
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

/** A stored message, as it is and as it was before a deletion cleared it. */
type Row = {
  stored: WAMessage;
  before: WAMessage;
  id: string;
  fromMe: boolean;
  timestamp: number;
};

const seconds = (message: WAMessage): number =>
  toNumber(message.messageTimestamp ?? 0);

/** What it needs from the store. */
type Source = Pick<StoreRecords, 'statement' | 'get'> &
  Pick<StoredMessages, 'visibleMessage' | 'deletion'> & {
    halves(jid: string): string[];
  };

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
        `SELECT m.id,m.timestamp,m.from_me,m.json,d.audit_json FROM messages m
          ${deletionJoin}
          WHERE m.jid=? AND m.timestamp>=?
          ORDER BY m.timestamp DESC,m.rowid DESC`,
      )
      .iterate(jid, from)) {
      const stored = decodeMessage(String(row.json));
      yield {
        stored,
        before: row.audit_json ? decodeMessage(String(row.audit_json)) : stored,
        id: String(row.id),
        fromMe: Number(row.from_me) === 1,
        timestamp: Number(row.timestamp),
      };
    }
  }

  /** The rows that did not go with the whole chat, when it was last deleted. */
  private kept(jid: string, from: number): Generator<Row> {
    const through = this.store
      .halves(jid)
      // WhatsApp has one chat per person, under the LID.
      .filter((half) => half === jid || isLid(half))
      .map((half) =>
        Math.max(
          this.store.get<number>('chat-deleted-through', half) ?? 0,
          (this.store.get<number>('chat-delete-boundary', half) ?? 0) / 1000,
        ),
      );
    return this.rows(jid, Math.max(from, Math.floor(Math.max(...through)) + 1));
  }

  /**
   * How a message of a chat that is still there left it: for `everyone`, only
   * for the `account`, or not at all.
   */
  private removal(stored: WAMessage): 'everyone' | 'account' | undefined {
    const source = this.store.deletion(stored.key)?.source;
    if (source === 'revoke') return 'everyone';
    return source === 'messages.delete' ? 'account' : undefined;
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
      const removal = this.removal(decodeMessage(String(row.json)));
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
   * kind, at the time of the message: also a deletion, once deleted that way.
   */
  private listed(jid: string, last: number) {
    const incoming: RangeMessage[] = [];
    const own: RangeMessage[] = [];
    const forAccount: RangeMessage[] = [];
    const rows = [...this.kept(jid, last - OWN_CLOCK_MARGIN_SECONDS)];
    const replaced = new Set<string>();
    const add = (row: Row, fromMe: boolean): void => {
      if (fromMe) own.push(this.cite(jid, row));
      else if (row.timestamp === last && canCite(jid, row.stored))
        incoming.push(this.cite(jid, row));
    };
    const addForAccount = (row: Row): void => {
      const { stored, fromMe, timestamp } = row;
      if (timestamp < last || !(fromMe || canCite(jid, stored))) return;
      const { key } = this.cite(jid, row);
      // The record of an own message names no author.
      if (fromMe) delete key.participant;
      forAccount.push({ key, timestamp });
    };
    for (const row of rows) {
      if (!isRevocation(row.before)) continue;
      const original = this.original(jid, row.before);
      if (!original) continue;
      replaced.add(`${original.fromMe} ${original.id}`);
      const { timestamp } = original;
      if (this.removal(row.stored) === 'account')
        addForAccount({ ...row, timestamp });
      else if (timestamp >= last - OWN_CLOCK_MARGIN_SECONDS)
        add({ ...row, timestamp }, original.fromMe);
    }
    for (const row of rows) {
      const { stored, fromMe, id } = row;
      if (replaced.has(`${fromMe} ${id}`)) continue;
      const removal = this.removal(stored);
      if (removal === 'account') {
        if (!isRevocation(row.before)) addForAccount(row);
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
   * The message range of an `archive` patch. Its boundary is the newest second
   * with something other than a system notice, and it cites every message of
   * that second and the own ones up to `OWN_CLOCK_MARGIN_SECONDS` before it.
   * WhatsApp Web ignores an archive that leaves out a message it has in that second, where the server
   * may have put an own one that we stored earlier. As in a read range, a
   * message deleted for everyone goes under the ID of its deletion. The SDK
   * sends a ready range unchecked, so an incoming group message without an
   * author is refused here; the caller refuses a chat without a timestamped
   * message. A chat with only notices cites nothing, at the time of the newest.
   */
  chatArchiveRange(jid: string): proto.SyncActionValue.ISyncActionMessageRange {
    const newest: WAMessage[] = [];
    let last: number | null = null;
    let notice: number | null = null;
    // What went with a deleted chat only counts when nothing came after it.
    for (const rows of [this.kept(jid, 1), this.rows(jid, 1)]) {
      for (const { stored, timestamp } of rows) {
        if (isSystemNotice(stored)) {
          notice ??= timestamp;
          continue;
        }
        last ??= timestamp;
        if (timestamp < last) break;
        newest.push(this.store.visibleMessage(stored));
      }
      last ??= notice;
      if (last !== null) break;
    }
    const originals = new Map<string, { id: string; timestamp: number }>();
    for (const { before, id } of this.rows(
      jid,
      Math.max(1, (last ?? 0) - OWN_CLOCK_MARGIN_SECONDS),
    )) {
      const original = isRevocation(before) && this.original(jid, before);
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
    const margin = last
      ? this.listed(jid, last).filter(
          ({ key }) => !messages.some((cited) => cited.key.id === key!.id),
        )
      : [];
    return {
      lastMessageTimestamp: last,
      messages: [
        ...messages.filter(({ key }) => !replaced.has(key.id!)),
        ...margin.filter(({ key }) => key!.fromMe),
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
    // Deletions that were deleted only for the account took their originals along.
    const gone = new Set<string>();
    for (const row of this.kept(jid, 1)) {
      const { stored, before, id, fromMe, timestamp } = row;
      const removal = this.removal(stored);
      if (removal === 'account' && isRevocation(before)) {
        const original = this.original(jid, before);
        if (original) gone.add(`${original.fromMe} ${original.id}`);
      }
      if (gone.has(`${fromMe} ${id}`)) continue;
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
