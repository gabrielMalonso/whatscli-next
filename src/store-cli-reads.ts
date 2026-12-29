import { toNumber } from 'baileys';
import type { WAMessage } from 'baileys';
import type { ChatViews } from './store-chats.js';
import { chatUnreadSql, unreadWeight } from './store-classify.js';
import { decodeMessage } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import type { ReadEvidence } from './store-evidence.js';
import type { MessageHistory } from './store-history.js';
import type { StoredMessages } from './store-messages.js';
import type {
  CliRead,
  CounterFrontier,
  PendingChatState,
  SdkChatState,
  StoreRecords,
} from './store-types.js';
import type { UnreadNumber } from './store-unread.js';

/** What it needs from the store. */
type Source = Pick<
  StoreRecords,
  'transaction' | 'statement' | 'get' | 'set' | 'event'
> &
  Pick<Contacts, 'halves'> &
  Pick<StoredMessages, 'visibleMessage'> &
  Pick<MessageHistory, 'hasIncoming'> &
  Pick<ChatViews, 'unreadBasis'> & {
    evidence: ReadEvidence;
    unreadNumber: Pick<UnreadNumber, 'accepted'>;
    /** Sets the value, or removes it when nothing is left in it. */
    setOrClear(category: string, id: string, value: object): void;
  };

/**
 * The reads this CLI asks for (`cli-read/<jid>`): the range one covers, its
 * acceptance by the server, and what ends it.
 */
export class CliReads {
  constructor(private readonly store: Source) {}

  /**
   * Remembers the range a `read` is about to send, so its acceptance can count
   * as read. Not when the CLI knows of a counted incoming message the range
   * cannot answer for: one counted or announced but not stored, or one without
   * a timestamp. That read stays pending until an observation.
   */
  trackReadRange(
    key: string,
    jid: string,
    range: {
      lastMessageTimestamp?: Parameters<typeof toNumber>[0];
      ids: string[];
    },
  ): void {
    const timestamp = toNumber(range.lastMessageTimestamp ?? 0);
    const unknown =
      timestamp <= 0 ||
      this.store
        .statement(
          `SELECT 1 FROM values_store WHERE category='unstored-arrival'
          AND id>?1||' ' AND id<?1||'!' LIMIT 1`,
        )
        .get(jid) !== undefined ||
      this.store.evidence.unstoredInState(jid).length > 0 ||
      this.store
        .get<CounterFrontier>('counter-frontier', jid)
        ?.ids.some((id) => !this.store.hasIncoming(jid, id)) ||
      this.store
        .statement(
          'SELECT json FROM messages WHERE jid=? AND from_me=0 AND timestamp<=0',
        )
        .all(jid)
        .some(({ json }) =>
          unreadWeight(this.store.visibleMessage(decodeMessage(String(json)))),
        ) ||
      this.store.evidence.unstoredInPeer(jid, timestamp);
    const arrival = Number(
      this.store
        .statement('SELECT MAX(sequence) AS sequence FROM message_arrivals')
        .get()?.sequence ?? 0,
    );
    this.store.set(
      'cli-read',
      jid,
      unknown
        ? null
        : ({ key, timestamp, ids: range.ids, arrival } satisfies CliRead),
    );
  }

  /**
   * As `Store.acceptArchive`, for a `read`: the server stored the patch, and an
   * observation often never follows. Other devices apply it only to the messages
   * its range covers, so it counts only while `cli-read` still stands: nothing
   * unread outside that range was seen since it was sent.
   */
  acceptRead(
    key: string,
    jid: string,
    response: { serverVersion: number; receivedAt: number },
  ): boolean {
    const pending = this.store.get<PendingChatState>('pending-chat', jid);
    const read = this.store.get<CliRead>('cli-read', jid);
    if (
      !pending?.unread ||
      pending.unread.superseded ||
      // A newer intent or an observation has already dropped or replaced it.
      read?.key !== key
    )
      return false;
    const accepted = {
      serverVersion: response.serverVersion,
      at: response.receivedAt,
    };
    delete pending.unread;
    this.store.setOrClear('pending-chat', jid, pending);
    this.store.set('cli-read', jid, { ...read, accepted } satisfies CliRead);
    this.store.unreadNumber.accepted(jid, read);
    this.store.event('chat-read-effective', {
      jid,
      ...this.store.unreadBasis(jid),
    });
    return true;
  }

  /**
   * Ends this CLI's `read`: something it does not cover may be unread. Before
   * the server's response, the intent stays pending; after it, the chat returns
   * to what was observed, except that an older zero is no longer known to hold.
   */
  dropCliRead(jid: string): void {
    const accepted = this.store.unreadBasis(jid);
    this.store.set('cli-read', jid, null);
    if (!accepted) return;
    const sdkReported =
      this.store.get<SdkChatState>('sdk-chat-state', jid) ?? {};
    delete sdkReported.unread;
    this.store.setOrClear('sdk-chat-state', jid, sdkReported);
    this.forgetObservedZero(jid);
  }

  /** Makes an observed zero unknown: something newer may be unread. */
  forgetObservedZero(jid: string): void {
    this.store
      .statement(
        `UPDATE chats SET json=json_set(json,'$.unreadCount',NULL,'$.markedAsUnread',NULL)
        WHERE jid=? AND ${chatUnreadSql('json')}=0`,
      )
      .run(jid);
  }

  checkCliRead(message: WAMessage): void {
    const jid = message.key.remoteJid;
    if (!jid) return;
    // A read answers for the whole person, whichever half the message is in.
    for (const half of this.store.halves(jid)) {
      const read = this.store.get<CliRead>('cli-read', half);
      if (read && this.store.evidence.outsideRead(read, message))
        this.dropCliRead(half);
    }
  }

  /**
   * One-off repair, run once per data directory when the runtime starts: puts
   * in effect the `read` patches the server accepted while an older build kept
   * them pending, through `acceptRead`. A chat wrongly shown as read hides a
   * message, so any doubt leaves the intent pending. One transaction with its
   * completion marker; sends nothing. The journal gets the counts per reason,
   * never a chat.
   */
  repairAcceptedReads(): void {
    const marker = 'accepted-reads';
    if (this.store.get<unknown>('store-repair', marker) !== undefined) return;
    this.store.transaction(() => {
      const candidates = this.store.evidence
        .acceptedIntents('unread')
        .filter(({ intent }) => !intent.value);
      const ranges = this.store.evidence.journaledReadRanges(candidates);
      const doubts = this.store.evidence.acceptedReadDoubts(candidates, ranges);
      const skipped: Record<string, number> = {};
      let accepted = 0;
      for (const { jid, intent, response } of candidates) {
        let doubt = doubts.get(jid);
        if (!doubt) {
          this.trackReadRange(intent.key, jid, ranges.get(intent.key)!);
          if (this.acceptRead(intent.key, jid, response)) accepted++;
          else doubt = 'unknown-message';
        }
        if (doubt) skipped[doubt] = (skipped[doubt] ?? 0) + 1;
      }
      const result = { accepted, skipped };
      if (candidates.length)
        this.store.event('accepted-reads-repaired', result);
      this.store.set('store-repair', marker, { at: Date.now(), ...result });
    });
  }
}
