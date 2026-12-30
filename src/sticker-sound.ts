import { getAudioDuration, normalizeMessageContent, proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { STICKER_MIME } from './sticker.js';

/** What the SDK, as WhatsApp Web, takes for the sound of a sticker. */
const MAX_SOUND_BYTES = 1_000_000;
const MAX_SOUND_SECONDS = 30;

/** The second file of a sticker: a message and a favorite tell of it in the same way. */
export type StickerSound = {
  /** Of the file itself. Without it nothing tells which file it is, only that there is one. */
  sha256: string | null;
  directPath: string | null;
  /** In base64. */
  mediaKey: string | null;
  mimetype: string | null;
  /** What the sender says. */
  seconds: number | null;
};

export const encoded = (
  bytes: Uint8Array | null | undefined,
  encoding: 'base64' | 'hex' = 'base64',
) => (bytes?.length ? Buffer.from(bytes).toString(encoding) : null);

export const soundFrom = (
  audio: proto.Message.IAudioMessage | proto.IStickerAudio,
): StickerSound => ({
  sha256:
    audio.fileSha256?.length === 32 ? encoded(audio.fileSha256, 'hex') : null,
  directPath: audio.directPath || null,
  mediaKey: encoded(audio.mediaKey),
  mimetype: audio.mimetype || null,
  seconds: audio.seconds || null,
});

/** The sound of a stored message, when it is a sticker that has one. */
export function messageSound(message: WAMessage): StickerSound | undefined {
  const sticker = normalizeMessageContent(message.message)?.stickerMessage;
  if (!sticker?.audioMessage || sticker.isLottie) return undefined;
  if (sticker.mimetype !== STICKER_MIME) return undefined;
  // Stored bytes are base64 text; this makes them bytes again.
  return soundFrom(proto.Message.AudioMessage.fromObject(sticker.audioMessage));
}

/** The sound of a sticker in the form of a message, which is how the SDK brings a file. */
export const soundMessage = (
  { directPath, mediaKey, mimetype }: StickerSound,
  host: string,
): WAMessage => ({
  key: {},
  message: {
    audioMessage: {
      url: `https://${host}${directPath}`,
      directPath,
      mimetype,
      mediaKey: Buffer.from(mediaKey ?? '', 'base64'),
    },
  },
});

/**
 * Whether the SDK would send this sound. It refuses the others only after the intent is
 * recorded, which would leave the send in doubt.
 */
export async function canSendSound(file: Buffer): Promise<boolean> {
  const opus =
    file.toString('latin1', 0, 4) === 'OggS' &&
    file.subarray(0, 512).includes('OpusHead');
  if (!opus && file.toString('latin1', 4, 8) !== 'ftyp') return false;
  if (file.length > MAX_SOUND_BYTES) return false;
  const seconds = await getAudioDuration(file);
  return Boolean(seconds) && seconds! <= MAX_SOUND_SECONDS;
}
