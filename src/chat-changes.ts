import type { ChatMutation, WAPatchCreate } from 'baileys';
import type { PendingChatState, Store } from './store.js';
import type {
  Operation,
  OwnReadCoverage,
  RequestRecord,
  StateOrder,
  UnreadMarker,
} from './store-types.js';

/** The changes that wait in the queue, and the only ones the runtime tries again by itself. */
export type ChangeOperation = Extract<
  Operation,
  { kind: 'archive' | 'mark-read' | 'pin' }
>;

/** What was known of the chat when its change was asked for (`chat-change/<key>`). */
type Asked = {
  sequence: number;
  at: number;
  /** Counts its age from here instead, since the clock went back to before `at`. */
  agesFrom?: number;
  latestIncoming: string | null;
  /** The change allowed that one without content, which with it keeps its ID and its place. */
  isUnavailable?: true;
  /** Incoming messages announced and not stored yet. */
  arriving: string[];
  /** Where the chat's own state stood, just after the intent. */
  state: string;
  /** The intent replaced another one, or a state that the server had only accepted. */
  replaced: boolean;
};

/**
 * The patches of one kind for one chat that may be in WhatsApp without an
 * answer (`chat-change-sent/<index>`), by the time they carry, and whose was the
 * last one that a sync brought: null for that of another device.
 */
type Sent = { patches: { key: string; at: number }[]; synced?: string | null };

/** More than any patch can still be on its way. */
const SENT_PATCHES = 50;

type Field = keyof PendingChatState;
const fieldOf = ({ kind }: ChangeOperation): Field | undefined =>
  kind === 'pin' ? undefined : kind === 'archive' ? 'archived' : 'unread';

const actions = {
  archive: 'archive',
  'mark-read': 'markChatAsRead',
  pin: 'pin_v1',
};

export type Change = { key: string; operation: ChangeOperation };

/** What the store keeps about the changes of chat state that wait to be confirmed. */
export class ChatChanges {
  constructor(private readonly store: Store) {}

  /** The changes that a previous run left waiting, in the order they were asked for. */
  waiting(): (Change & { attempts: number; agesFrom: number })[] {
    return this.store
      .ids('chat-change')
      .flatMap((key) => {
        const request = this.store.request(key);
        if (request?.queue?.status === 'queued') {
          const { sequence, at, agesFrom = at } = this.asked(key);
          return [
            {
              key,
              operation: request.operation as ChangeOperation,
              attempts: request.queue.attempts,
              sequence,
              agesFrom,
            },
          ];
        }
        // The answer came, and the runtime stopped before it closed the change.
        this.store.set('chat-change', key, null);
        return [];
      })
      .sort((a, b) => a.sequence - b.sequence);
  }

  private asked(key: string): Asked {
    return this.store.get<Asked>('chat-change', key)!;
  }

  private half(change: Change): string {
    const { patchJid } = this.store.request(change.key)!;
    return patchJid ?? change.operation.jid;
  }

  /** The JID that the record of this change names now. */
  target({ kind, jid }: ChangeOperation): string {
    return kind === 'pin'
      ? this.store.chatPins.recordJid(jid)
      : this.store.activeHalf(jid);
  }

  private arriving(jid: string): string[] {
    const halves = this.store.halves(jid);
    return this.store
      .ids('unstored-arrival')
      .filter((id) => halves.some((half) => id.startsWith(`${half} `)));
  }

  /** Moves when the archive, read or pin state of the person changes, but not when WhatsApp accepts a patch of this CLI. */
  private state({ kind, jid }: ChangeOperation): string {
    if (kind === 'pin') return this.store.chatPins.position(jid);
    const field = kind === 'archive' ? 'archived' : 'unread';
    return String(
      Math.max(
        ...this.store
          .halves(jid)
          .map(
            (half) =>
              this.store.get<StateOrder>('state-order', half)?.[field] ?? 0,
          ),
      ),
    );
  }

  private isUnobserved({ kind }: ChangeOperation, half: string): boolean {
    return Boolean(
      kind === 'archive'
        ? this.store.archiveIntentKey(half)
        : kind === 'mark-read' && this.store.readIntentKey(half),
    );
  }

  /** Before the intent is saved, which replaces what is in effect. */
  before({ key, operation }: Change, at: number): void {
    const { jid } = operation;
    const latest = this.store.latestIncoming(jid);
    this.store.set('chat-change', key, {
      sequence: (this.store.get<number>('chat-change-last', 'all') ?? 0) + 1,
      at,
      latestIncoming: latest?.id ?? null,
      ...(operation.kind !== 'pin' &&
      operation.allowUnavailable &&
      latest?.available === false
        ? { isUnavailable: true }
        : {}),
      arriving: this.arriving(jid),
      state: '',
      replaced: this.isUnobserved(operation, this.target(operation)),
    } satisfies Asked);
  }

  ageFrom({ key }: Change, agesFrom: number): void {
    this.store.set('chat-change', key, {
      ...this.asked(key),
      agesFrom,
    } satisfies Asked);
  }

  /** Right after it, in the same transaction. */
  after({ key, operation }: Change): void {
    const asked = this.asked(key);
    this.store.set('chat-change-last', 'all', asked.sequence);
    this.store.set('chat-change', key, {
      ...asked,
      state: this.state(operation),
    } satisfies Asked);
  }

  /** Whether a message came after the intent, stored or only announced, or the content of one that it allowed without. */
  hasNewIncoming({ key, operation: { jid } }: Change): boolean {
    const asked = this.asked(key);
    const latest = this.store.latestIncoming(jid);
    return (
      (latest?.id ?? null) !== asked.latestIncoming ||
      Boolean(asked.isUnavailable && latest?.available) ||
      this.arriving(jid).some((id) => !asked.arriving.includes(id))
    );
  }

  /**
   * What became of the chat's state since the intent: nothing, the value asked
   * for, or another one. A patch of this CLI whose answer was lost comes back in
   * a sync: that of this change shows that it arrived, and that of an earlier one
   * is older than this change, whose intent is then put back.
   */
  since(change: Change): 'unchanged' | 'as-asked' | 'changed' {
    const { key, operation } = change;
    const half = this.half(change);
    const field = fieldOf(operation);
    const { at, state } = this.asked(key);
    const id = `${actions[operation.kind]} ${half}`;
    const sent = this.store.get<Sent>('chat-change-sent', id);
    if (sent?.synced === key) return 'as-asked';
    const pending =
      field && this.store.get<PendingChatState>('pending-chat', half)?.[field];
    if (
      state === this.state(operation) &&
      (!field || (pending?.key === key && !pending.superseded))
    )
      // The phone read what was still to be marked as unread: its receipt alone says so.
      return operation.kind === 'mark-read' &&
        !operation.value &&
        this.store
          .halves(operation.jid)
          .some(
            (jid) =>
              (this.store.get<OwnReadCoverage>('own-read', jid)?.readAt ?? 0) >
              at / 1000,
          )
        ? 'changed'
        : 'unchanged';
    if (sent?.synced) {
      this.store.set('chat-change-sent', id, { patches: sent.patches });
      this.place(change, half);
      return 'unchanged';
    }
    const chat = this.store.chatView(operation.jid);
    const now =
      operation.kind === 'pin'
        ? this.store.chatPins.at(operation.jid) !== null
        : operation.kind === 'archive'
          ? chat?.archived
          : chat && chat.unread !== null
            ? !chat.unread
            : null;
    return now === operation.value ? 'as-asked' : 'changed';
  }

  /** The person's conversation can move to the other JID while the change waits. */
  followPerson(change: Change): void {
    const half = this.target(change.operation);
    if (half !== this.half(change)) this.place(change, half);
  }

  /** Puts the intent in effect on that half, as if it were asked for now. */
  private place(change: Change, half: string): void {
    const { key, operation } = change;
    this.store.transaction(() => {
      const previous = this.half(change);
      if (half !== previous) {
        this.dropIntent(change, previous);
        const { patchJid: _, ...request } = this.store.request(key)!;
        this.store.saveRequest({
          ...request,
          ...(half === operation.jid ? {} : { patchJid: half }),
        });
      }
      this.store.invalidateChatState(key, operation, half);
      this.store.set('chat-change', key, {
        ...this.asked(key),
        state: this.state(operation),
      } satisfies Asked);
    });
  }

  private dropIntent({ key, operation }: Change, half: string): boolean {
    const field = fieldOf(operation);
    const pending = this.store.get<PendingChatState>('pending-chat', half);
    if (!field || pending?.[field]?.key !== key) return false;
    delete pending[field];
    this.store.set(
      'pending-chat',
      half,
      Object.keys(pending).length ? pending : null,
    );
    if (
      field === 'unread' &&
      this.store.get<UnreadMarker>('unread-marker', half)?.key === key
    )
      this.store.set('unread-marker', half, null);
    return true;
  }

  /** Whether WhatsApp may have a patch for this state of the chat that never got an answer. */
  isUnanswered(change: Change): boolean {
    const id = `${actions[change.operation.kind]} ${this.half(change)}`;
    return Boolean(
      this.store.get<Sent>('chat-change-sent', id)?.patches.length,
    );
  }

  /** Before a patch leaves: a crash from here on keeps that it may have arrived. */
  sending(change: Change, attempts: number, patch: WAPatchCreate): void {
    const id = patch.index.slice(0, 2).join(' ');
    const at = Number(patch.syncAction.timestamp);
    this.store.transaction(() => {
      const { patches = [] } =
        this.store.get<Sent>('chat-change-sent', id) ?? {};
      this.store.set('chat-change-sent', id, {
        patches: [...patches, { key: change.key, at }].slice(-SENT_PATCHES),
      } satisfies Sent);
      this.update(change.key, { status: 'queued', attempts });
      if (attempts > 1)
        this.store.event('chat-change-retry', { key: change.key, attempts });
    });
  }

  private update(key: string, queue: RequestRecord['queue']): void {
    const { queue: _, ...request } = this.store.request(key)!;
    this.store.saveRequest({ ...request, ...(queue ? { queue } : {}) });
  }

  /** WhatsApp has nothing of the last patch, so it leaves no doubt behind. */
  notTaken(change: Change, attempts: number, again: boolean): void {
    const { key, operation } = change;
    const id = `${actions[operation.kind]} ${this.half(change)}`;
    this.store.transaction(() => {
      const sent = this.store.get<Sent>('chat-change-sent', id);
      if (sent) {
        const last = sent.patches.findLastIndex((patch) => patch.key === key);
        const patches = sent.patches.filter((_, n) => n !== last);
        // A sync that came with the refusal may have brought an earlier one.
        this.store.set(
          'chat-change-sent',
          id,
          patches.length || sent.synced ? { ...sent, patches } : null,
        );
      }
      const { queue: _, ...request } = this.store.request(key)!;
      this.store.saveRequest({
        ...request,
        queue: { status: 'queued', attempts },
        // Told only when nothing better comes right after it.
        errorObserved: request.errorObserved || !again,
      });
    });
  }

  /** What one patch came to. True when the server's answer proves it. */
  answered(change: Change, returned: boolean): boolean {
    const { key } = change;
    return this.store.transaction(() => {
      const request = this.store.request(key)!;
      if (returned) request.attempt = 'sdk-returned';
      // Of the last patch: an earlier one that failed says nothing once this one is accepted.
      request.errorObserved = !returned;
      const confirmed = request.appStateResponse?.status === 'version-matched';
      if (confirmed) {
        delete request.queue;
        this.store.set('chat-change', key, null);
        // The SDK saved the version of this patch, so no sync brings it back.
        // When it could not, a sync does, and it must not look like another device.
        if (returned) this.forgetSent(change);
      }
      this.store.saveRequest(request);
      this.store.event(
        returned ? 'operation-sdk-returned' : 'operation-uncertain',
        { key },
      );
      return confirmed;
    });
  }

  private close(change: Change): void {
    this.store.set('chat-change', change.key, null);
    this.forgetSent(change);
  }

  private forgetSent(change: Change): void {
    const id = `${actions[change.operation.kind]} ${this.half(change)}`;
    this.store.set('chat-change-sent', id, null);
  }

  retryAt(change: Change, attempts: number, nextAttemptAt?: number): void {
    this.update(change.key, {
      status: 'queued',
      attempts,
      ...(nextAttemptAt === undefined ? {} : { nextAttemptAt }),
    });
  }

  /** Ends a change that no patch confirmed. It is never tried again. */
  end(change: Change, queue: NonNullable<RequestRecord['queue']>): void {
    const { key, operation } = change;
    this.store.transaction(() => {
      this.update(key, queue);
      this.store.event('chat-change-ended', { key, ...queue });
      if (queue.status === 'observed') return this.close(change);
      const half = this.half(change);
      // Given up, it must not keep looking like a change on its way. What was
      // observed before it holds only when nothing can have changed it.
      if (
        this.dropIntent(change, half) &&
        (queue.attempts > 0 ||
          this.asked(key).replaced ||
          this.isUnanswered(change))
      )
        this.store.db
          .prepare(
            operation.kind === 'archive'
              ? "UPDATE chats SET json=json_set(json,'$.archived',NULL) WHERE jid=?"
              : "UPDATE chats SET json=json_set(json,'$.unreadCount',NULL,'$.markedAsUnread',NULL) WHERE jid=?",
          )
          .run(half);
      this.store.set('chat-change', key, null);
    });
  }
}

/** Recognizes, in what a sync brings, the CLI's own patches that got no answer. */
export function noteSyncedPatch(
  store: Pick<Store, 'get' | 'set'>,
  { index, syncAction: { value } }: ChatMutation,
): void {
  const id = index.slice(0, 2).join(' ');
  const sent = store.get<Sent>('chat-change-sent', id);
  if (!sent) return;
  const at = Number(value?.timestamp);
  store.set('chat-change-sent', id, {
    patches: sent.patches,
    synced: sent.patches.find((patch) => patch.at === at)?.key ?? null,
  } satisfies Sent);
}
