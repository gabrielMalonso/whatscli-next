import type { FileRequest } from '../bridge.ts';
import { oneLine } from '../list/text.ts';
import type { Picture } from './picture.ts';

/** What the runtime takes, in bytes. */
const largest = 64 * 1024 * 1024;

/** One file that the person chose, as it would go. */
export type Attached = {
  readonly id: string;
  readonly name: string;
  readonly kind: 'image' | 'document';
  readonly mimetype: string;
  /** What goes: the photo drawn again, or the file itself, read only when its turn comes. */
  readonly blob: Blob;
  /** Only of a photo. The address must be dropped once nothing shows it. */
  readonly picture: {
    readonly url: string;
    readonly width: number;
    readonly height: number;
    readonly thumbnail: string;
  } | null;
  /** What the person should know before sending it. */
  readonly note: string | null;
};

export type Camera = {
  remake: (file: Blob) => Promise<Picture>;
  toUrl: (blob: Blob) => string;
  dropUrl: (url: string) => void;
};

const isImage = (file: File): boolean =>
  file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name);
/** Drawn again where the system can open them, as macOS does with the photos of an iPhone. */
const photos = /^image\/(jpeg|png|webp|heic|heif)$|^$/;
/** On every image that goes whole, whichever way it was chosen. */
const place = 'e pode levar o lugar onde a foto foi tirada.';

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
  as: 'photo' | 'document',
  camera: Camera,
): Promise<Attached | string> {
  const name = nameOf(file);
  const document = (note: string | null): Attached | string => {
    if (!file.size) return `“${name}” está vazio.`;
    if (file.size > largest) return `“${name}” passa de 64 MB.`;
    return {
      id: crypto.randomUUID(),
      name,
      kind: 'document',
      mimetype: file.type,
      blob: file,
      picture: null,
      note,
    };
  };
  if (as === 'document')
    return document(isImage(file) ? `O original vai inteiro, ${place}` : null);
  if (!photos.test(file.type) || !isImage(file))
    return document(
      file.type === 'image/gif'
        ? `Um GIF vai inteiro, como documento, para não perder o movimento, ${place}`
        : `Este formato vai inteiro, como documento, ${place}`,
    );
  try {
    const { blob, width, height, thumbnail } = await camera.remake(file);
    return {
      id: crypto.randomUUID(),
      name,
      kind: 'image',
      mimetype: blob.type,
      blob,
      picture: { url: camera.toUrl(blob), width, height, thumbnail },
      note: null,
    };
  } catch {
    return document(
      `Esta foto não abre aqui, então vai inteira, como documento, ${place}`,
    );
  }
}

/** What the Rust side needs to know, which the bytes do not say. */
export const describe = (
  { kind, name, mimetype, picture }: Attached,
  caption: string,
): Omit<FileRequest, 'key' | 'jid'> => ({
  kind,
  ...(caption ? { caption } : {}),
  ...(kind === 'document'
    ? { fileName: name, ...(mimetype ? { mimetype } : {}) }
    : {}),
  ...(picture
    ? {
        width: picture.width,
        height: picture.height,
        thumbnail: picture.thumbnail,
      }
    : {}),
});
