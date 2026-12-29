import { CommandError } from './errors.js';

/** The one type WhatsApp gives its own voice messages. */
const VOICE_MIME = 'audio/ogg; codecs=opus';
/** As WhatsApp draws it: this many bars, each from 0 to 100. */
const WAVEFORM_BARS = 64;

const unsupported = (): CommandError =>
  new CommandError(
    'INVALID_ARGUMENT',
    `A voice message must be ${VOICE_MIME} with one channel; nothing was sent`,
    { details: { reason: 'unsupported-voice-format' } },
  );

/** What makes an audio a voice message; the client measured it. */
export function voiceMessage(
  value: Record<string, unknown>,
): { waveform: Buffer } | undefined {
  const { voice, waveform, mime, seconds } = value;
  if (voice === undefined && waveform === undefined) return undefined;
  if (voice !== true)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'voice must be true, and waveform is only for a voice message',
    );
  if (mime !== VOICE_MIME) throw unsupported();
  if (seconds === undefined)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'A voice message needs its seconds',
    );
  const bars = Buffer.from(String(waveform), 'base64');
  if (
    bars.toString('base64') !== waveform ||
    bars.length !== WAVEFORM_BARS ||
    bars.some((level) => level > 100)
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      `waveform must be ${WAVEFORM_BARS} bytes from 0 to 100, in base64`,
    );
  return { waveform: bars };
}

/**
 * The first page of an OGG file holds only the Opus header, which starts at byte 28 and tells the
 * channels in its tenth byte (RFC 7845). An MP4 or a stereo file under the right type stops here.
 */
export function checkVoiceFile(file: Buffer): void {
  if (
    file.toString('latin1', 0, 4) !== 'OggS' ||
    file.toString('latin1', 28, 36) !== 'OpusHead' ||
    file[37] !== 1
  )
    throw unsupported();
}
