import { jidNormalizedUser, toNumber } from 'baileys';
import type { proto, WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import { messageParticipant } from './output.js';
import { inReadRange, isOwnRangeMessage } from './store-classify.js';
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

/** The author a chat mutation range names; a group cannot cite an unknown one. */
function rangeAuthor(jid: string, message: WAMessage): string | null {
  const author = messageParticipant(message);
  const participant = author ? jidNormalizedUser(author) : null;
  if (!message.key.fromMe && !participant && jid.endsWith('@g.us'))
    throw new CommandError(
      'PRECONDITION_FAILED',
      'An incoming group message in the message range has no recorded author; nothing was changed',
      { details: { reason: 'incomplete-message-key' } },
    );
  return participant;
}

/** What it needs from the store. */
type Source = Pick<StoreRecords, 'statement'> &
  Pick<StoredMessages, 'visibleMessage'>;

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

  /**
   * The message range of an `archive` patch: every message of the newest
   * second, and the own ones up to `OWN_CLOCK_MARGIN_SECONDS` before it.
   * WhatsApp Web ignores an archive that leaves out a message it has in that
   * second, where the server may have put an own one that we stored earlier.
   * The SDK sends a ready range unchecked, so an incoming group message
   * without an author is refused here; the caller refuses a chat without a
   * timestamped message.
   */
  chatArchiveRange(jid: string): proto.SyncActionValue.ISyncActionMessageRange {
    const newest = this.chatMutationMessages(jid);
    const last = toNumber(newest[0]?.messageTimestamp ?? 0);
    const ownBefore = this.store
      .statement(
        `SELECT json FROM messages WHERE jid=? AND from_me=1
          AND timestamp>0 AND timestamp>=? AND timestamp<?
          ORDER BY timestamp DESC,rowid DESC`,
      )
      .all(jid, last - OWN_CLOCK_MARGIN_SECONDS, last)
      .map((row) => decodeMessage(String(row.json)))
      .filter(isOwnRangeMessage);
    const messages = [...newest, ...ownBefore].map((message) => {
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
        timestamp: toNumber(message.messageTimestamp ?? 0),
      };
    });
    return { lastMessageTimestamp: messages[0]?.timestamp ?? null, messages };
  }

  /**
   * The message range of a `read`/`unread` patch, in WhatsApp Web's shape
   * (`constructMessageRange`): `lastMessageTimestamp` is the newest counted
   * incoming message, and `messages` lists the counted incoming messages of
   * that second and every own message from it on. WhatsApp Web discards a
   * mark whose range its own range encloses, and it stamps our sends with the
   * server's clock while we store the send clock, up to a second earlier; so
   * own messages stored up to `OWN_CLOCK_MARGIN_SECONDS` earlier enter too
   * (an extra one is harmless, a missing one is not). Without counted
   * incoming messages, the newest own message sets the boundary. Null when
   * the chat has no message either way.
   */
  chatReadRange(
    jid: string,
  ): proto.SyncActionValue.ISyncActionMessageRange | null {
    let last: number | null = null;
    for (const row of this.store
      .statement(
        'SELECT timestamp,json FROM messages WHERE jid=? AND from_me=0 AND timestamp>0 ORDER BY timestamp DESC',
      )
      .iterate(jid))
      if (
        inReadRange(this.store.visibleMessage(decodeMessage(String(row.json))))
      ) {
        last = Number(row.timestamp);
        break;
      }
    if (last === null)
      for (const row of this.store
        .statement(
          'SELECT timestamp,json FROM messages WHERE jid=? AND from_me=1 AND timestamp>0 ORDER BY timestamp DESC',
        )
        .iterate(jid))
        if (isOwnRangeMessage(decodeMessage(String(row.json)))) {
          last = Number(row.timestamp);
          break;
        }
    if (last === null) return null;
    const incoming: proto.SyncActionValue.ISyncActionMessage[] = [];
    const own: proto.SyncActionValue.ISyncActionMessage[] = [];
    for (const row of this.store
      .statement(
        'SELECT id,timestamp,from_me,json FROM messages WHERE jid=? AND timestamp>=? ORDER BY timestamp DESC,rowid DESC',
      )
      .all(jid, last - OWN_CLOCK_MARGIN_SECONDS)) {
      const timestamp = Number(row.timestamp);
      // Deletion redacts content; an own message keeps its kind for the range.
      const stored = decodeMessage(String(row.json));
      const fromMe = Number(row.from_me) === 1;
      if (
        fromMe
          ? !isOwnRangeMessage(stored)
          : timestamp !== last ||
            !inReadRange(this.store.visibleMessage(stored))
      )
        continue;
      const participant = rangeAuthor(jid, stored);
      (fromMe ? own : incoming).push({
        key: {
          remoteJid: stored.key.remoteJid ?? jid,
          fromMe,
          id: String(row.id),
          ...(participant ? { participant } : {}),
        },
        timestamp,
      });
    }
    return {
      lastMessageTimestamp: last,
      messages: [...incoming, ...own].slice(0, MESSAGE_RANGE_LIMIT),
    };
  }
}
