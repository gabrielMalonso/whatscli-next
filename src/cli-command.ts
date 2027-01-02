import { resolve } from 'node:path';
import { only as onlyOptions, required } from './cli-options.js';
import type { Values } from './cli-options.js';
import { CommandError } from './errors.js';
import { chatKinds } from './identity.js';
import { datedCommand } from './message-days.js';
import { chatIncludes, eventKind, hasOf } from './protocol.js';
import type { Command, MessageSelector } from './protocol.js';
import { MAX_WAIT_ACK_MS } from './request-fields.js';
import type { AckWaitOption } from './request-fields.js';

const quoteOptions = [
  'quote-id',
  'quote-from-me',
  'quote-participant',
] as const;

/** What the runtime is asked, from the words and options of the command line. */
export function commandOf(
  action: string,
  positionals: string[],
  values: Values,
): Command {
  const only = (...allowed: string[]): void =>
    onlyOptions(values, action, allowed);
  let command: Command;
  const jid = (): string => required(values.jid, 'jid');
  const key = (): string => required(values.key, 'key');
  // JSON would turn NaN into null, which the runtime reads as the default page.
  // The runtime checks the range.
  const count = (name: 'limit' | 'offset', fallback: number): number => {
    const value = values[name];
    if (value === undefined) return fallback;
    if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw new CommandError(
        'INVALID_ARGUMENT',
        `--${name} must be an integer`,
      );
    return Number(value);
  };
  // Response option only. Zero or absence sends the unchanged command.
  const waitAck = (): AckWaitOption => {
    const value = values['wait-ack-ms'];
    if (value === undefined) return {};
    if (!/^\d{1,5}$/.test(value) || Number(value) > MAX_WAIT_ACK_MS)
      throw new CommandError(
        'INVALID_ARGUMENT',
        `--wait-ack-ms must be an integer from 0 to ${MAX_WAIT_ACK_MS}`,
      );
    const waitAckMs = Number(value);
    return waitAckMs === 0 ? {} : { waitAckMs };
  };
  const fromMe = (name: 'from-me' | 'quote-from-me'): boolean => {
    const value = required(values[name], name);
    if (!['true', 'false'].includes(value))
      throw new CommandError(
        'INVALID_ARGUMENT',
        `--${name} must be true or false`,
      );
    return value === 'true';
  };
  const quote = (): { quote?: MessageSelector } => {
    if (!quoteOptions.some((field) => field in values)) return {};
    return {
      quote: {
        id: required(values['quote-id'], 'quote-id'),
        fromMe: fromMe('quote-from-me'),
        ...(values['quote-participant'] === undefined
          ? {}
          : { participant: values['quote-participant'] }),
      },
    };
  };
  /** The one exact message that a command acts on. */
  const target = (): MessageSelector => ({
    id: required(values.id, 'id'),
    fromMe: fromMe('from-me'),
    ...(values.participant === undefined
      ? {}
      : { participant: required(values.participant, 'participant') }),
  });
  switch (action) {
    case 'backup':
      only('out', 'with-media');
      command = {
        command: action,
        path: resolve(required(values.out, 'out')),
        ...(values['with-media'] ? { withMedia: true } : {}),
      };
      break;
    case 'status':
    case 'stop':
    case 'reconnect':
    case 'resync':
    case 'drop-connection':
      only();
      command = { command: action };
      break;
    case 'pair':
      if (positionals[1] === 'qr') {
        only();
        command = { command: 'pair-qr' };
      } else if (positionals[1] === 'code') {
        only('phone');
        command = {
          command: 'pair-code',
          phone: required(values.phone, 'phone'),
        };
      } else
        throw new CommandError(
          'INVALID_ARGUMENT',
          'Use pair qr or pair code --phone INTERNATIONAL_DIGITS',
        );
      break;
    case 'relink':
      only('phone', 'cancel');
      command = {
        command: action,
        phone: required(values.phone, 'phone'),
        ...(values.cancel ? { cancel: true } : {}),
      };
      break;
    case 'media': {
      const wanted = positionals[1];
      if (wanted === 'delete-all') {
        only('confirm-files');
        const files = values['confirm-files'];
        if (files === undefined || !/^\d{1,15}$/.test(files))
          throw new CommandError(
            'INVALID_ARGUMENT',
            'media delete-all requires --confirm-files with the number of files in media status, confirmed by the person; nothing was deleted',
          );
        command = {
          command: action,
          action: wanted,
          confirmFiles: Number(files),
        };
        break;
      }
      only();
      if (wanted !== 'status' && wanted !== 'on' && wanted !== 'off')
        throw new CommandError(
          'INVALID_ARGUMENT',
          'Use media status, media on, media off or media delete-all',
        );
      command = { command: action, action: wanted };
      break;
    }
    case 'chats': {
      only(
        'limit',
        'offset',
        'unread',
        'archived',
        'observed-only',
        'with-messages',
        'kind',
        'include',
        'max-text',
      );
      const listOption = <T extends string>(
        name: 'kind' | 'include',
        allowed: readonly T[],
      ): T[] | undefined => {
        const value = values[name];
        if (value === undefined || (name === 'kind' && value === 'all'))
          return undefined;
        const items = value.split(',');
        if (
          !items.every((item) => allowed.includes(item as T)) ||
          new Set(items).size !== items.length
        )
          throw new CommandError(
            'INVALID_ARGUMENT',
            `--${name} must be ${name === 'kind' ? 'all or ' : ''}a comma-separated list of ${allowed.join(', ')}`,
          );
        return items as T[];
      };
      const kinds = listOption('kind', chatKinds);
      const include = listOption('include', chatIncludes);
      command = {
        command: 'chats',
        limit: count('limit', 100),
        offset: count('offset', 0),
        ...(values['observed-only'] === undefined
          ? {}
          : { observedOnly: values['observed-only'] }),
        ...(values['with-messages'] === undefined
          ? {}
          : { withMessages: values['with-messages'] }),
        ...(kinds ? { kinds } : {}),
        ...(include ? { include } : {}),
      };
      for (const field of ['unread', 'archived'] as const) {
        const state = values[field];
        if (state === undefined) continue;
        if (!['true', 'false', 'unknown', 'not-true'].includes(state))
          throw new CommandError(
            'INVALID_ARGUMENT',
            `--${field} must be true, false, unknown or not-true`,
          );
        command[field] =
          state === 'unknown' || state === 'not-true'
            ? state
            : state === 'true';
      }
      break;
    }
    case 'chat':
    case 'contact':
      only('jid');
      command = { command: action, jid: jid() };
      break;
    case 'group':
      only('jid', 'members');
      command = {
        command: action,
        jid: jid(),
        ...(values.members ? { members: true as const } : {}),
      };
      break;
    case 'contacts':
      only('query', 'limit', 'offset');
      command = {
        command: action,
        query: required(values.query, 'query'),
        limit: count('limit', 20),
        offset: count('offset', 0),
      };
      break;
    case 'resolve':
      only('phone');
      command = { command: action, phone: required(values.phone, 'phone') };
      break;
    case 'messages': {
      // The preview is binary data, which only a client of the socket can show.
      if (values.include !== undefined && values.include !== 'receipt-people')
        throw new CommandError(
          'INVALID_ARGUMENT',
          '--include must be receipt-people',
        );
      const include = values.include && {
        include: ['receipt-people' as const],
      };
      if (values.since !== undefined || values.days !== undefined) {
        const dated =
          values.since === undefined
            ? ['days']
            : ['since', 'limit', 'include', 'max-text'];
        only('jid', 'time-zone', ...dated);
        command = datedCommand({
          command:
            values.since === undefined ? 'message-days' : 'messages-since',
          jid: jid(),
          since: values.since,
          month: values.days,
          // The day is of who asks, and the runtime can be elsewhere.
          // Node names none for some values of TZ.
          timeZone: required(
            values['time-zone'] ??
              new Intl.DateTimeFormat().resolvedOptions().timeZone,
            'time-zone',
          ),
          limit: count('limit', 20),
          ...include,
        });
        break;
      }
      const page =
        values.after !== undefined
          ? ['after']
          : values.has !== undefined || values.before !== undefined
            ? ['has', 'before']
            : ['offset'];
      only('jid', ...page, 'limit', 'include', 'max-text');
      command = {
        command: action,
        jid: jid(),
        limit: count('limit', 20),
        offset: count('offset', 0),
        ...(values.after === undefined
          ? {}
          : {
              afterId:
                values.after === 'none'
                  ? null
                  : required(values.after, 'after'),
            }),
        ...(values.has === undefined ? {} : { has: hasOf(values.has) }),
        ...(values.before === undefined
          ? {}
          : { beforeId: required(values.before, 'before') }),
        ...include,
      };
      break;
    }
    case 'incoming':
      only('jid', 'after', 'limit', 'max-text');
      command = {
        command: action,
        jid: jid(),
        afterId:
          values.after === undefined || values.after === 'none'
            ? null
            : required(values.after, 'after'),
        limit: count('limit', 20),
      };
      break;
    case 'search':
      only('jid', 'query', 'limit', 'offset', 'max-text');
      command = {
        command: action,
        query: required(values.query, 'query'),
        ...(values.jid === undefined ? {} : { jid: jid() }),
        limit: count('limit', 20),
        offset: count('offset', 0),
      };
      break;
    case 'calls':
      only('jid', 'limit', 'offset');
      command = {
        command: action,
        ...(values.jid === undefined ? {} : { jid: jid() }),
        limit: count('limit', 20),
        offset: count('offset', 0),
      };
      break;
    case 'send':
      only('jid', 'key', 'text', ...quoteOptions, 'wait-ack-ms');
      command = {
        command: action,
        jid: jid(),
        key: key(),
        text: required(values.text, 'text'),
        ...quote(),
        ...waitAck(),
      };
      break;
    case 'favorite-sticker':
      only('key', 'sticker', 'jid', 'id', 'from-me', 'participant', 'remove');
      if (
        values.sticker !== undefined &&
        (['jid', 'id', 'from-me', 'participant'] as const).some(
          (name) => values[name] !== undefined,
        )
      )
        throw new CommandError(
          'INVALID_ARGUMENT',
          'Use --sticker, or a message with --jid, --id and --from-me, not both',
        );
      command = {
        command: action,
        key: key(),
        value: !values.remove,
        ...(values.sticker === undefined
          ? { jid: jid(), target: target() }
          : { sticker: required(values.sticker, 'sticker') }),
      };
      break;
    case 'react': {
      only(
        'jid',
        'key',
        'id',
        'from-me',
        'participant',
        'emoji',
        'remove',
        'wait-ack-ms',
      );
      const reacted = target();
      if ((values.emoji === undefined) === (values.remove === undefined))
        throw new CommandError(
          'INVALID_ARGUMENT',
          'Use exactly one of --emoji or --remove',
        );
      command = {
        command: action,
        jid: jid(),
        key: key(),
        target: reacted,
        ...(values.remove
          ? { remove: true as const }
          : { emoji: required(values.emoji, 'emoji') }),
        ...waitAck(),
      };
      break;
    }
    case 'send-contact':
      only('jid', 'key', 'name', 'phone', 'wait-ack-ms');
      command = {
        command: action,
        jid: jid(),
        key: key(),
        name: required(values.name, 'name'),
        phone: required(values.phone, 'phone'),
        ...waitAck(),
      };
      break;
    case 'send-file':
      only('jid', 'key', 'file', 'mime', 'caption', 'wait-ack-ms');
      command = {
        command: action,
        jid: jid(),
        key: key(),
        path: resolve(required(values.file, 'file')),
        mime: values.mime ?? 'application/octet-stream',
        caption: values.caption ?? '',
        ...waitAck(),
      };
      break;
    case 'send-sticker':
      only(
        'jid',
        'key',
        'file',
        'sticker',
        'without-sound',
        ...quoteOptions,
        'wait-ack-ms',
      );
      if ((values.file === undefined) === (values.sticker === undefined))
        throw new CommandError(
          'INVALID_ARGUMENT',
          'Use exactly one of --file or --sticker',
        );
      if (values['without-sound'] && values.sticker === undefined)
        throw new CommandError(
          'INVALID_ARGUMENT',
          '--without-sound is only for --sticker',
        );
      command = {
        command: action,
        jid: jid(),
        key: key(),
        ...(values.sticker === undefined
          ? { path: resolve(required(values.file, 'file')) }
          : {
              sticker: required(values.sticker, 'sticker'),
              ...(values['without-sound']
                ? { withoutSound: true as const }
                : {}),
            }),
        ...quote(),
        ...waitAck(),
      };
      break;
    case 'stickers':
      only('favorites', 'recent', 'limit');
      if (values.favorites && values.recent)
        throw new CommandError(
          'INVALID_ARGUMENT',
          'Use --favorites or --recent, not both',
        );
      command = {
        command: action,
        list: values.favorites ? 'favorites' : 'recent',
        limit: count('limit', 20),
      };
      break;
    case 'download':
      only('jid', 'id', 'out', 'from-me', 'participant', 'sound');
      command = {
        command: action,
        jid: jid(),
        messageId: required(values.id, 'id'),
        ...(values.sound
          ? { soundPath: resolve(required(values.out, 'out')) }
          : { path: resolve(required(values.out, 'out')) }),
        ...(values['from-me'] === undefined
          ? {}
          : { fromMe: fromMe('from-me') }),
        ...(values.participant === undefined
          ? {}
          : { participant: required(values.participant, 'participant') }),
      };
      break;
    case 'archive':
    case 'unarchive':
    case 'read':
    case 'unread':
      only('jid', 'key', 'if-latest-incoming');
      command = {
        command: ['archive', 'unarchive'].includes(action)
          ? 'archive'
          : 'mark-read',
        jid: jid(),
        key: key(),
        value: action === 'archive' || action === 'read',
        ...(values['if-latest-incoming'] === undefined
          ? {}
          : {
              ifLatestIncoming:
                values['if-latest-incoming'] === 'none'
                  ? null
                  : required(
                      values['if-latest-incoming'],
                      'if-latest-incoming',
                    ),
            }),
      };
      break;
    case 'request':
      only('key');
      command = { command: action, key: key() };
      break;
    case 'events': {
      only('after', 'tail', 'kind');
      if (
        values.tail !== undefined &&
        !(/^\d+$/.test(values.tail) && +values.tail >= 1 && +values.tail <= 100)
      )
        throw new CommandError(
          'INVALID_ARGUMENT',
          '--tail must be an integer from 1 to 100',
        );
      if (
        values.after !== undefined &&
        !(/^\d+$/.test(values.after) && Number.isSafeInteger(+values.after))
      )
        throw new CommandError(
          'INVALID_ARGUMENT',
          '--after must be a non-negative integer event sequence',
        );
      if (values.kind !== undefined && !eventKind.test(values.kind))
        throw new CommandError(
          'INVALID_ARGUMENT',
          '--kind must be an event kind such as connection or messages.upsert',
        );
      command = {
        command: action,
        after: Number(values.after ?? 0),
        ...(values.tail === undefined ? {} : { tail: Number(values.tail) }),
        ...(values.kind === undefined ? {} : { kind: values.kind }),
      };
      break;
    }
    default:
      throw new CommandError(
        'INVALID_ARGUMENT',
        'Unknown command; use help for the JSON command reference',
      );
  }
  return command;
}
