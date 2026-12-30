/** Invented stickers: squares of one color, as an encoder without loss writes them. */
const picture = (color: string, width: number, height: number): Buffer => {
  const data = Buffer.from(`2f00000000${color}`, 'hex');
  data.writeUInt32LE((width - 1) | ((height - 1) << 14), 1);
  return chunk('VP8L', data);
};
const RED = '0710fd8ffe070402c9fede3314d1ff8cfffce73ffff9cf7ffef37f';
const GREEN = '07d0ff88fe070402c9fede3314d1ff8cfffce73ffff9cf7ffef37f';

export function chunk(name: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(name, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
}

export const webp = (...chunks: Buffer[]): Buffer =>
  chunk('RIFF', Buffer.concat([Buffer.from('WEBP'), ...chunks]));

export const still = (width = 512, height = 512): Buffer =>
  webp(picture(RED, width, height));

const measures = (data: Buffer, at: number, width: number, height: number) => {
  data.writeUIntLE(width - 1, at, 3);
  data.writeUIntLE(height - 1, at + 3, 3);
  return data;
};
export const canvas = (flags: number, width = 512, height = 512): Buffer => {
  const data = measures(Buffer.alloc(10), 4, width, height);
  data[0] = flags;
  return chunk('VP8X', data);
};
export const frame = (
  color = RED,
  width = 512,
  height = 512,
  x = 0,
): Buffer => {
  const data = measures(Buffer.alloc(16), 6, width, height);
  data.writeUIntLE(x / 2, 0, 3);
  data[12] = 100;
  return chunk('ANMF', Buffer.concat([data, picture(color, width, height)]));
};
const loop = chunk('ANIM', Buffer.alloc(6));
/** Two colors, one after the other. */
export const animated = webp(canvas(2), loop, frame(RED), frame(GREEN));
/** As many different stickers as a test needs. */
export const sticker = (name: string) =>
  webp(canvas(2), chunk('EXIF', Buffer.from(name)));
