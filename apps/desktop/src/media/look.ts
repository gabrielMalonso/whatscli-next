import type { Message } from '../conversation/message.ts';
import { kindOf } from '../conversation/message.ts';

/** What a message shows in place, instead of a line of words. */
export type InPlace = 'photo' | 'sticker' | 'audio';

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
    default:
      return null;
  }
}

/** Width over height, within what still looks like a photo in a conversation. */
export function ratioOf({
  width,
  height,
}: {
  width: number | null;
  height: number | null;
}): number {
  return width && height ? Math.min(2, Math.max(0.5, width / height)) : 1;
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
