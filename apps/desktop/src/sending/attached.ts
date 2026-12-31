import type { FileRequest } from '../bridge.ts';
import type { MediaInfo } from '../conversation/message.ts';
import { oneLine } from '../list/text.ts';
import { opensHere } from '../media/look.ts';
import type { Voice } from '../recording/recordings.ts';
import type { Film, Picture } from './picture.ts';

/** What the runtime takes, in bytes. */
const largest = 64 * 1024 * 1024;

/** One file that the person chose, as it would go. */
export type Attached = Filed &
  (
    | { readonly kind: FileRequest['kind'] }
    /** The runtime has its file, by this SHA-256, and only its name leaves. */
    | {
        readonly kind: 'sticker';
        readonly sha256: string;
        /** Null when it has none, as far as is known. */
        readonly sound: 'goes' | 'left-out' | null;
      }
  );
type Chosen = Extract<Attached, { kind: FileRequest['kind'] }>;

type Filed = {
  readonly id: string;
  readonly name: string;
  readonly mimetype: string;
  /** What goes: the photo drawn again, or the file itself, read only when its turn comes. */
  readonly blob: Blob;
  /** Of a video or an audio. */
  readonly seconds: number | null;
  /** Only of a photo or a video, of which it is the beginning. The address must be dropped once nothing shows it. */
  readonly picture: {
    readonly url: string;
    readonly width: number;
    readonly height: number;
    readonly thumbnail: string;
  } | null;
  /** Of a voice message, its waveform. Any other audio goes as a sound file. */
  readonly voice: string | null;
  /** What the person should know before sending it. */
  readonly note: string | null;
  /** Whether it can carry the place where it was taken, which the note then says. */
  readonly place: boolean;
};

export type Camera = {
  remake: (file: Blob) => Promise<Picture>;
  film: (file: Blob) => Promise<Film>;
  /** How long an audio is. */
  listen: (file: Blob) => Promise<number | null>;
  toUrl: (blob: Blob) => string;
  dropUrl: (url: string) => void;
};

const isImage = (file: File): boolean =>
  file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name);
/** Drawn again where the system can open them, as macOS does with the photos of an iPhone. */
const photos = /^image\/(jpeg|png|webp|heic|heif)$|^$/;
/** On every image that goes whole, whichever way it was chosen. */
const place = 'e pode levar o lugar onde a foto foi tirada.';

/** Those that WhatsApp plays. The Rust side looks at the bytes too. */
const videos = 'video/mp4';
const audios = /^audio\/(mpeg|mp3|mp4|x-m4a|m4a|aac|x-aac|ogg|amr)$/;
const filmed = 'e pode levar o lugar onde foi gravado.';

const lengthOf = (text: string): number =>
  new TextEncoder().encode(text).length;

/** Without folders and hidden characters, and as short as the runtime takes, ending kept. */
export function nameOf({ name }: { name: string }): string {
  const plain = oneLine(name).replace(/[/\\]/g, '_') || 'documento';
  const ending = /\.[^.\s]{1,10}$/.exec(plain)?.[0] ?? '';
  const stem = [...plain.slice(0, plain.length - ending.length)];
  while (lengthOf(stem.join('') + ending) > 255) stem.pop();
  return stem.join('') + ending;
}

/** Prepares a file, or says why it cannot go. */
export async function attach(
  file: File,
  as: 'media' | 'document',
  camera: Camera,
): Promise<Attached | string> {
  const name = nameOf(file);
  const whole = {
    id: crypto.randomUUID(),
    name,
    mimetype: file.type,
    blob: file,
    picture: null,
    seconds: null,
    voice: null,
    note: null,
    place: false,
  };
  const photo = isImage(file);
  const video = file.type.startsWith('video/');
  const document = (note: string | null): Attached => ({
    ...whole,
    kind: 'document',
    note,
    place: photo || video,
  });
  if (!file.size) return `“${name}” está vazio.`;
  // A photo that is drawn again gets smaller, so it is tried first.
  const tooLarge = file.size > largest && `“${name}” passa de 64 MB.`;
  if (as === 'document')
    return (
      tooLarge ||
      document(
        photo
          ? `O original vai inteiro, ${place}`
          : video
            ? `O original vai inteiro, ${filmed}`
            : null,
      )
    );
  if (photo && photos.test(file.type))
    try {
      const { blob, width, height, thumbnail } = await camera.remake(file);
      return {
        ...whole,
        kind: 'image',
        mimetype: blob.type,
        blob,
        picture: { url: camera.toUrl(blob), width, height, thumbnail },
      };
    } catch {
      return (
        tooLarge ||
        document(
          `Esta foto não abre aqui, então vai inteira, como documento, ${place}`,
        )
      );
    }
  if (tooLarge) return tooLarge;
  if (photo)
    return document(
      file.type === 'image/gif'
        ? `Um GIF vai inteiro, como documento, para não perder o movimento, ${place}`
        : `Este formato vai inteiro, como documento, ${place}`,
    );
  if (video) {
    const other = document(
      `Este vídeo vai inteiro, como documento, por causa do formato, ${filmed}`,
    );
    if (file.type !== videos) return other;
    try {
      const { blob, seconds, ...picture } = await camera.film(file);
      return {
        ...whole,
        kind: 'video',
        seconds,
        picture: { url: camera.toUrl(blob), ...picture },
        note: `O vídeo vai como está, ${filmed}`,
        place: true,
      };
    } catch {
      return other;
    }
  }
  if (file.type.startsWith('audio/')) {
    const other = document(
      'Este áudio vai como documento, por causa do formato.',
    );
    if (!audios.test(file.type)) return other;
    try {
      const seconds = await camera.listen(file);
      return { ...whole, kind: 'audio', seconds };
    } catch {
      return other;
    }
  }
  return document(null);
}

/** What was recorded here. */
export const spoken = ({ blob, seconds, waveform }: Voice): Attached => ({
  id: crypto.randomUUID(),
  name: 'Mensagem de voz',
  kind: 'audio',
  mimetype: blob.type,
  blob,
  seconds,
  picture: null,
  voice: waveform,
  note: null,
  place: false,
});

/** A sticker of the panel, as it is sent. */
export type SentSticker = {
  readonly sha256: string;
  readonly blob: Blob;
  readonly sound: boolean;
};

/** A sticker of the account, already here to be seen. */
export const stuck = (
  { sha256, blob, sound }: SentSticker,
  toUrl: Camera['toUrl'],
): Attached => ({
  id: crypto.randomUUID(),
  name: 'Figurinha',
  kind: 'sticker',
  sha256,
  sound: sound ? 'goes' : null,
  mimetype: blob.type,
  blob,
  seconds: null,
  // The runtime knows its measures.
  picture: { url: toUrl(blob), width: 0, height: 0, thumbnail: '' },
  voice: null,
  note: null,
  place: false,
});

/** As a message with it has it. */
export const mediaOf = (file: Attached): MediaInfo => ({
  mimetype: file.mimetype,
  fileName: file.name,
  bytes: file.blob.size,
  width: file.picture?.width || null,
  height: file.picture?.height || null,
  seconds: file.seconds,
  pages: null,
  voice: file.voice !== null,
  animated: false,
  viewOnce: false,
  thumbnail: null,
  waveform: file.voice,
  sticker: null,
  sound: file.kind === 'sticker' && file.sound === 'goes',
});

/** Whether it opens over the app before it leaves. */
export const opens = (file: Attached): boolean =>
  file.picture !== null ||
  (file.kind === 'document' && opensHere(mediaOf(file)));

/** WhatsApp shows no text with an audio. */
export const takesText = ({ kind }: Attached): boolean => kind !== 'audio';

/** What the Rust side needs to know, which the bytes do not say. */
export const describe = (
  { kind, name, mimetype, picture, seconds, voice }: Chosen,
  caption: FileRequest['caption'],
): Omit<FileRequest, 'key' | 'jid'> => ({
  kind,
  ...(caption ? { caption } : {}),
  ...(kind === 'document'
    ? { fileName: name, ...(mimetype ? { mimetype } : {}) }
    : {}),
  ...(seconds !== null ? { seconds } : {}),
  ...(voice !== null ? { voice: true, waveform: voice } : {}),
  ...(picture
    ? {
        width: picture.width,
        height: picture.height,
        thumbnail: picture.thumbnail,
      }
    : {}),
});
