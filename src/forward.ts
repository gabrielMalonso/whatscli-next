import { getContentType, normalizeMessageContent, proto } from 'baileys';
import type { AnyMessageContent, WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import type { MediaKind } from './media-request.js';
import type { Mentioned } from './mentions.js';
import { EVERYONE, isViewOnce, mentionsOf } from './output.js';
import type { MessageSelector } from './request-fields.js';
import type { FileContent } from './send-media.js';
import { STICKER_MIME } from './sticker.js';
import { soundFrom } from './sticker-sound.js';
import type { StickerSound } from './sticker-sound.js';
import { isReactable } from './store-classify.js';
import type { Store } from './store.js';

/** One exact stored message, with the chat it is in. */
export type ForwardSource = MessageSelector & { jid: string };

/** What a forward takes from the message: its words, or its file with a caption. */
type Forwarded = {
  message: WAMessage;
  text: string;
  /** How many times it was forwarded, this one included; zero shows no mark. */
  score: number;
  /** Whom the words mention: without it the text shows bare digits. */
  mentions?: string[];
  /** Which file it is: the same one keeps its key when its link changes. */
  fileKey?: string;
  media?: Omit<FileContent, 'caption' | 'score' | 'mentions'> & {
    media: MediaKind;
  };
  /** The second file of a sticker, without which it would arrive mute. */
  sound?: StickerSound;
};

const kinds = {
  imageMessage: 'image',
  videoMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'document',
  stickerMessage: 'sticker',
} as const satisfies Record<string, MediaKind>;

function refuse(reason: string, message: string): never {
  throw new CommandError(
    'PRECONDITION_FAILED',
    `${message}; nothing was sent`,
    {
      details: { reason },
    },
  );
}

/** What can go again of a message; nothing when it could not go whole. */
export function takenFrom(message: WAMessage): Forwarded | undefined {
  // Stored bytes are base64 text; this makes them bytes again.
  const content = proto.Message.fromObject(
    normalizeMessageContent(message.message) ?? {},
  );
  const type = getContentType(content);
  const part = (type && content[type]) as
    { contextInfo?: proto.IContextInfo | null } | undefined;
  // As the SDK counts: an own message not forwarded before gets no mark.
  const score =
    (part?.contextInfo?.forwardingScore ?? 0) + (message.key.fromMe ? 0 : 1);
  const mentions = mentionsOf(content);
  const text = content.conversation || content.extendedTextMessage?.text;
  if (isReactable(message)) {
    if (type === 'conversation' || type === 'extendedTextMessage') {
      if (text) return { message, text, score, ...mentions };
    } else if (type && type in kinds) {
      const file: proto.Message.IImageMessage &
        proto.Message.IVideoMessage &
        proto.Message.IAudioMessage &
        proto.Message.IDocumentMessage &
        proto.Message.IStickerMessage = part!;
      const known = <K extends string, V>(name: K, value: V) =>
        value ? ({ [name]: value } as Record<K, NonNullable<V>>) : {};
      const sticker = type === 'stickerMessage';
      // Its animation is of another format.
      if (sticker && (file.mimetype !== STICKER_MIME || file.isLottie))
        return undefined;
      // An edit can bring the caption alone. Without the rest the file would go as another kind.
      if (file.mimetype && file.mediaKey?.length)
        return {
          message,
          fileKey: Buffer.from(file.mediaKey).toString('base64'),
          text: file.caption ?? '',
          score,
          ...mentions,
          media: {
            media: kinds[type as keyof typeof kinds],
            mime: file.mimetype,
            ...known('fileName', file.fileName),
            ...known('gif', file.gifPlayback ? (true as const) : null),
            ...known('width', file.width),
            ...known('height', file.height),
            ...known('seconds', file.seconds),
            ...known('pages', file.pageCount),
            ...known(
              'thumbnail',
              file.jpegThumbnail?.length
                ? Buffer.from(file.jpegThumbnail).toString('base64')
                : null,
            ),
            ...(file.ptt ? { voice: { waveform: file.waveform ?? null } } : {}),
            ...(sticker ? { marks: marksOf(file) } : {}),
          },
          ...(sticker && file.audioMessage
            ? { sound: soundFrom(file.audioMessage) }
            : {}),
        };
    }
  }
  return undefined;
}

/** What the sender said of a sticker beside its picture; as when WhatsApp forwards it. */
const marksOf = ({
  isAvatar,
  isAiSticker,
  premium,
  emojis,
  accessibilityLabel,
  pngThumbnail,
}: proto.Message.IStickerMessage) =>
  Object.fromEntries(
    Object.entries({
      isAvatar,
      isAiSticker,
      premium,
      emojis,
      accessibilityLabel,
      pngThumbnail,
    }).filter(([, value]) => value),
  );

/** The visible content of one stored message, in either half of a proven person. */
export function forwardedMessage(
  store: Store,
  source: ForwardSource,
): Forwarded {
  const message = store.mediaMessage(source);
  if (isViewOnce(message.message))
    refuse(
      'view-once',
      'This message can be seen once, on the phone only, and cannot be forwarded',
    );
  return (
    takenFrom(message) ??
    refuse(
      'not-forwardable',
      'Only text, photos, videos, audio, documents and stickers with readable content can be forwarded',
    )
  );
}

/** Refuses when the message was edited since it was selected. A new link to the same file is no change. */
export function checkUnchanged(before: Forwarded, now: Forwarded): void {
  const seen = ({ message: _, sound, ...taken }: Forwarded) =>
    JSON.stringify([taken, sound && (sound.sha256 ?? sound.mediaKey)]);
  if (seen(before) !== seen(now))
    refuse('source-changed', 'The message was edited while it was prepared');
}

/** As WhatsApp marks it: an own message forwarded for the first time has no mark. */
export const forwardContext = ({
  score = 0,
  mentions,
  mentionsEveryone,
}: Mentioned & { score?: number }) =>
  score > 0 || mentions || mentionsEveryone
    ? {
        contextInfo: {
          ...(score > 0 ? { forwardingScore: score, isForwarded: true } : {}),
          ...(mentions ? { mentionedJid: mentions } : {}),
          ...(mentionsEveryone ? { nonJidMentions: EVERYONE } : {}),
        },
      }
    : {};

export const textContent = ({
  text,
  ...context
}: Pick<Forwarded, 'text' | 'score' | 'mentions'>): AnyMessageContent => ({
  text,
  linkPreview: null,
  ...forwardContext(context),
});
