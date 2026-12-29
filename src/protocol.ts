import {
  chatKinds,
  contactJid,
  expectedAccount,
  internationalPhone,
  recipientJid,
} from './identity.js';
import type { ChatKind } from './identity.js';
import { contactName } from './contact-card.js';
import { CommandError } from './errors.js';
import type { ForwardSource } from './forward.js';
import { mediaFile } from './media-request.js';
import type { MediaRequest } from './media-request.js';
import { exactMessage, integer, record, string } from './request-fields.js';
import type { MessageSelector } from './request-fields.js';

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

/** Opt-in enrichment of messages rows, for a client that draws them. */
const messageIncludes = ['media-preview', 'receipt-people'] as const;
/** Profile pictures in one request: more than a screen of a list shows. */
const MAX_PICTURES = 50;
/** Upper bound for the optional, response-only acceptance wait on sends. */
export const MAX_WAIT_ACK_MS = 30000;
/** Response option only: never part of the immutable operation or its idempotency comparison. */
export type AckWaitOption = { waitAckMs?: number };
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
        | 'pair-qr'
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
      /** Present: messages after that ID (null: from the oldest), oldest first. */
      afterId?: string | null;
      /** Messages before that ID, or before the `next` of a page, newest first. */
      beforeId?: string;
      /** Only the messages that have it, newest first. */
      has?: MessageHas;
      include?: (typeof messageIncludes)[number][];
    }
  | { command: 'incoming'; jid: string; afterId: string | null; limit: number }
  | {
      command: 'search';
      query: string;
      jid?: string;
      limit: number;
      offset: number;
    }
  /** Over the socket only: the starred messages, of every chat or of one. */
  | { command: 'starred'; jid?: string; limit: number; offset: number }
  /** Over the socket only: the messages pinned in a chat, for everyone in it. */
  | { command: 'pinned-messages'; jid: string }
  /** Over the socket only: the small profile pictures that are here, and asks WhatsApp for the others. */
  | { command: 'profile-pictures'; jids: string[] }
  /** `members` also tells who is in it. */
  | { command: 'group'; jid: string; members?: true }
  | { command: 'events'; after: number; tail?: number; kind?: string }
  | { command: 'request'; key: string }
  | { command: 'backup'; path: string; withMedia?: boolean }
  | { command: 'media'; action: 'status' | 'on' | 'off' }
  | { command: 'media'; action: 'delete-all'; confirmFiles: number }
  | { command: 'pair-code'; phone: string }
  | ({
      command: 'send';
      key: string;
      jid: string;
      text: string;
      quote?: MessageSelector;
    } & AckWaitOption)
  | ({
      command: 'send-file';
      key: string;
      jid: string;
      path: string;
      mime: string;
      caption: string;
    } & AckWaitOption)
  | (MediaRequest & AckWaitOption)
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
    }
  | ({
      /** Over the socket only: the CLI has no command for it. */
      command: 'edit';
      key: string;
      jid: string;
      target: MessageSelector;
      text: string;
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
  | ({
      command: 'download';
      jid: string;
      messageId: string;
      fromMe?: boolean;
      participant?: string;
    } & (
      | { path: string }
      /** Over the socket only. `reupload` lets it ask the phone for an expired file. */
      | { stream: true; reupload?: boolean }
    ))
  | {
      command: 'archive' | 'mark-read';
      key: string;
      jid: string;
      value: boolean;
      /** Proceed only if this is the latest stored incoming message ID; null means none. */
      ifLatestIncoming?: string | null;
    };

export function object(value: unknown): Record<string, unknown> {
  const result = record(value);
  if (!result) throw new Error('Expected a JSON object');
  return result;
}

/** Journal kinds are fixed internal labels and SDK event names, e.g. messages.upsert. */
export const eventKind = /^[A-Za-z0-9._-]{1,64}$/;

function ackWait(value: Record<string, unknown>): AckWaitOption {
  if (value.waitAckMs === undefined) return {};
  const waitAckMs = integer(
    value.waitAckMs,
    0,
    MAX_WAIT_ACK_MS,
    `waitAckMs must be an integer from 0 to ${MAX_WAIT_ACK_MS}`,
  );
  // Zero keeps the exact immediate response; it is not forwarded as a wait.
  return waitAckMs === 0 ? {} : { waitAckMs };
}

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

/** A message ID, or null for none. */
function messageSelector(value: unknown, label: string): string | null {
  if (
    value !== null &&
    (typeof value !== 'string' || value.length === 0 || value.length > 200)
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      `${label} must be a message ID (up to 200 characters) or null`,
    );
  return value;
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

/** A nonempty list of distinct known values, in canonical order. */
function list<T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[],
): T[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((item) => allowed.includes(item as T)) ||
    new Set(value).size !== value.length
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      `${name} must be a nonempty list of distinct values: ${allowed.join(', ')}`,
    );
  return allowed.filter((item) => value.includes(item));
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

export function parseCommand(value: Record<string, unknown>): Command {
  switch (value.command) {
    case 'status':
    case 'resync':
    case 'reconnect':
    case 'drop-connection':
    case 'pair-qr':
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
        jid: recipientJid(string(value.jid, 'jid')),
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
        jid: recipientJid(string(value.jid, 'jid')),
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
    case 'search':
      return {
        command: value.command,
        query: string(value.query, 'query'),
        ...(value.jid === undefined
          ? {}
          : { jid: recipientJid(string(value.jid, 'jid')) }),
        limit: integer(value.limit ?? 20, 1, 100),
        offset: integer(value.offset ?? 0, 0, Number.MAX_SAFE_INTEGER),
      };
    case 'starred':
      return {
        command: value.command,
        ...(value.jid === undefined
          ? {}
          : { jid: recipientJid(string(value.jid, 'jid')) }),
        limit: integer(value.limit ?? 20, 1, 100),
        offset: integer(value.offset ?? 0, 0, Number.MAX_SAFE_INTEGER),
      };
    case 'pinned-messages':
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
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
      };
    }
    case 'request':
      return { command: value.command, key: string(value.key, 'key') };
    case 'backup':
      if (value.withMedia !== undefined && typeof value.withMedia !== 'boolean')
        throw new CommandError(
          'INVALID_ARGUMENT',
          'withMedia must be a boolean',
        );
      return {
        command: value.command,
        path: string(value.path, 'path'),
        ...(value.withMedia ? { withMedia: true } : {}),
      };
    case 'pair-code': {
      const phone = string(value.phone, 'phone');
      if (!/^[1-9]\d{7,14}$/.test(phone))
        throw new CommandError(
          'INVALID_ARGUMENT',
          'phone must contain country code and digits only',
        );
      return { command: value.command, phone };
    }
    case 'send': {
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        text: messageText(value.text),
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
    case 'edit':
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        target: exactMessage(value.target, 'target'),
        text: messageText(value.text),
        ...ackWait(value),
      };
    case 'star':
      if (typeof value.value !== 'boolean')
        throw new CommandError('INVALID_ARGUMENT', 'value must be a boolean');
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        target: exactMessage(value.target, 'target'),
        value: value.value,
      };
    case 'pin-message': {
      const duration = pinDurations.find((one) => one === value.duration);
      if (typeof value.value !== 'boolean')
        throw new CommandError('INVALID_ARGUMENT', 'value must be a boolean');
      if (value.value ? !duration : value.duration !== undefined)
        throw new CommandError(
          'INVALID_ARGUMENT',
          `A pin needs a duration (${pinDurations.join(', ')}), and an unpin takes none`,
        );
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        target: exactMessage(value.target, 'target'),
        value: value.value,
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
    case 'download': {
      if (value.fromMe !== undefined && typeof value.fromMe !== 'boolean')
        throw new CommandError('INVALID_ARGUMENT', 'fromMe must be a boolean');
      if (value.stream !== undefined && value.stream !== true)
        throw new CommandError('INVALID_ARGUMENT', 'stream must be true');
      if (value.stream && value.path !== undefined)
        throw new CommandError(
          'INVALID_ARGUMENT',
          'download takes a path or stream, not both',
        );
      if (value.reupload !== undefined && typeof value.reupload !== 'boolean')
        throw new CommandError(
          'INVALID_ARGUMENT',
          'reupload must be a boolean',
        );
      if (value.reupload !== undefined && !value.stream)
        throw new CommandError(
          'INVALID_ARGUMENT',
          'reupload is only for stream; a path always asks the phone',
        );
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        messageId: string(value.messageId, 'messageId'),
        ...(value.stream
          ? {
              stream: true as const,
              ...(value.reupload === undefined
                ? {}
                : { reupload: value.reupload }),
            }
          : { path: string(value.path, 'path') }),
        ...(value.fromMe === undefined ? {} : { fromMe: value.fromMe }),
        ...(value.participant === undefined
          ? {}
          : {
              participant: recipientJid(
                string(value.participant, 'participant'),
              ),
            }),
      };
    }
    case 'pin':
      if (typeof value.value !== 'boolean')
        throw new CommandError('INVALID_ARGUMENT', 'value must be a boolean');
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        value: value.value,
      };
    case 'archive':
    case 'mark-read': {
      if (typeof value.value !== 'boolean')
        throw new CommandError('INVALID_ARGUMENT', 'value must be a boolean');
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
        key: string(value.key, 'key'),
        value: value.value,
        ...(value.ifLatestIncoming !== undefined
          ? {
              ifLatestIncoming: messageSelector(
                value.ifLatestIncoming,
                'ifLatestIncoming',
              ),
            }
          : {}),
      };
    }
    case 'incoming':
      return {
        command: value.command,
        jid: recipientJid(string(value.jid, 'jid')),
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
