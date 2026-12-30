import type { Contact, WAPatchCreate, WASocket } from 'baileys';
import {
  deletionTarget,
  ownDevicesPatch,
  ownDevicesTarget,
} from './delete-message.js';
import { editContent, editTarget } from './edit-message.js';
import { checkMentioned } from './group-for-send.js';
import type { RecoveryClock } from './health.js';
import type { perform as performOperation } from './operations.js';
import { pinContent, pinningOf } from './pin-message.js';
import type { Command } from './protocol.js';
import {
  checkReactionGroup,
  reactionKey,
  reactionTarget,
  readGroup,
} from './reaction.js';
import type { peerRecipientAttributes } from './send-route.js';
import { starPatch, starTarget } from './star-message.js';
import { favoritePatch, stickerToFavorite } from './sticker-favorite.js';
import type { RequestRecord, Store } from './store.js';

/** What became of one execution, for its observability record. */
export type Execution = { invoked: boolean; replay: boolean };

export type MessageCommand = Extract<
  Command,
  {
    command:
      'react' | 'delete' | 'edit' | 'star' | 'pin-message' | 'favorite-sticker';
  }
>;

type Perform = typeof performOperation;
/** What `perform` takes after the store. */
export type PerformArgs =
  Parameters<Perform> extends [Store, ...infer Rest] ? Rest : never;

/** What every write of the runtime shares: see `chatWrites`. */
type Source = {
  store: Store;
  clock: Pick<RecoveryClock, 'now'>;
  me: () => Contact | undefined;
  connected: () => WASocket;
  sendChatPatch: (key: string, patch: WAPatchCreate) => Promise<unknown>;
  /** Waits a little for a reading that tells of the sounds of the favorites. */
  learnSounds: () => Promise<void>;
  perform: (state: Execution, ...args: PerformArgs) => ReturnType<Perform>;
  peerRecipient: (
    record: RequestRecord,
  ) => ReturnType<typeof peerRecipientAttributes>;
  /** The same object as the other writes, or one key could be used twice at once. */
  sendPreparation: Pick<NonNullable<PerformArgs[4]>, 'pending' | 'route'>;
  validateTarget: (named: string | undefined, sending?: boolean) => void;
};

/** The commands that act on one message of a chat, or on the sticker of one. */
export function messageWrites({
  store,
  clock,
  me,
  connected,
  sendChatPatch,
  learnSounds,
  perform,
  peerRecipient,
  sendPreparation,
  validateTarget,
}: Source) {
  return async function write(
    command: MessageCommand,
    state: Execution,
  ): Promise<RequestRecord> {
    switch (command.command) {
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
      case 'favorite-sticker': {
        const { key, value } = command;
        const chat = 'target' in command ? command.jid : undefined;
        const operation = {
          kind: 'favorite-sticker' as const,
          value,
          ...('target' in command
            ? { sha256: '', jid: command.jid, target: command.target }
            : { sha256: command.sticker }),
        };
        let sticker: Awaited<ReturnType<typeof stickerToFavorite>> | undefined;
        return perform(
          state,
          key,
          operation,
          () => validateTarget(chat),
          async () => {
            await sendChatPatch(
              key,
              favoritePatch(sticker!, value, me()?.id, clock.now()),
            );
          },
          {
            ...sendPreparation,
            prepare: async () => {
              sticker = await stickerToFavorite(store, command, learnSounds);
              // By a hash it stays as it was asked for, so that the key is of the same request.
              return 'target' in command
                ? { ...operation, sha256: sticker.sha256 }
                : operation;
            },
          },
        );
      }
      case 'pin-message': {
        const pin = pinningOf(store, command, () => clock.now());
        return perform(
          state,
          command.key,
          pin.operation,
          () => {
            validateTarget(command.jid, true);
            pin.target();
          },
          async (messageId, destination, record) =>
            connected().sendMessage(
              destination,
              pinContent(record.operation, reactionKey(record.target!), me()),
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
          command.key,
          { kind: 'delete', jid, target, for: command.for },
          () => validateTarget(jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            if (!record.target) throw new Error('Missing persisted target');
            return connected().sendMessage(
              destination,
              { delete: reactionKey(record.target) },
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
        const { jid, target, text, mentions } = command;
        const find = () => editTarget(store, jid, target, text, clock.now());
        const named = mentions ? { mentions } : {};
        const operation = {
          kind: 'edit' as const,
          jid,
          target,
          text,
          ...named,
          at: 0,
        };
        return perform(
          state,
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
              editContent(record.operation, reactionKey(record.target!)),
              { messageId: messageId!, ...peerRecipient(record) },
            ),
          {
            ...sendPreparation,
            target: () => find().target,
            ...(mentions
              ? {
                  prepare: async () => {
                    // Whom the message mentions already can have left the group since.
                    const { mentions: before = [] } = find();
                    const added = mentions.filter(
                      (one) => !before.includes(one),
                    );
                    if (added.length)
                      checkMentioned(await readGroup(connected(), jid), added);
                    return operation;
                  },
                }
              : {}),
            // Its time is the one other devices see: after the route.
            finish: () => {
              const { target: _, ...taken } = find();
              return { ...operation, ...taken, ...named };
            },
          },
        );
      }
    }
  };
}
