import { CommandError } from './errors.js';
import { recipientJid } from './identity.js';
import type { MediaTransfer } from './media-upload.js';
import { exactMessage, integer, string } from './request-fields.js';
import type { MessageSelector } from './request-fields.js';
import { voiceMessage } from './voice-message.js';

/** The largest file this sends, downloads or keeps. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;

export type MediaKind = 'image' | 'video' | 'audio' | 'document';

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
};

const mediaTypes: Record<MediaKind, RegExp> = {
  image: /^image\/(jpeg|png)$/,
  video: /^video\/mp4$/,
  audio: /^audio\/(mp4|mpeg|aac|ogg|amr)(; ?codecs=[\w.]+)?$/,
  document: /^[\w.+-]+\/[\w.+-]+(;.*)?$/,
};
/** Which fields say something about each kind of file. */
const mediaFields = {
  image: ['caption', 'thumbnail', 'width', 'height'],
  video: ['caption', 'thumbnail', 'width', 'height', 'seconds', 'gif'],
  audio: ['seconds', 'voice', 'waveform'],
  document: ['caption', 'fileName'],
} as const satisfies Record<MediaKind, readonly string[]>;
const MAX_THUMBNAIL_BYTES = 32 * 1024;

/** The request of a file that comes over the socket; everything is checked before its bytes. */
export function mediaFile(value: Record<string, unknown>): MediaRequest {
  const media = value.kind;
  if (
    media !== 'image' &&
    media !== 'video' &&
    media !== 'audio' &&
    media !== 'document'
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      'kind must be image, video, audio or document',
    );
  const mime = string(value.mime, 'mime');
  if (mime.length > 200 || !mediaTypes[media].test(mime))
    throw new CommandError(
      'INVALID_ARGUMENT',
      `WhatsApp does not show this type as ${media}; send it as a document. Nothing was sent`,
      { details: { reason: 'unsupported-media-type' } },
    );
  for (const name of [
    'caption',
    'fileName',
    'thumbnail',
    'width',
    'height',
    'seconds',
    'gif',
    'voice',
    'waveform',
  ])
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
  const { sha256, caption = '', thumbnail, gif } = value;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'sha256 must be the lowercase hexadecimal SHA-256 of the file',
    );
  if (typeof caption !== 'string' || Buffer.byteLength(caption) > 65536)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'caption must be text up to 64 KiB',
    );
  if (gif !== undefined && gif !== true)
    throw new CommandError('INVALID_ARGUMENT', 'gif must be true');
  const voice = voiceMessage(value);
  return {
    command: 'send-media',
    jid: recipientJid(string(value.jid, 'jid')),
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
    sha256,
    ...(media === 'document' ? { fileName: fileName(value.fileName) } : {}),
    ...(gif ? { gif } : {}),
    ...(voice ? { voice } : {}),
    ...(value.quote === undefined
      ? {}
      : { quote: exactMessage(value.quote, 'quote') }),
    ...(thumbnail === undefined ? {} : { thumbnail: preview(thumbnail) }),
    ...size('width', 65535),
    ...size('height', 65535),
    ...size('seconds', 86400 * 7),
  };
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
