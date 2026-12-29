import type { PhotoQuality } from '../bridge.ts';
import { bare } from './jpeg.ts';

/** The longer side of a photo that is sent, and how much of it the JPEG keeps. */
const sizes = {
  // As WhatsApp does.
  standard: { longest: 1600, kept: 0.85 },
  // The side that the press measured in the HD photos of WhatsApp, which does not say it itself.
  high: { longest: 4096, kept: 0.92 },
} as const satisfies Record<PhotoQuality, object>;
let size: (typeof sizes)[PhotoQuality] = sizes.standard;
/** Of the photos chosen from now on. */
export const choosePhotoQuality = (quality: PhotoQuality): void => {
  size = sizes[quality];
};
const thumbnailSide = 100;
/** Of the still image of a video, which only this app shows. */
const posterSide = 800;

type Side = { width: number; height: number };

/** The size within `limit` with the same shape. Never larger than it is. */
export function fit(width: number, height: number, limit: number): Side {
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
  image: HTMLImageElement | HTMLVideoElement,
  whole: Side,
  limit: number,
  quality: number,
): Promise<{ blob: Blob } & Side> {
  const side = fit(whole.width, whole.height, limit);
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

const base64 = async (blob: Blob): Promise<string> =>
  btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));

/** Lets something open the file, and closes it whatever happens. */
async function opened<Result>(
  file: Blob,
  look: (url: string) => Promise<Result>,
): Promise<Result> {
  const url = URL.createObjectURL(file);
  try {
    return await look(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Draws the photo again as a JPEG. Rejects when this system cannot open it. */
export const remake = (file: Blob): Promise<Picture> =>
  opened(file, async (url) => {
    const { longest, kept } = size;
    const image = new Image();
    image.src = url;
    await image.decode();
    // Already turned as the camera was held.
    const { naturalWidth: width, naturalHeight: height } = image;
    const photo = await draw(image, { width, height }, longest, kept);
    const tiny = await draw(image, { width, height }, thumbnailSide, 0.5);
    return { ...photo, thumbnail: await base64(tiny.blob) };
  });

/** Some systems never say that they cannot open a file. */
const patience = 10_000;

const happens = (media: HTMLMediaElement, name: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(patience);
    const fail = () => reject(new Error('does not open'));
    media.addEventListener(name, () => resolve(), { once: true });
    media.addEventListener('error', fail, { once: true });
    signal.addEventListener('abort', fail, { once: true });
  });

/** Whole, as the runtime takes it. Unknown for a file that does not say it. */
const lengthOf = ({ duration }: HTMLMediaElement): number | null =>
  Number.isFinite(duration) ? Math.round(duration) : null;

/** Whether there is already an image to draw. Without one, drawing does nothing. */
const hasImage = (video: HTMLVideoElement): boolean => {
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width: 1, height: 1 });
  const context = canvas.getContext('2d')!;
  context.drawImage(video, 0, 0, 1, 1);
  return context.getImageData(0, 0, 1, 1).data[3] !== 0;
};

/** A video goes as it is, with a still image of its beginning. */
export type Film = Picture & { seconds: number | null };

/** Looks at the beginning of a video. Rejects when this system cannot play it. */
export const film = (file: Blob): Promise<Film> =>
  opened(file, async (url) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const ready = happens(video, 'loadeddata');
    video.src = url;
    try {
      await ready;
      const seconds = lengthOf(video);
      // Asking for an image breaks it with some decoders of Linux, and macOS can have none before.
      if (!hasImage(video)) {
        const seen = happens(video, 'seeked');
        video.currentTime = 0.001;
        await seen;
      }
      const whole = { width: video.videoWidth, height: video.videoHeight };
      // A file with sound only.
      if (!whole.width || !whole.height) throw new Error('no image');
      const still = await draw(video, whole, posterSide, 0.8);
      const tiny = await draw(video, whole, thumbnailSide, 0.5);
      return {
        blob: still.blob,
        ...whole,
        seconds,
        thumbnail: await base64(tiny.blob),
      };
    } finally {
      // Lets go of the file, which can be large.
      video.removeAttribute('src');
      video.load();
    }
  });

/** The length of an audio. Rejects when this system cannot play it. */
export const listen = (file: Blob): Promise<number | null> =>
  opened(file, async (url) => {
    const audio = new Audio();
    audio.preload = 'metadata';
    const ready = happens(audio, 'loadedmetadata');
    audio.src = url;
    try {
      await ready;
      return lengthOf(audio);
    } finally {
      audio.removeAttribute('src');
      audio.load();
    }
  });
