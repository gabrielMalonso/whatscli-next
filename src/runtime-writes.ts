import { basename } from 'node:path';
import {
  chatModificationToAppPatch,
  toNumber,
  USyncQuery,
  USyncUser,
} from 'baileys';
import type { Contact, WAPatchCreate, WASocket } from 'baileys';
import { callStart } from './call-start.js';
import { chatChangeQueue } from './chat-change-queue.js';
import type { ChangeRequest } from './chat-change-queue.js';
import type { Change, ChangeOperation } from './chat-changes.js';
import { contactCard } from './contact-card.js';
import { CommandError, refuse } from './errors.js';
import {
  checkEveryone,
  checkMentioned,
  groupForSend,
  oneSend,
} from './group-for-send.js';
import type { RecoveryClock } from './health.js';
import { isLid } from './identity.js';
import { prepareFile } from './media.js';
import type { MediaService } from './media-service.js';
import { mentionedIn } from './mentions.js';
import type { Mentioned } from './mentions.js';
import { perform as performOperation } from './operations.js';
import type { Command, MessageSelector } from './protocol.js';
import { prepareQuote, quotedMessage } from './quoted-text.js';
import { readGroup } from './reaction.js';
import type { ChatPatch } from './runtime-app-state.js';
import { messageWrites } from './runtime-message-writes.js';
import type {
  Execution,
  MessageCommand,
  PerformArgs,
} from './runtime-message-writes.js';
import type { SavedContacts } from './saved-contacts.js';
import { peerRecipientAttributes, unprovenRoute } from './send-route.js';
import type { SendRoute } from './send-route.js';
import type { Operation, RequestRecord, Store } from './store.js';

type WriteCommand =
  | MessageCommand
  | Extract<
      Command,
      {
        command:
          | 'send'
          | 'call-start'
          | 'pin'
          | 'send-contact'
          | 'save-contact'
          | 'send-file'
          | 'send-media'
          | 'send-sticker'
          | 'forward'
          | 'archive'
          | 'mark-read';
      }
    >;

/** What a send can cite of its chat. */
type Citing = { jid: string; quote?: MessageSelector } & Mentioned;

type Source = {
  store: Store;
  clock: RecoveryClock;
  /** When set, the only JID that a command may name. A mark can still patch the person's other JID. */
  allowedJid: string | undefined;
  /** Refuses every write while `allowedJid` is not set. */
  requireAllowedJid: boolean | undefined;
  /** The linked account. */
  me: () => Contact | undefined;
  /** The open socket, or a refusal. */
  connected: () => WASocket;
  /** The token of the current socket. */
  owner: () => object | undefined;
  /** Writes what a socket observed, unless another one already replaced it. */
  persistAs: (token: object, action: () => void) => void;
  sendChatPatch: (key: string, patch: WAPatchCreate) => Promise<unknown>;
  sendChanges: (changes: ChatPatch[]) => Promise<void>;
  /** The open connection, and whether an interrupted one comes back by itself. */
  link: Parameters<typeof chatChangeQueue>[0]['link'];
  comesBack: () => boolean;
  fatal: () => void;
  /** Brings and sends a file, and knows the favorite stickers. */
  media: Pick<MediaService, 'send' | 'learnSounds'>;
  savedContacts: Pick<SavedContacts, 'prepare' | 'write'>;
  calls: Parameters<typeof callStart>[0]['calls'];
};

/** The commands that send or mark something in a chat: each saves its intent before the SDK does it. */
export function chatWrites({
  store,
  clock,
  allowedJid,
  requireAllowedJid,
  me,
  connected,
  owner,
  persistAs,
  sendChatPatch,
  sendChanges,
  link,
  comesBack,
  fatal,
  media,
  savedContacts,
  calls,
}: Source) {
  function perform(
    state: Execution,
    ...args: PerformArgs
  ): ReturnType<typeof performOperation> {
    args[5] = (phase) => {
      if (phase === 'invoke') state.invoked = true;
      else state.replay = true;
    };
    return oneSend(() => performOperation(store, ...args));
  }
  /** As WhatsApp Web does, or the chat would come back pinned. Never rejects. */
  async function unpinArchived(key: string, named: string): Promise<void> {
    if (!store.chatPins.at(named)) return;
    const jid = store.chatPins.recordJid(named);
    const token = owner();
    let status = 'unknown';
    await sendChanges([
      {
        key,
        // Another device may have unpinned the chat, or taken it out of the archive.
        patch: () =>
          token &&
          owner() === token &&
          store.chatPins.at(named) &&
          store.chatView(named)?.archived !== false
            ? chatModificationToAppPatch({ pin: false }, jid)
            : undefined,
        accepted: ({ version }) =>
          store.chatPins.changed(jid, false, version, clock.now(), true),
        notTaken: () => {},
        done: (_error, response) => {
          if (response) status = response.status;
        },
      },
    ]);
    if (token)
      persistAs(token, () =>
        store.event('archived-chat-unpin', { key, jid, status }),
      );
  }
  // From the persisted intent: the operator's PN and the route pinned before invocation.
  const peerRecipient = (record: RequestRecord) =>
    peerRecipientAttributes(record.operation.jid, record.route);
  const sendPreparation = {
    pending: new Map<string, Promise<void>>(),
    /** `isSecret`: the journal does not tell of it. */
    async route(jid: string, isSecret = false): Promise<SendRoute> {
      const current = connected();
      let result: Awaited<ReturnType<WASocket['executeUSyncQuery']>>;
      try {
        result = await current.executeUSyncQuery(
          new USyncQuery()
            .withLIDProtocol()
            .withContext('background')
            .withUser(new USyncUser().withId(jid)),
        );
      } catch {
        return unprovenRoute(jid, clock.now(), 'query-failed');
      }
      const entry =
        result && Array.isArray(result.list) && result.list.length === 1
          ? result.list[0]
          : undefined;
      if (
        entry?.id !== jid ||
        typeof entry.lid !== 'string' ||
        !isLid(entry.lid)
      )
        return unprovenRoute(jid, clock.now(), 'invalid-response');
      const observedAt = clock.now();
      try {
        // The server's exact PN -> LID answer is identity evidence like any other
        // association: retained beside contradictions, never last-write-wins, so
        // mapping status stays computed from all evidence. Only this proven pair.
        store.transaction(() => {
          store.observeMapping(
            jid,
            entry.lid,
            'baileys.executeUSyncQuery/lid',
            observedAt,
          );
          if (!isSecret)
            store.event('route-mapping', {
              pn: jid,
              lid: entry.lid,
              source: 'baileys.executeUSyncQuery/lid',
            });
        });
      } catch (cause) {
        throw new CommandError(
          'LOCAL_STATE',
          'Route evidence could not be persisted; no send was attempted',
          { cause },
        );
      }
      return {
        status: 'proven',
        jid: entry.lid,
        source: 'baileys.executeUSyncQuery/lid',
        observedAt,
        limit: 'server-association-at-query-time',
      };
    },
  };
  /**
   * Selects the quoted message. In a group, asks once how it names people, for an own quoted
   * message, and who is in it, for a mention.
   */
  function preparation(
    { jid, quote: ref, mentions, mentionsEveryone }: Citing,
    operation: Operation,
  ) {
    let byLid = false;
    const quote = ref && (() => prepareQuote(store, jid, ref, me(), byLid));
    const prepare = async () => {
      quote?.();
      const group = await readGroup(connected(), jid);
      byLid = group.addressingMode === 'lid';
      if (mentions) checkMentioned(group, mentions);
      if (mentionsEveryone) checkEveryone(group, me());
      return operation;
    };
    return {
      ...(quote ? { quote } : {}),
      ...(jid.endsWith('@g.us') && (ref?.fromMe || mentions || mentionsEveryone)
        ? { prepare }
        : {}),
    };
  }
  /** Without a chat, only that the runtime may change something outside of one. */
  function validateTarget(named: string | undefined, sending = false): void {
    checkTarget(named, sending);
    connected();
  }
  function checkAllowed(named: string | undefined): void {
    if ((requireAllowedJid || allowedJid !== undefined) && named !== allowedJid)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Mutation requires the exact --test-jid / allowed recipient JID',
        { details: { reason: 'recipient-not-allowed' } },
      );
  }
  function checkTarget(named: string | undefined, sending: boolean): void {
    checkAllowed(named);
    if (named === undefined) return;
    // A send goes by the exact JID named. A mark needs the person's conversation,
    // which can be under the other JID.
    const jid = sending ? named : store.activeHalf(named);
    // A conversation known only from our acknowledged send on a proven route
    // is markable, not a new send target, and rests on that PN/LID pair.
    const existence = store.chatExistence(jid);
    if (store.chat(jid) && !(sending && existence)) {
      if (existence && store.hasMappingConflict(existence.routeFrom, jid))
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Conversation is known only from a send route whose PN/LID association is now conflicting; inspect it with details.next',
          {
            details: {
              reason: 'mapping-conflict',
              next: `contact --jid ${shellArg(jid)}`,
            },
          },
        );
    } else {
      if (!sending || store.recipientCheck(jid)?.status !== 'confirmed') {
        // Only a PN JID carries its own phone number; never derive one from a LID.
        const phone = sending
          ? /^(\d+)@s\.whatsapp\.net$/.exec(jid)?.[1]
          : undefined;
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Recipient requires an observed conversation or, for sending, persisted WhatsApp verification via resolve --phone',
          {
            details: {
              reason: 'recipient-not-observed',
              ...(phone ? { next: `resolve --phone +${phone}` } : {}),
            },
          },
        );
      }
      if (store.contactView(jid).mapping.status === 'conflict')
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Recipient has conflicting PN/LID associations; inspect them with details.next',
          {
            details: {
              reason: 'mapping-conflict',
              next: `contact --jid ${shellArg(jid)}`,
            },
          },
        );
    }
  }
  const writeToMessage = messageWrites({
    learnSounds: () => media.learnSounds(),
    store,
    clock,
    me,
    connected,
    sendChatPatch,
    perform,
    peerRecipient,
    sendPreparation,
    validateTarget,
  });
  const startCall = callStart({
    store,
    me,
    perform,
    sendPreparation,
    validateTarget,
    calls,
  });
  /** What WhatsApp gets for a change, from what is stored right now. */
  function changePatch({ key, operation }: Change, half: string) {
    const { kind, value } = operation;
    if (kind === 'pin') return chatModificationToAppPatch({ pin: value }, half);
    const lastMessages = messageRange(store, kind, half);
    const token = owner();
    if (token && kind === 'mark-read' && value) {
      const covered = store.ranges.readCoverage(half);
      persistAs(token, () =>
        store.cliReads.trackReadRange(key, half, {
          lastMessageTimestamp:
            covered?.timestamp ?? lastMessages.lastMessageTimestamp,
          ids:
            covered?.ids ??
            (lastMessages.messages ?? []).flatMap(({ key }) => key?.id ?? []),
        }),
      );
    }
    return chatModificationToAppPatch(
      kind === 'archive'
        ? { archive: value, lastMessages }
        : { markRead: value, lastMessages },
      half,
    );
  }
  const changes = chatChangeQueue({
    store,
    clock,
    link,
    sendChanges,
    sync: async () => connected().resyncAppState(['regular_low'], false),
    check({ key, operation }, moment, ahead) {
      const { kind, jid } = operation;
      checkTarget(jid, false);
      if (moment === 'answered' || (moment === 'queued' && !comesBack()))
        connected();
      if (kind === 'pin') {
        if (operation.value) checkPin(store, jid, moment, ahead);
        return;
      }
      checkGuard(store, key, operation);
      const half = store.activeHalf(jid);
      const last = store.ranges.chatMutationMessages(half)[0];
      if (!last || toNumber(last.messageTimestamp ?? 0) === 0)
        throw new CommandError(
          'PRECONDITION_FAILED',
          'A stored last message with timestamp is required',
          { details: { reason: 'no-timestamped-message' } },
        );
      // Refuses a group range with an incoming message of unknown author.
      messageRange(store, kind, half);
    },
    pinWaits: (jid, ahead) => pinWaits(store, jid, ahead),
    patch: changePatch,
    // The change is done and recorded: this one does not hold its answer.
    applied({ key, operation: { kind, jid, value } }) {
      if (kind === 'archive' && value) void unpinArchived(key, jid);
    },
    fatal,
  });
  async function change(request: ChangeRequest, state: Execution) {
    // Another command can be preparing a send with this key.
    const preparing = sendPreparation.pending.get(request.key);
    if (preparing) await preparing;
    return changes.request(request, state);
  }
  async function write(
    command: WriteCommand,
    state: Execution,
  ): Promise<unknown> {
    switch (command.command) {
      case 'send': {
        const { jid, text, quote } = command;
        const { mentions, mentionsEveryone } = command;
        const operation = {
          kind: 'send' as const,
          jid,
          text,
          ...mentionedIn(command),
          ...(quote ? { quote } : {}),
        };
        return perform(
          state,
          command.key,
          operation,
          () => validateTarget(jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            return connected().sendMessage(
              destination,
              {
                text,
                linkPreview: null,
                ...(mentions ? { mentions } : {}),
                ...(mentionsEveryone ? { mentionAll: true } : {}),
              },
              {
                messageId,
                ...(record.quote
                  ? { quoted: quotedMessage(record.quote) }
                  : {}),
                ...peerRecipient(record),
              },
            );
          },
          { ...sendPreparation, ...preparation(command, operation) },
        );
      }
      case 'call-start':
        return startCall(command, state);
      case 'react':
      case 'star':
      case 'favorite-sticker':
      case 'pin-message':
      case 'delete':
      case 'edit':
        return writeToMessage(command, state);
      case 'send-contact': {
        const card = contactCard(command.name, command.phone);
        return perform(
          state,
          command.key,
          {
            kind: 'send-contact',
            jid: command.jid,
            name: command.name,
            phone: command.phone,
            vcard: card.vcard,
          },
          () => validateTarget(command.jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            return connected().sendMessage(
              destination,
              { contacts: { displayName: card.displayName, contacts: [card] } },
              { messageId, ...peerRecipient(record) },
            );
          },
          sendPreparation,
        );
      }
      case 'save-contact': {
        const { command: kind, key, ...change } = command;
        const operation = { kind, ...change };
        let ready: Awaited<ReturnType<SavedContacts['prepare']>> | undefined;
        return perform(
          state,
          key,
          operation,
          () => {
            const { mapping } = store.contactView(change.jid);
            // A number that WhatsApp gave beside the LID needs no other proof.
            if (mapping.status !== 'known') validateTarget(change.jid, true);
            else checkAllowed(change.jid);
            connected();
          },
          () => savedContacts.write(key, change, ready!),
          {
            ...sendPreparation,
            prepare: async () => {
              ready = await savedContacts.prepare(change);
              return operation;
            },
          },
        );
      }
      case 'send-file': {
        let prepared: Buffer | undefined;
        const placeholder = {
          kind: 'send-file' as const,
          jid: command.jid,
          path: command.path,
          mime: command.mime,
          caption: command.caption,
          bytes: 0,
          sha256: '',
        };
        return perform(
          state,
          command.key,
          placeholder,
          () => validateTarget(command.jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            if (!prepared) throw new Error('Missing prepared file buffer');
            return connected().sendMessage(
              destination,
              {
                document: prepared,
                mimetype: command.mime,
                fileName: basename(command.path),
                caption: command.caption,
              },
              { messageId, ...peerRecipient(record) },
            );
          },
          {
            ...sendPreparation,
            prepare: async () => {
              const { buffer, bytes, sha256 } = await prepareFile(command.path);
              prepared = buffer;
              return { ...placeholder, bytes, sha256 };
            },
          },
        );
      }
      case 'forward':
      case 'send-media':
      case 'send-sticker':
        return media.send(command, ({ operation, check, prepare, invoke }) => {
          const cited = preparation(command, operation);
          return perform(
            state,
            command.key,
            operation,
            () => {
              // Nobody should bring a file only to hear one of these.
              validateTarget(command.jid, true);
              cited.quote?.();
              check?.();
            },
            (messageId, destination, record) =>
              invoke(messageId, destination, {
                messageId,
                ...(record.quote
                  ? { quoted: quotedMessage(record.quote) }
                  : {}),
                ...peerRecipient(record),
              }),
            {
              ...sendPreparation,
              ...cited,
              prepare: async () => {
                await cited.prepare?.();
                return prepare();
              },
            },
          );
        });
      case 'pin': {
        const { command: kind, key, jid, value, queued = false } = command;
        const operation = { kind, jid, value };
        return change({ key, operation, queued }, state);
      }
      case 'archive':
      case 'mark-read': {
        const { command: kind, key, jid, value, queued = false } = command;
        const guard = command.ifLatestIncoming;
        const operation: MarkOperation = {
          kind,
          jid,
          value,
          ...(guard === undefined ? {} : { ifLatestIncoming: guard }),
          ...(command.allowUnavailable ? { allowUnavailable: true } : {}),
        };
        const request = await change({ key, operation, queued }, state);
        const localChat = store.chatView(command.jid);
        const field = command.command === 'archive' ? 'archived' : 'unread';
        const pending = localChat?.pending[field];
        const basis =
          field === 'archived'
            ? localChat?.archivedBasis
            : localChat?.unreadBasis;
        const guardFeedback = () => {
          if (guard === undefined) return {};
          if ((localChat?.latestIncoming?.id ?? null) === guard)
            return { latestIncomingChanged: false };
          const listed = store.newerIncoming(command.jid, guard);
          return {
            latestIncomingChanged: true,
            newerIncoming: listed.messages,
            truncated: listed.truncated,
          };
        };
        return {
          request,
          feedback: {
            // A message can be stored while the patch is on its way: report one
            // stored since the check, without claiming its effect.
            ...guardFeedback(),
            serverResponse: request.appStateResponse?.status ?? 'unknown',
            stateObservation: pending
              ? pending.key === request.key
                ? 'pending'
                : 'superseded'
              : basis
                ? basis.key === request.key
                  ? 'accepted'
                  : 'superseded'
                : typeof localChat?.[field] === 'boolean'
                  ? 'available'
                  : 'unknown',
          },
          localChat,
        };
      }
    }
  }
  return { write, changes, groupForSend };
}

type MarkOperation = Extract<
  ChangeOperation,
  { kind: 'archive' | 'mark-read' }
>;

/**
 * read/unread cite WhatsApp Web's range, or it discards the mark
 * (docs/decisions.md). Archive has its boundary at the newest
 * second with something other than a system notice.
 */
const messageRange = (store: Store, kind: MarkOperation['kind'], jid: string) =>
  (kind === 'mark-read' ? store.ranges.chatReadRange(jid) : null) ??
  store.ranges.chatArchiveRange(jid);

/** Refuses over an incoming message that the caller did not read. */
function checkGuard(
  store: Store,
  key: string,
  {
    kind,
    jid,
    value,
    ifLatestIncoming: guard,
    allowUnavailable,
  }: MarkOperation,
): void {
  if (guard === undefined) return;
  const latestIncoming = store.latestIncoming(jid);
  const newer = (latestIncoming?.id ?? null) !== guard;
  // Content still pending anywhere in the chat could be a reply the
  // caller has not read, even before the one it names. One stored later is
  // `newer`, and so is an earlier one that gains its content.
  const unavailable = store.unavailableIncoming(jid);
  if (newer || (!allowUnavailable && unavailable.messages.length > 0)) {
    const listed = store.newerIncoming(jid, guard);
    throw new CommandError(
      'PRECONDITION_FAILED',
      newer
        ? 'Incoming messages were stored after the one this command names (stored order, not timestamp order); nothing was changed. Read them with details.next, then retry as details.retry'
        : 'An incoming message in this chat has no readable content yet; nothing was changed. Wait for its content, then retry as details.retry',
      {
        details: {
          precondition: 'if-latest-incoming',
          reason: newer ? 'newer-incoming' : 'unavailable-incoming',
          expected: guard,
          expectedStored: listed.expectedStored,
          latestIncoming,
          newerIncoming: listed.messages,
          truncated: listed.truncated,
          unavailableIncoming: unavailable.messages,
          unavailableTruncated: unavailable.truncated,
          coverage: 'local',
          // The key is unused, so the same key retries; <last-listed-id> is the last ID
          // that next (paged while truncated) printed. With no incoming message, none.
          ...(newer
            ? {
                next: `incoming --jid ${shellArg(jid)} --after ${shellArg(guard ?? 'none')}`,
              }
            : {}),
          retry: `${mutationAction(kind, value)} --jid ${shellArg(jid)} --key${key.startsWith('-') ? '=' : ' '}${shellArg(key)} --if-latest-incoming ${
            latestIncoming === null
              ? 'none'
              : newer
                ? '<last-listed-id>'
                : shellArg(guard ?? 'none')
          }`,
        },
      },
    );
  }
}

/** WhatsApp keeps at most three pinned chats, and never unpins one by itself. */
const PINNED_CHATS = 3;

const isPin = ({ kind, value }: ChangeOperation) => kind === 'pin' && value;

/** The pinned chats, each by the JID its record names, once the changes in `ahead` are done too. */
function pinnedChats(store: Store, ahead: ChangeOperation[]): Set<string> {
  const named = (jid: string) => store.chatPins.recordJid(jid);
  const pinned = new Set(
    store.chats(100, 0, { pinned: true }).map(({ jid }) => named(jid)),
  );
  for (const { kind, jid, value } of ahead)
    if (kind === 'pin' && value) pinned.add(named(jid));
    else if (kind === 'pin' || (kind === 'archive' && value))
      pinned.delete(named(jid));
  return pinned;
}

/** One asked for with an answer needs a place now; one that waits, when its turn comes. */
function checkPin(
  store: Store,
  jid: string,
  moment: 'answered' | 'queued' | 'sent',
  ahead: ChangeOperation[],
): void {
  if (store.chatView(jid)?.archived)
    refuse(
      'archived-chat',
      'An archived chat cannot be pinned; nothing was changed',
    );
  const isFull = (changes: ChangeOperation[]) => {
    const pinned = pinnedChats(store, changes);
    return (
      pinned.size >= PINNED_CHATS && !pinned.has(store.chatPins.recordJid(jid))
    );
  };
  if (
    (moment === 'answered' && isFull([])) ||
    // In one request, only the pins count: the unpin of an archive goes after it.
    isFull(moment === 'sent' ? ahead.filter(isPin) : ahead)
  )
    refuse(
      'too-many-pinned',
      'Three chats are already pinned; unpin one first. Nothing was changed',
    );
}

/** Whether a change asked for before this pin decides if it can be made. */
function pinWaits(store: Store, jid: string, ahead: ChangeOperation[]) {
  const named = store.chatPins.recordJid(jid);
  return (
    ahead.some(
      (change) =>
        change.kind === 'archive' &&
        store.chatPins.recordJid(change.jid) === named,
    ) ||
    (pinnedChats(store, ahead.filter(isPin)).size >= PINNED_CHATS &&
      pinnedChats(store, ahead).size < PINNED_CHATS)
  );
}

/** One shell word: plain IDs and JIDs stay bare, anything else is single-quoted. */
function shellArg(value: string): string {
  return /^[\w@.:+-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The CLI action that sends this chat mutation, for command templates in refusals. */
function mutationAction(kind: 'archive' | 'mark-read', value: boolean): string {
  if (kind === 'archive') return value ? 'archive' : 'unarchive';
  return value ? 'read' : 'unread';
}
