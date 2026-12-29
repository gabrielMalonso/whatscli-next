import { basename } from 'node:path';
import {
  chatModificationToAppPatch,
  toNumber,
  USyncQuery,
  USyncUser,
} from 'baileys';
import type { Contact, WAPatchCreate, WASocket } from 'baileys';
import { contactCard } from './contact-card.js';
import {
  deletedKey,
  deletionTarget,
  ownDevicesPatch,
  ownDevicesTarget,
} from './delete-message.js';
import { editContent, editTarget } from './edit-message.js';
import { CommandError } from './errors.js';
import type { AppStatePatchResponse } from './app-state.js';
import type { RecoveryClock } from './health.js';
import { isLid } from './identity.js';
import { prepareFile } from './media.js';
import type { MediaService } from './media-service.js';
import { perform as performOperation } from './operations.js';
import { pinContent, pinningOf } from './pin-message.js';
import type { Command, MessageSelector } from './protocol.js';
import { prepareQuote, quotedMessage } from './quoted-text.js';
import {
  checkReactionGroup,
  reactionKey,
  reactionTarget,
  readGroup,
} from './reaction.js';
import { peerRecipientAttributes, unprovenRoute } from './send-route.js';
import type { SendRoute } from './send-route.js';
import { starPatch, starTarget } from './star-message.js';
import type { MediaSending } from './send-media.js';
import type { Operation, RequestRecord, Store } from './store.js';

/** What became of one execution, for its observability record. */
type Execution = { invoked: boolean; replay: boolean };

type WriteCommand = Extract<
  Command,
  {
    command:
      | 'send'
      | 'react'
      | 'delete'
      | 'edit'
      | 'pin'
      | 'star'
      | 'pin-message'
      | 'send-contact'
      | 'send-file'
      | 'send-media'
      | 'forward'
      | 'archive'
      | 'mark-read';
  }
>;

type Source = {
  store: Store;
  clock: Pick<RecoveryClock, 'now'>;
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
  sendChatPatch: (
    key: string,
    patch: WAPatchCreate,
    accepted?: (response: AppStatePatchResponse) => void,
  ) => Promise<AppStatePatchResponse>;
  /** Brings and sends the file, through the `perform` given. */
  sendMedia: (
    command: Extract<Command, { command: 'send-media' | 'forward' }>,
    perform: MediaSending['perform'],
  ) => ReturnType<MediaService['send']>;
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
  sendMedia,
}: Source) {
  function perform(
    state: Execution,
    ...args: Parameters<typeof performOperation>
  ): ReturnType<typeof performOperation> {
    args[6] = (phase) => {
      if (phase === 'invoke') state.invoked = true;
      else state.replay = true;
    };
    return performOperation(...args);
  }
  let pinning: Promise<unknown> = Promise.resolve();
  /** As WhatsApp Web does, or the chat would come back pinned. Never rejects. */
  async function unpinArchived(key: string, named: string): Promise<void> {
    if (!store.chatPins.at(named)) return;
    const jid = store.chatPins.recordJid(named);
    const token = owner();
    const { status } = await sendChatPatch(
      key,
      chatModificationToAppPatch({ pin: false }, jid),
      ({ version }) => store.chatPins.changed(jid, false, version, clock.now()),
    ).catch(() => ({ status: 'unknown' }));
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
    async route(jid: string): Promise<SendRoute> {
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
  /** Selects the quoted message; for an own one in a group, asks how the group names people. */
  function quotePreparation(
    jid: string,
    ref: MessageSelector,
    operation: Operation,
  ) {
    let byLid = false;
    const quote = () => prepareQuote(store, jid, ref, me(), byLid);
    if (!ref.fromMe || !jid.endsWith('@g.us')) return { quote };
    const prepare = async () => {
      quote();
      byLid = (await readGroup(connected(), jid)).addressingMode === 'lid';
      return operation;
    };
    return { quote, prepare };
  }
  function validateTarget(named: string, sending = false): void {
    if ((requireAllowedJid || allowedJid !== undefined) && named !== allowedJid)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Mutation requires the exact --test-jid / allowed recipient JID',
        { details: { reason: 'recipient-not-allowed' } },
      );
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
    connected();
  }
  return async function write(
    command: WriteCommand,
    state: Execution,
  ): Promise<unknown> {
    switch (command.command) {
      case 'send': {
        const quote = command.quote;
        const operation = {
          kind: 'send' as const,
          jid: command.jid,
          text: command.text,
          ...(quote ? { quote } : {}),
        };
        return perform(
          state,
          store,
          command.key,
          operation,
          () => validateTarget(command.jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            return connected().sendMessage(
              destination,
              { text: command.text, linkPreview: null },
              {
                messageId,
                ...(record.quote
                  ? { quoted: quotedMessage(record.quote) }
                  : {}),
                ...peerRecipient(record),
              },
            );
          },
          quote
            ? {
                ...sendPreparation,
                ...quotePreparation(command.jid, quote, operation),
              }
            : sendPreparation,
        );
      }
      case 'react': {
        const { jid } = command;
        const operation = {
          kind: 'react' as const,
          jid,
          target: command.target,
          ...('emoji' in command
            ? { emoji: command.emoji }
            : { remove: command.remove }),
        };
        const target = () => reactionTarget(store, jid, command.target);
        return perform(
          state,
          store,
          command.key,
          operation,
          () => validateTarget(jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            if (!record.target) throw new Error('Missing persisted target');
            return connected().sendMessage(
              destination,
              {
                react: {
                  // WhatsApp's removal is an empty text.
                  text: 'emoji' in command ? command.emoji : '',
                  key: reactionKey(record.target),
                },
              },
              { messageId, ...peerRecipient(record) },
            );
          },
          {
            ...sendPreparation,
            target,
            ...(jid.endsWith('@g.us')
              ? {
                  prepare: async () => {
                    target();
                    await checkReactionGroup(connected(), jid);
                    return operation;
                  },
                }
              : {}),
          },
        );
      }
      case 'star': {
        const { jid, target, value } = command;
        const find = () => starTarget(store, jid, target);
        return perform(
          state,
          store,
          command.key,
          { kind: 'star', jid, target, value },
          () => validateTarget(jid),
          async (_messageId, half) => {
            await sendChatPatch(command.key, starPatch(find(), half, value));
          },
          {
            ...sendPreparation,
            target: find,
            patchJid: () => store.chatPins.recordJid(jid),
          },
        );
      }
      case 'pin-message': {
        const pin = pinningOf(store, command, () => clock.now());
        return perform(
          state,
          store,
          command.key,
          pin.operation,
          () => {
            validateTarget(command.jid, true);
            pin.target();
          },
          async (messageId, destination, record) =>
            connected().sendMessage(
              destination,
              pinContent(record.operation, deletedKey(record.target!), me()),
              { messageId: messageId!, ...peerRecipient(record) },
            ),
          {
            ...sendPreparation,
            target: pin.target,
            prepare: () => pin.prepare(connected, me()),
            finish: pin.finish,
          },
        );
      }
      case 'delete': {
        const { jid, target } = command;
        if (command.for === 'me') {
          const find = () => ownDevicesTarget(store, jid, target);
          return perform(
            state,
            store,
            command.key,
            { kind: 'delete-for-me', jid, target },
            () => validateTarget(jid),
            async (_messageId, half) => {
              await sendChatPatch(command.key, ownDevicesPatch(find(), half));
            },
            {
              ...sendPreparation,
              target: () => find().target,
              patchJid: () => store.activeHalf(jid),
            },
          );
        }
        return perform(
          state,
          store,
          command.key,
          { kind: 'delete', jid, target, for: command.for },
          () => validateTarget(jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            if (!record.target) throw new Error('Missing persisted target');
            return connected().sendMessage(
              destination,
              { delete: deletedKey(record.target) },
              { messageId, ...peerRecipient(record) },
            );
          },
          {
            ...sendPreparation,
            target: () => deletionTarget(store, jid, target, clock.now()),
          },
        );
      }
      case 'edit': {
        const { jid, target, text } = command;
        const find = () => editTarget(store, jid, target, text, clock.now());
        const operation = { kind: 'edit' as const, jid, target, text, at: 0 };
        return perform(
          state,
          store,
          command.key,
          operation,
          () => {
            validateTarget(jid, true);
            // Nobody should wait for the route only to hear a refusal.
            find();
          },
          async (messageId, destination, record) =>
            connected().sendMessage(
              destination,
              editContent(record.operation, deletedKey(record.target!)),
              { messageId: messageId!, ...peerRecipient(record) },
            ),
          {
            ...sendPreparation,
            target: () => find().target,
            // Its time is the one other devices see: after the route.
            finish: () => {
              const { target: _, ...taken } = find();
              return { ...operation, ...taken };
            },
          },
        );
      }
      case 'send-contact': {
        const card = contactCard(command.name, command.phone);
        return perform(
          state,
          store,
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
          store,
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
        return sendMedia(command, ({ operation, check, prepare, invoke }) => {
          const quote =
            'quote' in command &&
            command.quote &&
            quotePreparation(command.jid, command.quote, operation);
          return perform(
            state,
            store,
            command.key,
            operation,
            () => {
              // Nobody should bring a file only to hear one of these.
              validateTarget(command.jid, true);
              if (quote) quote.quote();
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
              ...(quote ? { quote: quote.quote } : {}),
              prepare: async () => {
                if (quote) await quote.prepare?.();
                return prepare();
              },
            },
          );
        });
      case 'pin': {
        const { jid, value } = command;
        const run = () =>
          perform(
            state,
            store,
            command.key,
            { kind: 'pin', jid, value },
            () => {
              validateTarget(jid);
              if (value) checkPin(store, jid);
            },
            async (_messageId, half) => {
              await sendChatPatch(
                command.key,
                chatModificationToAppPatch({ pin: value }, half),
              );
            },
            {
              ...sendPreparation,
              patchJid: () => store.chatPins.recordJid(jid),
            },
          );
        if (!value || store.request(command.key)) return run();
        // One at a time, or two at once would both find the last place free.
        const done = pinning.then(run);
        pinning = done.catch(() => undefined);
        return done;
      }
      case 'archive':
      case 'mark-read': {
        const guard = command.ifLatestIncoming;
        const operation = {
          kind: command.command,
          jid: command.jid,
          value: command.value,
          ...(guard === undefined ? {} : { ifLatestIncoming: guard }),
        };
        // read/unread cite WhatsApp Web's range, or it discards the mark
        // (docs/decisions.md). Archive keeps the newest-second boundary.
        const messageRange = (jid: string) =>
          (command.command === 'mark-read' ? store.chatReadRange(jid) : null) ??
          store.chatArchiveRange(jid);
        let archived = false;
        const request = await perform(
          state,
          store,
          command.key,
          operation,
          // Runs for a new key only, synchronously before the intent is persisted
          // and the patch is built: nothing can be stored between check and use.
          () => {
            validateTarget(command.jid);
            if (guard !== undefined) {
              const latestIncoming = store.latestIncoming(command.jid);
              const newer = (latestIncoming?.id ?? null) !== guard;
              // Content still pending anywhere in the chat could be a reply the
              // caller has not read, even before the one it names.
              const unavailable = store.unavailableIncoming(command.jid);
              if (newer || unavailable.messages.length > 0) {
                const listed = store.newerIncoming(command.jid, guard);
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
                            next: `incoming --jid ${shellArg(command.jid)} --after ${shellArg(guard ?? 'none')}`,
                          }
                        : {}),
                      retry: `${mutationAction(command.command, command.value)} --jid ${shellArg(command.jid)} --key${command.key.startsWith('-') ? '=' : ' '}${shellArg(command.key)} --if-latest-incoming ${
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
            const half = store.activeHalf(command.jid);
            const last = store.chatMutationMessages(half)[0];
            if (!last || toNumber(last.messageTimestamp ?? 0) === 0)
              throw new CommandError(
                'PRECONDITION_FAILED',
                'A stored last message with timestamp is required',
                { details: { reason: 'no-timestamped-message' } },
              );
            // Refuses a group range with an incoming message of unknown author.
            messageRange(half);
          },
          async (_messageId, half) => {
            const lastMessages = messageRange(half);
            const token = owner();
            if (token && command.command === 'mark-read' && command.value)
              persistAs(token, () =>
                store.cliReads.trackReadRange(command.key, half, {
                  lastMessageTimestamp: lastMessages.lastMessageTimestamp,
                  ids: (lastMessages.messages ?? []).flatMap(
                    ({ key }) => key?.id ?? [],
                  ),
                }),
              );
            const modification =
              command.command === 'archive'
                ? { archive: command.value, lastMessages }
                : { markRead: command.value, lastMessages };
            const { status } = await sendChatPatch(
              command.key,
              chatModificationToAppPatch(modification, half),
            );
            archived =
              command.command === 'archive' &&
              command.value &&
              status === 'version-matched';
          },
          {
            ...sendPreparation,
            patchJid: () => store.activeHalf(command.jid),
          },
        );
        // The archive is done and recorded: this one does not hold its answer.
        if (archived) void unpinArchived(command.key, command.jid);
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
            // The SDK may resync over the network before sending the patch built
            // at the check; report a reply stored since, without claiming its effect.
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
  };
}

/** WhatsApp keeps at most three pinned chats, and never unpins one by itself. */
function checkPin(store: Store, jid: string): void {
  const refuse = (reason: string, message: string) => {
    throw new CommandError('PRECONDITION_FAILED', message, {
      details: { reason },
    });
  };
  if (store.chatView(jid)?.archived)
    refuse(
      'archived-chat',
      'An archived chat cannot be pinned; nothing was changed',
    );
  if (store.chatView(jid)?.pinnedAt) return;
  if (store.chats(100, 0, { pinned: true }).length >= 3)
    refuse(
      'too-many-pinned',
      'Three chats are already pinned; unpin one first. Nothing was changed',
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
