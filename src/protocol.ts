import {
  chatKinds,
  contactJid,
  expectedAccount,
  internationalPhone,
  readableJid,
  recipientJid,
} from './identity.js';
import { callCommand } from './call-request.js';
import type { CallCommand } from './call-request.js';
import type { ContactChange } from './saved-contacts.js';
import type { ChatKind } from './identity.js';
import { contactName } from './contact-card.js';
import { contactChange, numberJid } from './contact-request.js';
import { CommandError } from './errors.js';
import type { ForwardSource } from './forward.js';
import {
  downloadRequest,
  favoriteRequest,
  mediaFile,
  stickerRequest,
  stickersRequest,
} from './media-request.js';
import type {
  DownloadRequest,
  FavoriteRequest,
  MediaRequest,
  StickerRequest,
  StickersRequest,
} from './media-request.js';
import { datedCommand, messageIncludes } from './message-days.js';
import type { DatedCommand, MessageInclude } from './message-days.js';
import { mentioning } from './mentions.js';
import type { Mentioned } from './mentions.js';
import { pairingCommand } from './pairing-request.js';
import type { PairingCommand } from './pairing-request.js';
import {
  ackWait,
  boolean,
  eventsWait,
  exactMessage,
  integer,
  list,
  messageSelector,
  queuedAnswer,
  unavailableAllowed,
  record,
  string,
} from './request-fields.js';
import type { AckWaitOption, MessageSelector } from './request-fields.js';

export { record };
export type { MessageSelector };

// 'not-true' matches false or unknown state: a triage queue must not drop
// conversations whose state the SDK never reported explicitly.
export type ChatStateFilter = boolean | 'unknown' | 'not-true';
export type ChatFilters = {
  unread?: ChatStateFilter;
  archived?: ChatStateFilter;
  observedOnly?: boolean;
  /** Only chats with a stored message from a person, as WhatsApp Web lists them. */
  withMessages?: boolean;
  /** Absent means every kind. */
  kinds?: ChatKind[];
  /** Over the socket only: the pinned chats, the last one pinned first. */
  pinned?: true;
};
/** How long a message stays pinned, as WhatsApp Web offers. */
const pinDurations = ['24h', '7d', 'forever'] as const;
export type PinDuration = (typeof pinDurations)[number];
/** Opt-in, read-only enrichment of chats rows. */
export const chatIncludes = [
  'contact',
  'last-message',
  'last-message-text',
] as const;
export type ChatInclude = (typeof chatIncludes)[number];
/** What `messages --has` lists, one at a time. */
const messageHas = ['media', 'documents', 'links'] as const;
export type MessageHas = (typeof messageHas)[number];

export function hasOf(value: unknown): MessageHas {
  const has = messageHas.find((name) => name === value);
  if (!has)
    throw new CommandError(
      'INVALID_ARGUMENT',
      `has must be one of: ${messageHas.join(', ')}`,
    );
  return has;
}

/** Profile pictures in one request: more than a screen of a list shows. */
const MAX_PICTURES = 50;
/** Parsing leaves it only in a command that waits, so no list of them is needed. */
export const ackWaitOf = (command: Command): number | undefined =>
  (command as AckWaitOption).waitAckMs;

/** One emoji, or the removal of the account's own reaction. Never both or neither. */
export type ReactionChoice = { emoji: string } | { remove: true };

export type Command =
  | {
      command:
        | 'status'
        | 'resync'
        | 'reconnect'
        | 'drop-connection'
        | 'stop'
        | 'observability';
    }
  | ({
      command: 'chats';
      limit: number;
      offset: number;
      include?: ChatInclude[];
    } & ChatFilters)
  | { command: 'chat'; jid: string }
  | { command: 'contact'; jid: string }
  | { command: 'contacts'; query: string; limit: number; offset: number }
  | { command: 'resolve'; phone: string }
  | {
      command: 'messages';
      jid: string;
      limit: number;
      offset: number;
      /** Present: messages after that ID or `next` (null: from the oldest), oldest first. */
      afterId?: string | null;
      /** Messages before that ID, or before the `next` of a page, newest first. */
      beforeId?: string;
      /** Only the messages that have it, newest first. */
      has?: MessageHas;
      include?: MessageInclude[];
    }
  | DatedCommand
  | { command: 'incoming'; jid: string; afterId: string | null; limit: number }
  | {
      command: 'search';
      query: string;
      jid?: string;
      limit: number;
      offset: number;
    }
  | { command: 'calls'; jid?: string; limit: number; offset: number }
  /** Over the socket only: the starred messages, of every chat or of one. */
  | { command: 'starred'; jid?: string; limit: number; offset: number }
  /** Over the socket only: the messages pinned in a chat, for everyone in it. */
  | { command: 'pinned-messages'; jid: string }
  /** Over the socket only: the small profile pictures that are here, and asks WhatsApp for the others. */
  | { command: 'profile-pictures'; jids: string[] }
  /** `members` also tells who is in it. */
  | { command: 'group'; jid: string; members?: true }
  /** A person in the account's contacts, as WhatsApp has them now. */
  | { command: 'saved-contact'; jid: string }
  | ({ command: 'save-contact'; key: string } & ContactChange)
  | {
      command: 'events';
      after: number;
      tail?: number;
      kind?: string;
      /** Over the socket only: with nothing to answer yet, how long to wait for it. */
      waitMs?: number;
      /** With `waitMs`: this client makes and answers calls while it waits. */
      takesCalls?: true;
    }
  | { command: 'request'; key: string }
  | { command: 'backup'; path: string; withMedia?: boolean }
  | { command: 'media'; action: 'status' | 'on' | 'off' }
  | { command: 'media'; action: 'delete-all'; confirmFiles: number }
  | PairingCommand
  | CallCommand
  | ({
      command: 'send';
      key: string;
      jid: string;
      text: string;
      quote?: MessageSelector;
      // Over the socket only: the CLI has no option for it.
    } & Mentioned &
      AckWaitOption)
  | ({
      command: 'send-file';
      key: string;
      jid: string;
      path: string;
      mime: string;
      caption: string;
    } & AckWaitOption)
  | (MediaRequest & AckWaitOption)
  | (StickerRequest & AckWaitOption)
  | ({
      /** Over the socket only: the CLI has no command for it. */
      command: 'forward';
      key: string;
      jid: string;
      source: ForwardSource;
    } & AckWaitOption)
  | ({
      command: 'send-contact';
      key: string;
      jid: string;
      name: string;
      phone: string;
    } & AckWaitOption)
  | ({
      command: 'react';
      key: string;
      jid: string;
      target: MessageSelector;
    } & ReactionChoice &
      AckWaitOption)
  | ({
      /** Over the socket only: the CLI has no command for it. */
      command: 'delete';
      key: string;
      jid: string;
      target: MessageSelector;
      /** `me`: on the account's own devices only. */
      for: 'everyone' | 'me';
    } & AckWaitOption)
  | {
      /** Over the socket only: the CLI has no command for it. */
      command: 'pin';
      key: string;
      jid: string;
      value: boolean;
      queued?: true;
    }
  | ({
      /** Over the socket only: the CLI has no command for it. */
      command: 'edit';
      key: string;
      jid: string;
      target: MessageSelector;
      text: string;
      /** Everyone that the new text mentions. Without it, those of the message still in it. */
      mentions?: string[];
    } & AckWaitOption)
  | {
      /** Over the socket only: the CLI has no command for it. */
      command: 'star';
      key: string;
      jid: string;
      target: MessageSelector;
      value: boolean;
    }
  | ({
      /** Over the socket only: the CLI has no command for it. */
      command: 'pin-message';
      key: string;
      jid: string;
      target: MessageSelector;
      value: boolean;
      duration?: PinDuration;
    } & AckWaitOption)
  | DownloadRequest
  | FavoriteRequest
  | StickersRequest
  | {
      command: 'archive' | 'mark-read';
      key: string;
      jid: string;
      value: boolean;
      /** Proceed only if this is the latest stored incoming message ID; null means none. */
      ifLatestIncoming?: string | null;
      /** Over the socket only, with the guard: messages without content do not refuse it. */
      allowUnavailable?: true;
      /** Over the socket only: answers once the change is saved, before WhatsApp confirms it. */
      queued?: true;
    };

export function object(value: unknown): Record<string, unknown> {
  const result = record(value);
  if (!result) throw new Error('Expected a JSON object');
  return result;
}

/** Journal kinds are fixed internal labels and SDK event names, e.g. messages.upsert. */
export const eventKind = /^[A-Za-z0-9._-]{1,64}$/;

function chatFilters(value: Record<string, unknown>): ChatFilters {
  const filters: ChatFilters = {};
  for (const flag of ['observedOnly', 'withMessages'] as const) {
    const set = value[flag];
    if (set === undefined) continue;
    if (typeof set !== 'boolean')
      throw new CommandError('INVALID_ARGUMENT', `${flag} must be boolean`);
    filters[flag] = set;
  }
  for (const field of ['unread', 'archived'] as const) {
    const state = value[field];
    if (state === undefined) continue;
    if (
      typeof state !== 'boolean' &&
      state !== 'unknown' &&
      state !== 'not-true'
    )
      throw new CommandError(
        'INVALID_ARGUMENT',
        `${field} must be true, false, unknown or not-true`,
      );
    filters[field] = state;
  }
  if (value.pinned !== undefined) {
    if (value.pinned !== true)
      throw new CommandError('INVALID_ARGUMENT', 'pinned must be true');
    filters.pinned = true;
  }
  if (value.kinds !== undefined)
    filters.kinds = list(value.kinds, 'kinds', chatKinds);
  return filters;
}

/** Every emoji Unicode recommends for interchange, each sequence as one match. */
const oneEmoji = new RegExp('^\\p{RGI_Emoji}$', 'v');

function reactionChoice(value: Record<string, unknown>): ReactionChoice {
  if (value.remove !== undefined && value.remove !== true)
    throw new CommandError('INVALID_ARGUMENT', 'remove must be true');
  if ((value.emoji === undefined) === (value.remove === undefined))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'Use exactly one of emoji or remove',
    );
  if (value.remove) return { remove: true };
  // A bare text-style character such as U+2764 is the same emoji without its
  // presentation selector; send the form phones send.
  const emoji = [value.emoji, `${String(value.emoji)}\uFE0F`].find(
    (form): form is string => typeof form === 'string' && oneEmoji.test(form),
  );
  if (typeof value.emoji !== 'string' || emoji === undefined)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'emoji must be exactly one emoji; use remove to take a reaction back',
    );
  return { emoji };
}

/** Lookup text for contacts: trimmed, at least two characters. */
function contactQuery(value: unknown): string {
  const query = string(value, 'query').trim();
  if ([...query].length < 2)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'query must have at least two characters',
    );
  return query;
}

function messageText(value: unknown): string {
  const text = string(value, 'text');
  if (Buffer.byteLength(text) > 65536)
    throw new CommandError('INVALID_ARGUMENT', 'text exceeds 64 KiB');
  return text;
}

/** A text, and who it mentions when it does not come as a string. */
function mentionedText(
  value: unknown,
  jid: string,
): { text: string } & Mentioned {
  const mentioned = mentioning(value, 'text', jid);
  return { ...mentioned, text: messageText(mentioned?.text ?? value) };
}

/** WhatsApp has no mention of everyone in an edit. */
function editedText(value: unknown, jid: string) {
  const { mentionsEveryone, ...edited } = mentionedText(value, jid);
  if (mentionsEveryone)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'An edit cannot mention everyone in the group',
    );
  return edited;
}

export function parseCommand(value: Record<string, unknown>): Command {
  switch (value.command) {
    case 'status':
    case 'resync':
    case 'reconnect':
    case 'drop-connection':
    case 'stop':
    case 'observability':
      return { command: value.command };
    case 'chats':
      return {
        command: 'chats',
        limit: integer(value.limit ?? 100, 1, 100),
        offset: integer(value.offset ?? 0, 0, Number.MAX_SAFE_INTEGER),
        ...chatFilters(value),
        ...(value.include === undefined
          ? {}
          : { include: list(value.include, 'include', chatIncludes) }),
      };
    case 'chat':
      return {
        command: value.command,
        jid: readableJid(string(value.jid, 'jid')),
      };
    case 'contact':
      return {
        command: value.command,
        jid: contactJid(string(value.jid, 'jid')),
      };
    case 'contacts':
      return {
        command: value.command,
        query: contactQuery(value.query),
        limit: integer(value.limit ?? 20, 1, 100),
        offset: integer(value.offset ?? 0, 0, Number.MAX_SAFE_INTEGER),
      };
    case 'resolve':
      return {
        command: value.command,
        phone: internationalPhone(string(value.phone, 'phone')),
      };
    case 'messages': {
      const after = value.afterId !== undefined;
      if (after && value.offset !== undefined && value.offset !== 0)
        throw new CommandError(
          'INVALID_ARGUMENT',
          'messages with afterId pages by afterId, not offset',
        );
      const before = value.beforeId !== undefined || value.has !== undefined;
      if (before && (after || (value.offset !== undefined && value.offset)))
        throw new CommandError(
          'INVALID_ARGUMENT',
          'messages with has or beforeId pages by beforeId, not offset or afterId',
        );
      return {
        command: 'messages',
        jid: readableJid(string(value.jid, 'jid')),
        limit: integer(value.limit ?? 20, 1, 100),
        offset: integer(value.offset ?? 0, 0, Number.MAX_SAFE_INTEGER),
        ...(after
          ? { afterId: messageSelector(value.afterId, 'afterId') }
          : {}),
        ...(value.beforeId === undefined
          ? {}
          : {
              beforeId: messageSelector(
                string(value.beforeId, 'beforeId'),
                'beforeId',
              )!,
            }),
        ...(value.has === undefined ? {} : { has: hasOf(value.has) }),
        ...(value.include === undefined
          ? {}
          : { include: list(value.include, 'include', messageIncludes) }),
      };
    }
    case 'messages-since':
    case 'message-days':
      return datedCommand(value);
    case 'search':
      return {
        command: value.command,
        query: string(value.query, 'query'),
        ...(value.jid === undefined
          ? {}
          : { jid: readableJid(string(value.jid, 'jid')) }),
        limit: integer(value.limit ?? 20, 1, 100),
        offset: integer(value.offset ?? 0, 0, Number.MAX_SAFE_INTEGER),
      };
    case 'calls':
    case 'starred':
      return {
        command: value.command,
        ...(value.jid === undefined
          ? {}
          : { jid: readableJid(string(value.jid, 'jid')) }),
        limit: integer(value.limit ?? 20, 1, 100),
        offset: integer(value.offset ?? 0, 0, Number.MAX_SAFE_INTEGER),
      };
    case 'pinned-messages':
      return {
        command: value.command,
        jid: readableJid(string(value.jid, 'jid')),
      };
    case 'profile-pictures': {
      const { jids } = value;
      if (!Array.isArray(jids) || !jids.length || jids.length > MAX_PICTURES)
        throw new CommandError(
          'INVALID_ARGUMENT',
          `jids must be a list of 1 to ${MAX_PICTURES} JIDs`,
        );
      return {
        command: value.command,
        jids: jids.map((jid) => recipientJid(string(jid, 'jids'))),
      };
    }
    case 'saved-contact':
      return { command: value.command, jid: numberJid(value) };
    case 'save-contact':
      return contactChange(value);
    case 'group': {
      const jid = recipientJid(string(value.jid, 'jid'));
      if (!jid.endsWith('@g.us'))
        throw new CommandError(
          'INVALID_ARGUMENT',
          'group requires an exact group JID',
        );
      if (value.members !== undefined && value.members !== true)
        throw new CommandError('INVALID_ARGUMENT', 'members must be true');
      return {
        command: value.command,
        jid,
        ...(value.members ? { members: true as const } : {}),
      };
    }
    case 'events': {
      const tail =
        value.tail === undefined
          ? undefined
          : integer(
              value.tail,
              1,
              100,
              'tail must be an integer from 1 to 100',
            );
      let kind: string | undefined;
      if (value.kind !== undefined) {
        if (typeof value.kind !== 'string' || !eventKind.test(value.kind))
          throw new CommandError(
            'INVALID_ARGUMENT',
            'kind must be an event kind such as connection or messages.upsert',
          );
        kind = value.kind;
      }
      return {
        command: value.command,
        after: integer(value.after ?? 0, 0, Number.MAX_SAFE_INTEGER),
        ...(tail === undefined ? {} : { tail }),
        ...(kind === undefined ? {} : { kind }),
        ...eventsWait(value),
      };
    }
    case 'request':
      return { command: value.command, key: string(value.key, 'key') };
    case 'backup':
      return {
        command: value.command,
        path: string(value.path, 'path'),
        ...(value.withMedia !== undefined &&
        boolean(value.withMedia, 'withMedia')
          ? { withMedia: true }
          : {}),
      };
    case 'pair-qr':
    case 'pair-code':
    case 'unlink':
    case 'relink':
      return pairingCommand(value.command, value);
    case 'call-start':
    case 'call-answer':
    case 'call-reject':
    case 'call-hangup':
    case 'call-mute':
    case 'call-audio':
      return callCommand(value.command, value);
    case 'send': {
      const jid = recipientJid(string(value.jid, 'jid'));
      return {
        command: value.command,
        jid,
        key: string(value.key, 'key'),
        ...mentionedText(value.text, jid),
        ...(value.quote === undefined
          ? {}
          : { quote: exactMessage(value.quote, 'quote') }),
        ...ackWait(value),
      };
    }
    case 'react':
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        target: exactMessage(value.target, 'target'),
        ...reactionChoice(value),
        ...ackWait(value),
      };
    case 'edit': {
      const jid = recipientJid(string(value.jid, 'jid'));
      return {
        command: value.command,
        jid,
        key: string(value.key, 'key'),
        target: exactMessage(value.target, 'target'),
        ...editedText(value.text, jid),
        ...ackWait(value),
      };
    }
    case 'star':
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        target: exactMessage(value.target, 'target'),
        value: boolean(value.value, 'value'),
      };
    case 'pin-message': {
      const duration = pinDurations.find((one) => one === value.duration);
      const pinned = boolean(value.value, 'value');
      if (pinned ? !duration : value.duration !== undefined)
        throw new CommandError(
          'INVALID_ARGUMENT',
          `A pin needs a duration (${pinDurations.join(', ')}), and an unpin takes none`,
        );
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        target: exactMessage(value.target, 'target'),
        value: pinned,
        ...(duration ? { duration } : {}),
        ...ackWait(value),
      };
    }
    case 'delete':
      if (value.for !== 'everyone' && value.for !== 'me')
        throw new CommandError(
          'INVALID_ARGUMENT',
          'for must be "everyone" or "me"',
        );
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        target: exactMessage(value.target, 'target'),
        for: value.for,
        ...(value.for === 'everyone' ? ackWait(value) : {}),
      };
    case 'send-file':
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        path: string(value.path, 'path'),
        mime: string(value.mime ?? 'application/octet-stream', 'mime'),
        caption:
          value.caption === undefined
            ? ''
            : typeof value.caption === 'string'
              ? value.caption
              : string(value.caption, 'caption'),
        ...ackWait(value),
      };
    case 'send-media':
      return { ...mediaFile(value), ...ackWait(value) };
    case 'send-sticker':
      return { ...stickerRequest(value), ...ackWait(value) };
    case 'forward': {
      const { jid, ...source } = record(value.source) ?? {};
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        source: {
          jid: recipientJid(string(jid, 'source.jid')),
          ...exactMessage(source, 'source'),
        },
        ...ackWait(value),
      };
    }
    case 'send-contact':
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        name: contactName(string(value.name, 'name')),
        phone: internationalPhone(string(value.phone, 'phone')),
        ...ackWait(value),
      };
    case 'media': {
      const { action, confirmFiles } = value;
      if (action === 'delete-all') {
        if (!Number.isSafeInteger(confirmFiles) || Number(confirmFiles) < 0)
          throw new CommandError(
            'INVALID_ARGUMENT',
            'confirmFiles must be the number of kept files',
          );
        return {
          command: value.command,
          action,
          confirmFiles: Number(confirmFiles),
        };
      }
      if (action !== 'status' && action !== 'on' && action !== 'off')
        throw new CommandError(
          'INVALID_ARGUMENT',
          'media action must be status, on, off or delete-all',
        );
      return { command: value.command, action };
    }
    case 'download':
      return downloadRequest(value);
    case 'stickers':
      return stickersRequest(value);
    case 'favorite-sticker':
      return favoriteRequest(value);
    case 'pin':
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        value: boolean(value.value, 'value'),
        ...queuedAnswer(value),
      };
    case 'archive':
    case 'mark-read': {
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        value: boolean(value.value, 'value'),
        ...(value.ifLatestIncoming !== undefined
          ? {
              ifLatestIncoming: messageSelector(
                value.ifLatestIncoming,
                'ifLatestIncoming',
              ),
            }
          : {}),
        ...unavailableAllowed(value),
        ...queuedAnswer(value),
      };
    }
    case 'incoming':
      return {
        command: value.command,
        jid: readableJid(string(value.jid, 'jid')),
        afterId:
          value.afterId === undefined
            ? null
            : messageSelector(value.afterId, 'afterId'),
        limit: integer(value.limit ?? 20, 1, 100),
      };
    default:
      throw new CommandError('INVALID_ARGUMENT', 'Unknown command');
  }
}

export class RequestError extends CommandError {
  constructor(
    readonly id: string | null,
    message: string,
    readonly action: string = 'unknown',
  ) {
    super('INVALID_ARGUMENT', message);
  }
}

type Request = { id: string; command: Command; expectAccount?: string };

export function parseRequest(line: string): Request {
  let id: string | null = null;
  let action = 'unknown';
  try {
    if (Buffer.byteLength(line) > 131072)
      throw new CommandError(
        'INVALID_ARGUMENT',
        'Request line exceeds 128 KiB',
      );
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new CommandError('INVALID_ARGUMENT', 'Invalid JSON request');
    }
    const value = record(parsed);
    if (!value)
      throw new CommandError('INVALID_ARGUMENT', 'Expected a JSON object');
    if (typeof value.command === 'string') action = value.command;
    id = string(value.id, 'id');
    if (id.length > 200)
      throw new CommandError('INVALID_ARGUMENT', 'id exceeds 200 characters');
    const expectAccount =
      value.expectAccount === undefined
        ? undefined
        : expectedAccount(string(value.expectAccount, 'expectAccount'));
    return {
      id,
      command: parseCommand(value),
      ...(expectAccount === undefined ? {} : { expectAccount }),
    };
  } catch (error) {
    throw new RequestError(
      id,
      error instanceof CommandError ? error.message : 'Invalid request',
      action,
    );
  }
}
