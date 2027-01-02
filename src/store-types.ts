import type { StatementSync } from 'node:sqlite';
import type { IdentitySource } from './identity.js';
import type { ForwardSource } from './forward.js';
import type { MediaKind } from './media-request.js';
import type { Mentioned } from './mentions.js';
import type {
  MessageSelector,
  ReactionChoice,
  PinDuration,
} from './protocol.js';
import type { QuoteSnapshot } from './quoted-text.js';
import type { ReactionTarget } from './reaction.js';
import type { ContactChange } from './saved-contacts.js';
import type { SendRoute } from './send-route.js';

/** What the parts of the store share: its rows, its journal and its transaction. */
export type StoreRecords = {
  transaction<T>(action: () => T): T;
  /** True while a transaction is open, whose changes may still be undone. */
  inTransaction(): boolean;
  statement(sql: string): StatementSync;
  get<T>(category: string, id: string): T | undefined;
  ids(category: string): string[];
  set(category: string, id: string, value: unknown): void;
  event(kind: string, value: unknown, at?: number): void;
  request(key: string): RequestRecord | undefined;
};

/**
 * Optional chat-mutation precondition, part of the immutable intent: the ID of
 * the latest locally stored incoming user message the caller saw, or null when
 * it saw none. Absent means unguarded.
 */
type IncomingGuard = {
  ifLatestIncoming?: string | null;
  /** The messages without content that were already there do not refuse it. */
  allowUnavailable?: true;
};

/**
 * available: false while the content could still arrive (undecrypted or missing, not deleted), and
 * for the notice of a message to be seen once, which never brings it.
 */
export type LatestIncoming = {
  id: string;
  timestamp: number | null;
  available: boolean;
  /**
   * Only on `latestIncoming`: set when another stored incoming message has a
   * newer timestamp. The field follows stored (arrival) order, so history sync
   * can store an older message last; it is still the ID a guard expects.
   */
  notNewestByTimestamp?: true;
};

export type IncomingRow = LatestIncoming & { json: string };

type SentSound = { sha256: string; bytes: number };
export type Operation =
  | ({
      kind: 'send';
      jid: string;
      text: string;
      quote?: MessageSelector;
    } & Mentioned)
  | {
      kind: 'send-file';
      jid: string;
      path: string;
      mime: string;
      caption: string;
      bytes: number;
      sha256: string;
    }
  | ({
      kind: 'send-media';
      jid: string;
      media: MediaKind;
      mime: string;
      caption: string;
      bytes: number;
      sha256: string;
      /** Only of a sticker sent from a file of the runtime's machine. */
      path?: string;
      fileName?: string;
      gif?: true;
      voice?: true;
      quote?: MessageSelector;
      /** Of a sticker that went with its sound. */
      sound?: SentSound;
      /** Somebody chose to send the picture alone. */
      withoutSound?: true;
    } & Mentioned)
  | {
      kind: 'forward';
      jid: string;
      source: ForwardSource;
      /** What was taken from the source: its text, or its file and caption. */
      text: string;
      score: number;
      mentions?: string[];
      media?: MediaKind;
      bytes?: number;
      sha256?: string;
      sound?: SentSound;
    }
  | {
      kind: 'send-contact';
      jid: string;
      name: string;
      phone: string;
      vcard: string;
    }
  | ({
      kind: 'react';
      jid: string;
      target: MessageSelector;
    } & ReactionChoice)
  | {
      kind: 'edit';
      jid: string;
      target: MessageSelector;
      text: string;
      /** The text is the caption of this kind of file. */
      media?: 'image' | 'video';
      /** Those that a client named, or those of the message that are still in the text. */
      mentions?: string[];
      /** When it was asked for: a newer edit wins over it. */
      at: number;
    }
  | {
      kind: 'pin-message';
      jid: string;
      target: MessageSelector;
      value: boolean;
      /** Only of a pin. */
      duration?: PinDuration;
      at: number;
    }
  | { kind: 'delete'; jid: string; target: MessageSelector; for: 'everyone' }
  | { kind: 'pin'; jid: string; value: boolean }
  | { kind: 'delete-for-me'; jid: string; target: MessageSelector }
  | { kind: 'star'; jid: string; target: MessageSelector; value: boolean }
  | {
      kind: 'favorite-sticker';
      value: boolean;
      /** Of the file of the sticker. */
      sha256: string;
      /** Only when it named a message that shows the sticker. */
      jid?: string;
      target?: MessageSelector;
    }
  /** A voice call; who it is for went to the engine under the LID. */
  | { kind: 'call'; jid: string }
  /** A person put in the account's contacts, or changed there. */
  | ({ kind: 'save-contact' } & ContactChange)
  | ({ kind: 'archive'; jid: string; value: boolean } & IncomingGuard)
  | ({ kind: 'mark-read'; jid: string; value: boolean } & IncomingGuard);

/** The part of the app state that the change of an operation goes to. */
export const collectionOf = ({ kind }: Operation) =>
  kind === 'save-contact'
    ? 'critical_unblock_low'
    : kind === 'delete-for-me' || kind === 'star'
      ? 'regular_high'
      : 'regular_low';

export function isSendOperation(operation: Operation): operation is Extract<
  Operation,
  {
    kind:
      | 'send'
      | 'send-file'
      | 'send-media'
      | 'forward'
      | 'send-contact'
      | 'react'
      | 'delete'
      | 'edit'
      | 'pin-message';
  }
> {
  return (
    operation.kind === 'send' ||
    operation.kind === 'send-file' ||
    operation.kind === 'send-media' ||
    operation.kind === 'forward' ||
    operation.kind === 'send-contact' ||
    actsOnMessage(operation)
  );
}

/** A send that is no message of its own: it changes one already in the chat. */
export const actsOnMessage = ({ kind }: Operation): boolean =>
  ['react', 'delete', 'edit', 'pin-message'].includes(kind);

export type RequestRecord = {
  key: string;
  operation: Operation;
  messageId: string | null;
  /** Only of a call, committed before its offer leaves: without it, no offer left. */
  readonly callId?: string;
  readonly route?: SendRoute;
  readonly quote?: QuoteSnapshot;
  /** The message reacted to, edited, starred, pinned or deleted, as its key went to the SDK. */
  readonly target?: ReactionTarget;
  /** The half of a proven person a mark patched, when not the JID it names. */
  readonly patchJid?: string;
  attempt: 'uncertain' | 'sdk-returned';
  acceptance: 'unknown' | 'server-ack';
  delivery: 'unknown' | 'delivered';
  read: 'unknown' | 'read';
  errorObserved: boolean;
  /** Present only with proof that the message never left; `attempt` stays `uncertain`. */
  notSent?:
    | 'upload-failed'
    | 'connection-lost'
    /** Only of a contact: somebody changed it meanwhile, or it could not be compared again. */
    | 'contact-changed'
    | 'contacts-busy'
    /** Only of a call: the engine gave it up before its offer. */
    | 'call-failed';
  appStateResponse?: {
    collection: 'regular_low' | 'regular_high' | 'critical_unblock_low';
    version: number;
    receivedAt: number;
  } & (
    | { status: 'version-matched'; serverVersion: number }
    | { status: 'response-received'; serverVersion?: number }
  );
  /**
   * Only of an `archive`, `mark-read` or `pin` that the server did not confirm:
   * it is still tried (`queued`), or how it ended. Never an acceptance.
   */
  queue?: ChangeStatus;
};

type ChangeStatus = {
  /** Patches that left; with none, WhatsApp was never asked. */
  attempts: number;
} & (
  | { status: 'queued'; nextAttemptAt?: number }
  /** WhatsApp showed the requested state before any patch was confirmed. */
  | { status: 'observed' }
  | { status: 'superseded'; supersededBy: string }
  | { status: 'stopped'; reason: string }
);

/**
 * An independent observation of the same field on the PN's known LID peer.
 * The PN chat itself is still unobserved; this only retires the requested
 * value from queue matching. It is not a server response or a PN observation.
 */
type PendingSuperseded = {
  jid: string;
  source: 'linked-peer-observation';
  mapping: 'known';
  observedAt: number;
};

type PendingIntent = {
  key: string;
  value: boolean;
  superseded?: PendingSuperseded;
};

export type PendingChatState = {
  archived?: PendingIntent;
  unread?: PendingIntent;
};

/**
 * Why a chat's `archived` value is in effect without an SDK observation.
 * WhatsApp never echoes this device's own app-state patch back to it, so an
 * accepted CLI patch is not followed by an observation. `server-accepted`: the
 * server version-matched this CLI archive/unarchive patch. `own-send`: with
 * the synced `unarchiveChats` setting enabled, the server acknowledged this
 * CLI message in the chat, which unarchives it as any later message does.
 * Any later SDK observation of the field replaces it.
 */
export type ArchiveBasis =
  | {
      source: 'server-accepted';
      key: string;
      value: boolean;
      serverVersion: number;
      at: number;
    }
  | {
      source: 'own-send';
      key: string;
      messageId: string;
      value: false;
      at: number;
    };

/** Public projection: `archived` already carries the value. */
export type ArchiveBasisOutput =
  | Omit<Extract<ArchiveBasis, { source: 'server-accepted' }>, 'value'>
  | Omit<Extract<ArchiveBasis, { source: 'own-send' }>, 'value'>;

/**
 * This CLI's newest `read` whose message range covers every counted incoming
 * message known here: the range it sent (`timestamp` is its boundary second,
 * `ids` the messages it lists) and `arrival`, the last stored-order position at
 * that moment. Dropped by the first evidence of something unread the range does
 * not cover, so its presence means none was seen. `accepted` is set once the
 * server version-matched the patch: the chat then counts as read.
 */
export type CliRead = {
  key: string;
  timestamp: number;
  ids: string[];
  arrival: number;
  accepted?: { serverVersion: number; at: number };
};

/** Why `unread: false` is in effect without an SDK observation. */
export type UnreadBasisOutput = {
  source: 'server-accepted';
  key: string;
  serverVersion: number;
  at: number;
};

/** Pending keys of a LID's known PN peer when a chat observation was captured. */
export type PeerPendingKeys = {
  jid: string;
} & Record<keyof PendingChatState, string | null>;

/**
 * Why a local chat row exists when no SDK chat or message observation has
 * established it: our own message, sent on a proven PN->LID route, was
 * acknowledged by the server for that exact LID. Says nothing about the
 * chat's archive/read state or about which thread a phone shows.
 */
export type ChatExistence = {
  source: 'send-route-server-ack';
  key: string;
  messageId: string;
  routeFrom: string;
  routeSource: 'baileys.executeUSyncQuery/lid';
  establishedAt: number;
};

/** One person's two JIDs, read as one conversation; `jid` names it in `chats`. */
export type Joined = { jid: string; jids: [lid: string, pn: string] };

/** Position of a chat's last read and archive changes among all chats' changes. */
export type StateOrder = Partial<Record<keyof PendingChatState, number>>;

/**
 * The other half of a known PN/LID pair. `observedChat`, `hasMessages` and
 * `activity` are that half's own; the rest answers for the joined conversation.
 */
export type LinkedPeer =
  | { mapping: 'unknown' | 'conflict'; jid: null }
  | {
      mapping: 'known';
      jid: string;
      observedChat: boolean;
      existence?: ChatExistence;
      hasMessages: boolean;
      activity: { timestamp: unknown; source: unknown } | null;
      unread: boolean | null;
      unreadBasis?: UnreadBasisOutput;
      archived: boolean | null;
      archivedBasis?: ArchiveBasisOutput;
      latestIncoming: LatestIncoming | null;
    };

/**
 * The newest own-device read receipts in a chat: the receipted incoming
 * messages at the newest receipted timestamp, and the latest read time.
 */
export type OwnReadCoverage = {
  timestamp: number;
  ids: string[];
  readAt: number;
};

/**
 * Where the number of unread messages starts: `total` were unread up to and
 * including `timestamp` (seconds), 0 for a read point. At that exact second only
 * `ids` are surely included, or every message when absent. `at` (milliseconds)
 * is when it was learned; for a history total, the newest message it was made
 * with. `doubt` makes the number a lower bound until a read goes past that
 * second. A total also keeps `after`, up to where the chat was read before it,
 * and `joined`, when it covers a person's two JIDs. `seen` is the read time of
 * the own receipt a seeded total already took into account.
 */
export type UnreadBase = {
  total: number;
  timestamp: number;
  ids?: string[];
  at: number;
  doubt?: number;
  after?: number;
  joined?: true;
  seen?: number;
};

/** Unread messages of a chat; `atLeast` when some may be missing from `count`. */
export type UnreadMessages = { count: number; atLeast?: true };

/** An own-device receipt whose incoming message is not stored yet. */
export type OrphanReceipt = {
  id: string;
  participant?: string;
  readAt: number;
};

/**
 * A manual unread marker: `-1`/`markedAsUnread` from another device, or this
 * CLI's own `unread`. `at` is when it took effect in milliseconds (the app-state
 * action time, this device's observation time, or the server response time of
 * the CLI's patch), or null while unknown.
 */
export type UnreadMarker = {
  source: 'app-state' | 'sdk-counter' | 'cli';
  at: number | null;
  key?: string;
};

/** The newest incoming message an SDK unread increment carried. */
export type CounterFrontier = { timestamp: number; ids: string[] };

export type ReadReconciliation = {
  status: 'insufficient-evidence';
  reason: 'manual-unread-marker-unconfirmed';
  source: 'own-device-receipt';
  scope: 'message';
  message: { id: string; timestamp: number };
  readAt: number;
  receivedAt: number;
};

export type SdkChatState = Partial<
  Record<
    'archived' | 'unread',
    {
      value: boolean;
      source: 'sdk-local-echo';
      requestKey: string;
      reportedAt: number;
    }
  >
>;

export type ActivitySource =
  | 'chat.conversationTimestamp'
  | 'chat.lastMsgTimestamp'
  | 'chat.lastMessageRecvTimestamp'
  | 'message.messageTimestamp'
  /** This CLI's own message, once accepted; its time, not the acceptance's. */
  | 'own-send';

export type ContactMetadata = Partial<
  Record<
    'name' | 'notify' | 'username' | 'verifiedName' | 'status',
    {
      value: string;
      source: IdentitySource;
      observedAt: number;
    }
  >
>;

export type ContactRecord = {
  jid: string;
  source: IdentitySource;
  observedAt: number;
  metadata: ContactMetadata;
};

/** Display fields, in display-hint order: the account's own name, business name, push name. */
export const labelFields = ['name', 'verifiedName', 'notify'] as const;

export type ContactLabel = {
  field: (typeof labelFields)[number];
  value: string;
  jid: string;
  source: IdentitySource;
  observedAt: number;
};

/** Lookup aid only: never a recipient identity, verification or authorization. */
export type ContactSummary = {
  phone: string | null;
  mapping: 'known' | 'unknown' | 'conflict';
  labels: ContactLabel[];
};
