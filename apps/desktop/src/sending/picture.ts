import { bare } from './jpeg.ts';

/** The longer side of a photo that is sent, as WhatsApp does. */
const longest = 1600;
const thumbnailSide = 100;

/** The size within `limit` with the same shape. Never larger than it is. */
export function fit(
  width: number,
  height: number,
  limit: number,
): { width: number; height: number } {
  const scale = Math.min(1, limit / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** A photo as it goes: what the camera wrote in it, such as the place, stays behind. */
export type Picture = {
  blob: Blob;
  width: number;
  height: number;
  /** Base64 of a tiny JPEG. */
  thumbnail: string;
};

async function draw(
  image: HTMLImageElement,
  limit: number,
  quality: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  // Both sizes are already turned as the camera was held.
  const side = fit(image.naturalWidth, image.naturalHeight, limit);
  const canvas = document.createElement('canvas');
  Object.assign(canvas, side);
  const context = canvas.getContext('2d')!;
  // JPEG has no transparency, and without this it would be black.
  context.fillStyle = 'white';
  context.fillRect(0, 0, side.width, side.height);
  context.drawImage(image, 0, 0, side.width, side.height);
  const type = 'image/jpeg';
  const drawn = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, type, quality),
  );
  if (!drawn) throw new Error('not drawn');
  const bytes = bare(new Uint8Array(await drawn.arrayBuffer()));
  return { blob: new Blob([bytes], { type }), ...side };
}

/** Draws the photo again as a JPEG. Rejects when this system cannot open it. */
export async function remake(file: Blob): Promise<Picture> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const photo = await draw(image, longest, 0.85);
    const tiny = await draw(image, thumbnailSide, 0.5);
    const bytes = new Uint8Array(await tiny.blob.arrayBuffer());
    return { ...photo, thumbnail: btoa(String.fromCharCode(...bytes)) };
  } finally {
    URL.revokeObjectURL(url);
  }
}
