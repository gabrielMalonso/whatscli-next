import { CommandError } from './errors.js';
import { readableJid, recipientJid } from './identity.js';
import type { MediaTransfer } from './media-upload.js';
import { mentionedIn, mentioning } from './mentions.js';
import type { Mentioned } from './mentions.js';
import { boolean, exactMessage, integer, string } from './request-fields.js';
import type { MessageSelector } from './request-fields.js';
import { MAX_STICKER_BYTES, stickerTooLarge } from './sticker.js';
import { voiceMessage } from './voice-message.js';

/** The largest file this sends, downloads or keeps. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;

export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';

export type MediaRequest = {
  /** Over the socket only: the bytes come after this line, once the runtime asks for them. */
  command: 'send-media';
  key: string;
  jid: string;
  media: MediaKind;
  mime: string;
  caption: string;
  bytes: number;
  sha256: string;
  fileName?: string;
  gif?: true;
  quote?: MessageSelector;
  /** What the client measured, for the preview; a small JPEG in base64. */
  thumbnail?: string;
  width?: number;
  height?: number;
  seconds?: number;
  /** Only for a voice message: how loud it is along its length. */
  voice?: { waveform: Uint8Array | null };
  /** Set by the dispatcher, never read from the request. */
  transfer?: MediaTransfer;
} & Mentioned;

/** A sticker from a file of the runtime's machine, or one that the account already has. */
export type StickerRequest = {
  command: 'send-sticker';
  key: string;
  jid: string;
  quote?: MessageSelector;
} & (
  | { path: string }
  /** The SHA-256 of a sticker of a stored message. It goes with its sound, unless a person chose otherwise. */
  | { sticker: string; withoutSound?: true }
);

/** `reupload` lets a stream ask the phone for an expired file. */
type Streamed =
  | { stream: true; reupload?: boolean }
  /** The second file of a sticker. An older runtime refuses this value. */
  | { stream: 'sound' };
export type DownloadRequest = { command: 'download' } & (
  | ({
      jid: string;
      messageId: string;
      fromMe?: boolean;
      participant?: string;
    } & ({ path: string } | { soundPath: string } | Streamed))
  /** The SHA-256 of a sticker that `stickers` lists. */
  | ({ sticker: string } & Streamed)
);

export type StickersRequest = {
  command: 'stickers';
  list: 'favorites' | 'recent';
  limit: number;
};

/** A sticker by the SHA-256 of its file, or by a message that shows it. */
export type FavoriteRequest = {
  command: 'favorite-sticker';
  key: string;
  value: boolean;
} & ({ sticker: string } | { jid: string; target: MessageSelector });

const mediaTypes: Record<MediaKind, RegExp> = {
  image: /^image\/(jpeg|png)$/,
  video: /^video\/mp4$/,
  audio: /^audio\/(mp4|mpeg|aac|ogg|amr)(; ?codecs=[\w.]+)?$/,
  document: /^[\w.+-]+\/[\w.+-]+(;.*)?$/,
  sticker: /^image\/webp$/,
};
/** Which fields say something about each kind of file. */
const mediaFields = {
  image: ['caption', 'thumbnail', 'width', 'height'],
  video: ['caption', 'thumbnail', 'width', 'height', 'seconds', 'gif'],
  audio: ['seconds', 'voice', 'waveform'],
  document: ['caption', 'fileName'],
  // Its size is read from the file.
  sticker: [],
} as const satisfies Record<MediaKind, readonly string[]>;
const MAX_THUMBNAIL_BYTES = 32 * 1024;

/** The request of a file that comes over the socket; everything is checked before its bytes. */
export function mediaFile(value: Record<string, unknown>): MediaRequest {
  const media = value.kind;
  if (
    media !== 'image' &&
    media !== 'video' &&
    media !== 'audio' &&
    media !== 'document' &&
    media !== 'sticker'
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      'kind must be image, video, audio, document or sticker',
    );
  const mime = string(value.mime, 'mime');
  if (mime.length > 200 || !mediaTypes[media].test(mime))
    throw new CommandError(
      'INVALID_ARGUMENT',
      `WhatsApp does not show this type as ${media}; send it as a document. Nothing was sent`,
      { details: { reason: 'unsupported-media-type' } },
    );
  for (const name of Object.values(mediaFields).flat())
    if (
      value[name] !== undefined &&
      !(mediaFields[media] as readonly string[]).includes(name)
    )
      throw new CommandError(
        'INVALID_ARGUMENT',
        `${name} is not for kind ${media}`,
      );
  const size = (name: 'width' | 'height' | 'seconds', most: number) =>
    value[name] === undefined
      ? {}
      : {
          [name]: integer(
            value[name],
            name === 'seconds' ? 0 : 1,
            most,
            `${name} must be an integer up to ${most}`,
          ),
        };
  if ((value.width === undefined) !== (value.height === undefined))
    throw new CommandError('INVALID_ARGUMENT', 'width and height go together');
  const jid = recipientJid(string(value.jid, 'jid'));
  const { caption: given = '', thumbnail, gif } = value;
  const mentioned = mentioning(given, 'caption', jid);
  const caption = mentioned?.text ?? given;
  if (typeof caption !== 'string' || Buffer.byteLength(caption) > 65536)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'caption must be text up to 64 KiB',
    );
  if (gif !== undefined && gif !== true)
    throw new CommandError('INVALID_ARGUMENT', 'gif must be true');
  const voice = voiceMessage(value);
  if (media === 'sticker' && Number(value.bytes) > MAX_STICKER_BYTES)
    throw stickerTooLarge();
  return {
    command: 'send-media',
    jid,
    key: string(value.key, 'key'),
    media,
    mime,
    caption,
    bytes: integer(
      value.bytes,
      1,
      MAX_FILE_BYTES,
      'bytes must be the size of the file, from 1 to 64 MiB',
    ),
    sha256: hashOf(value.sha256, 'sha256'),
    ...(media === 'document' ? { fileName: fileName(value.fileName) } : {}),
    ...(gif ? { gif } : {}),
    ...(voice ? { voice } : {}),
    ...mentionedIn(mentioned ?? {}),
    ...(value.quote === undefined
      ? {}
      : { quote: exactMessage(value.quote, 'quote') }),
    ...(thumbnail === undefined ? {} : { thumbnail: preview(thumbnail) }),
    ...size('width', 65535),
    ...size('height', 65535),
    ...size('seconds', 86400 * 7),
  };
}

export function stickerRequest(value: Record<string, unknown>): StickerRequest {
  if ((value.path === undefined) === (value.sticker === undefined))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'Use exactly one of path or sticker',
    );
  if (value.withoutSound !== undefined && value.withoutSound !== true)
    throw new CommandError('INVALID_ARGUMENT', 'withoutSound must be true');
  if (value.withoutSound && value.sticker === undefined)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'withoutSound is only for sticker: a file has no sound',
    );
  return {
    command: 'send-sticker',
    jid: recipientJid(string(value.jid, 'jid')),
    key: string(value.key, 'key'),
    ...(value.path === undefined
      ? {
          sticker: hashOf(value.sticker, 'sticker'),
          ...(value.withoutSound ? { withoutSound: true as const } : {}),
        }
      : { path: string(value.path, 'path') }),
    ...(value.quote === undefined
      ? {}
      : { quote: exactMessage(value.quote, 'quote') }),
  };
}

export function stickersRequest(
  value: Record<string, unknown>,
): StickersRequest {
  const { list } = value;
  if (list !== 'favorites' && list !== 'recent')
    throw new CommandError(
      'INVALID_ARGUMENT',
      'list must be favorites or recent',
    );
  return {
    command: 'stickers',
    list,
    limit: integer(value.limit ?? 20, 1, 200),
  };
}

export function favoriteRequest(
  value: Record<string, unknown>,
): FavoriteRequest {
  const named = [value.jid, value.target].filter((one) => one !== undefined);
  if (named.length !== (value.sticker === undefined ? 2 : 0))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'Use sticker, or jid with target, not both',
    );
  return {
    command: 'favorite-sticker',
    key: string(value.key, 'key'),
    value: boolean(value.value, 'value'),
    ...(value.sticker === undefined
      ? {
          jid: recipientJid(string(value.jid, 'jid')),
          target: exactMessage(value.target, 'target'),
        }
      : { sticker: hashOf(value.sticker, 'sticker') }),
  };
}

export function downloadRequest(
  value: Record<string, unknown>,
): DownloadRequest {
  if (value.fromMe !== undefined && typeof value.fromMe !== 'boolean')
    throw new CommandError('INVALID_ARGUMENT', 'fromMe must be a boolean');
  const { stream } = value;
  if (stream !== undefined && stream !== true && stream !== 'sound')
    throw new CommandError(
      'INVALID_ARGUMENT',
      'stream must be true, or sound for that of a sticker',
    );
  if (
    [stream, value.path, value.soundPath].filter((one) => one !== undefined)
      .length > 1
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      'download takes a path, soundPath or stream, and only one',
    );
  if (value.reupload !== undefined && typeof value.reupload !== 'boolean')
    throw new CommandError('INVALID_ARGUMENT', 'reupload must be a boolean');
  if (value.reupload !== undefined && stream !== true)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'reupload is only for stream: true; a path always asks the phone, which has no sound of a sticker to send again',
    );
  const streamed: Streamed =
    stream === 'sound'
      ? { stream }
      : {
          stream: true,
          ...(value.reupload === undefined ? {} : { reupload: value.reupload }),
        };
  if (value.sticker !== undefined) {
    if (
      !stream ||
      ['jid', 'messageId', 'fromMe', 'participant'].some(
        (name) => value[name] !== undefined,
      )
    )
      throw new CommandError(
        'INVALID_ARGUMENT',
        'sticker is only for stream, without a message',
      );
    return {
      command: 'download',
      sticker: hashOf(value.sticker, 'sticker'),
      ...streamed,
    };
  }
  return {
    command: 'download',
    jid: readableJid(string(value.jid, 'jid')),
    messageId: string(value.messageId, 'messageId'),
    ...(stream
      ? streamed
      : value.soundPath === undefined
        ? { path: string(value.path, 'path') }
        : { soundPath: string(value.soundPath, 'soundPath') }),
    ...(value.fromMe === undefined ? {} : { fromMe: value.fromMe }),
    ...(value.participant === undefined
      ? {}
      : {
          participant: recipientJid(string(value.participant, 'participant')),
        }),
  };
}

function hashOf(value: unknown, name: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))
    throw new CommandError(
      'INVALID_ARGUMENT',
      `${name} must be the lowercase hexadecimal SHA-256 of the file`,
    );
  return value;
}

function fileName(value: unknown): string {
  const name = string(value, 'fileName');
  // eslint-disable-next-line no-control-regex -- A name with a control character is refused here.
  if (/[/\\\u0000-\u001f]/.test(name) || Buffer.byteLength(name) > 255)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'fileName must be a name without a path, up to 255 bytes',
    );
  return name;
}

/** A small JPEG, which goes inside the message itself. */
function preview(value: unknown): string {
  const image = Buffer.from(String(value), 'base64');
  if (
    typeof value !== 'string' ||
    image.toString('base64') !== value ||
    image.length > MAX_THUMBNAIL_BYTES ||
    !image.toString('hex', 0, 3).startsWith('ffd8ff')
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      'thumbnail must be a JPEG in base64, up to 32 KiB',
    );
  return value;
}
