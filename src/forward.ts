import { getContentType, normalizeMessageContent, proto } from 'baileys';
import type { AnyMessageContent, WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import type { MediaKind } from './media-request.js';
import { isViewOnce } from './output.js';
import type { MessageSelector } from './request-fields.js';
import type { FileContent } from './send-media.js';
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
  media?: Omit<FileContent, 'caption' | 'score'> & { media: MediaKind };
};

const kinds = {
  imageMessage: 'image',
  videoMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'document',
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
  const text = content.conversation || content.extendedTextMessage?.text;
  if (isReactable(message)) {
    if (type === 'conversation' || type === 'extendedTextMessage') {
      if (text) return { message, text, score };
    } else if (type && type in kinds) {
      const file: proto.Message.IImageMessage &
        proto.Message.IVideoMessage &
        proto.Message.IAudioMessage &
        proto.Message.IDocumentMessage = part!;
      const known = <K extends string, V>(name: K, value: V) =>
        value ? ({ [name]: value } as Record<K, NonNullable<V>>) : {};
      // An edit can bring the caption alone. Without the rest the file would go as another kind.
      if (file.mimetype && file.mediaKey?.length)
        return {
          message,
          text: file.caption ?? '',
          score,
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
          },
        };
    }
  }
  return refuse(
    'not-forwardable',
    'Only text, photos, videos, audio and documents with readable content can be forwarded',
  );
}

/** Refuses when the message was edited since it was selected. A new link to the same file is no change. */
export function checkUnchanged(before: Forwarded, now: Forwarded): void {
  const seen = ({ message, ...taken }: Forwarded) =>
    JSON.stringify([taken, message.message && fileKey(message)]);
  if (seen(before) !== seen(now))
    refuse('source-changed', 'The message was edited while it was prepared');
}

const fileKey = ({ message }: WAMessage) => {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  const part = type && content?.[type];
  return part && typeof part === 'object' && 'mediaKey' in part
    ? String(part.mediaKey)
    : null;
};

/** As WhatsApp marks it: an own message forwarded for the first time has no mark. */
export const forwardMark = (score: number) =>
  score > 0
    ? { contextInfo: { forwardingScore: score, isForwarded: true } }
    : {};

export const textContent = (
  text: string,
  score: number,
): AnyMessageContent => ({
  text,
  linkPreview: null,
  ...forwardMark(score),
});
