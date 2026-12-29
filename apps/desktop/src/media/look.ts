import type { MediaInfo, Message } from '../conversation/message.ts';
import { kindOf } from '../conversation/message.ts';
import { oneLine } from '../list/text.ts';

/** What a message shows in place, instead of a line of words. */
export type InPlace = 'photo' | 'sticker' | 'audio' | 'video' | 'document';

export function inPlace(message: Message): InPlace | null {
  const { media, id, deletion, contentType } = message;
  if (!media || id === null || deletion || media.viewOnce) return null;
  switch (contentType) {
    case 'imageMessage':
      return 'photo';
    case 'stickerMessage':
      return 'sticker';
    case 'audioMessage':
      return 'audio';
    case 'videoMessage':
    case 'ptvMessage':
      return 'video';
    case 'documentMessage':
      return 'document';
    default:
      return null;
  }
}

export type Size = { width: number | null; height: number | null };

/** Width over height, within what still looks like a photo in a conversation. */
export function ratioOf({ width, height }: Size): number {
  return width && height ? Math.min(2, Math.max(0.5, width / height)) : 1;
}

/** Whether it says it is a PDF. Its first bytes decide, once it is here. */
export const isPdf = ({ mimetype, fileName }: MediaInfo): boolean =>
  /^application\/pdf\b/i.test(mimetype ?? '') ||
  /\.pdf\s*$/i.test(fileName ?? '');

/** The end of the name in capitals, as people know a kind of file. */
export function typeOf(media: MediaInfo): string {
  const end = /\.([a-z\d]{1,5})$/i.exec(oneLine(media.fileName ?? ''))?.[1];
  return end?.toUpperCase() ?? (isPdf(media) ? 'PDF' : '');
}

/** `bars` levels from 0 to 1. Without a waveform, all of them are low. */
export function levelsOf(waveform: string | null, bars: number): number[] {
  let bytes = '';
  try {
    bytes = atob(waveform ?? '');
  } catch {
    // Said by the sender: anything can be there.
  }
  const top = Math.max(1, ...Array.from(bytes, (byte) => byte.charCodeAt(0)));
  return Array.from({ length: bars }, (_, bar) => {
    const at = Math.floor((bar * bytes.length) / bars);
    return bytes ? bytes.charCodeAt(at) / top : 0;
  });
}

/** Minutes and seconds, as WhatsApp writes the length of an audio. */
export function duration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** The voice message right after this one, from messages newest first. */
export function voiceAfter(
  messages: readonly Message[],
  key: string,
): Message | null {
  const at = messages.findIndex((message) => message.key === key);
  const next = messages
    .slice(0, Math.max(0, at))
    .findLast((message) => kindOf(message) !== 'hidden');
  return next && inPlace(next) === 'audio' && next.media?.voice ? next : null;
}
