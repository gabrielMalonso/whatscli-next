import { CommandError } from './errors.js';

/** The one type of a sticker, still or animated. */
export const STICKER_MIME = 'image/webp';
/** The most that WhatsApp Web takes for one sticker of a pack. */
export const MAX_STICKER_BYTES = 1024 * 1024;
/** WhatsApp's own stickers are squares of this many pixels. */
const STICKER_PIXELS = 512;

type Size = { width: number; height: number };
type Chunk = { name: string; data: Buffer };

const damaged = (): CommandError =>
  new CommandError(
    'INVALID_ARGUMENT',
    'A sticker must be a whole WebP image, still or animated; nothing was sent',
    { details: { reason: 'unsupported-sticker-format' } },
  );

function chunksOf(body: Buffer): Chunk[] {
  const chunks: Chunk[] = [];
  for (let at = 0; at < body.length;) {
    if (at + 8 > body.length) throw damaged();
    const bytes = body.readUInt32LE(at + 4);
    const data = body.subarray(at + 8, at + 8 + bytes);
    if (data.length < bytes) throw damaged();
    chunks.push({ name: body.toString('latin1', at, at + 4), data });
    // Each one starts at an even byte.
    at += 8 + bytes + (bytes % 2);
  }
  return chunks;
}

/** The size that the only picture among these chunks has in its own header. */
function pictureSize(chunks: Chunk[]): Size {
  const [picture, another] = chunks.filter(({ name }) =>
    ['VP8 ', 'VP8L'].includes(name),
  );
  if (!picture || another) throw damaged();
  const { name, data } = picture;
  if (name === 'VP8L' && data.length > 5 && data[0] === 0x2f) {
    const bits = data.readUInt32LE(1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (
    name === 'VP8 ' &&
    data.length > 10 &&
    (data[0]! & 1) === 0 &&
    data.toString('hex', 3, 6) === '9d012a'
  )
    return {
      width: data.readUInt16LE(6) & 0x3fff,
      height: data.readUInt16LE(8) & 0x3fff,
    };
  throw damaged();
}

/** Three bytes, as WebP writes the measures of a canvas and of a frame. */
const measure = (data: Buffer, at: number) => data.readUIntLE(at, 3);

/** The size of a WebP image, after its structure is found whole (RFC 9649). It draws nothing. */
function webpSize(file: Buffer): Size {
  if (
    file.length < 12 ||
    file.toString('latin1', 0, 4) !== 'RIFF' ||
    file.toString('latin1', 8, 12) !== 'WEBP'
  )
    throw damaged();
  const end = 8 + file.readUInt32LE(4);
  if (end > file.length) throw damaged();
  const chunks = chunksOf(file.subarray(12, end));
  const first = chunks[0];
  if (first?.name !== 'VP8X') return pictureSize(chunks);
  if (first.data.length < 10) throw damaged();
  const canvas = {
    width: measure(first.data, 4) + 1,
    height: measure(first.data, 7) + 1,
  };
  const frames = chunks.filter(({ name }) => name === 'ANMF');
  // What the SDK reads to say that the sticker moves.
  const animated = (first.data[0]! & 2) !== 0;
  if (animated !== frames.length > 0) throw damaged();
  if (!animated) {
    const { width, height } = pictureSize(chunks);
    if (width !== canvas.width || height !== canvas.height) throw damaged();
  }
  for (const { data } of frames) {
    if (data.length < 16) throw damaged();
    const width = measure(data, 6) + 1;
    const height = measure(data, 9) + 1;
    const picture = pictureSize(chunksOf(data.subarray(16)));
    if (
      picture.width !== width ||
      picture.height !== height ||
      measure(data, 0) * 2 + width > canvas.width ||
      measure(data, 3) * 2 + height > canvas.height
    )
      throw damaged();
  }
  return canvas;
}

/** Refuses a file that WhatsApp may not show as a sticker. Nothing is converted. */
export function stickerSize(file: Buffer): Size {
  const size = webpSize(file);
  if (size.width !== STICKER_PIXELS || size.height !== STICKER_PIXELS)
    throw new CommandError(
      'INVALID_ARGUMENT',
      `A sticker must have ${STICKER_PIXELS} by ${STICKER_PIXELS} pixels, and this one has ${size.width} by ${size.height}; nothing was sent`,
      { details: { reason: 'unsupported-sticker-size', ...size } },
    );
  return size;
}

export const stickerTooLarge = (): CommandError =>
  new CommandError(
    'INVALID_ARGUMENT',
    'A sticker can have 1 MiB at most; nothing was sent',
    { details: { reason: 'sticker-too-large' } },
  );

/** Whether a kept sticker moves, by the flag that the SDK reads; undefined when it is no WebP. */
export function moves(file: Buffer): boolean | undefined {
  if (
    file.toString('latin1', 0, 4) !== 'RIFF' ||
    file.toString('latin1', 8, 12) !== 'WEBP'
  )
    return undefined;
  return file.toString('latin1', 12, 16) === 'VP8X' && (file[20]! & 2) !== 0;
}
