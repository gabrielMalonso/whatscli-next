/** The checksum of an Ogg page (RFC 3533), over the page with zeroes in its place. */
function checksum(data: Buffer): number {
  let sum = 0;
  for (const byte of data) {
    sum ^= byte << 24;
    for (let bit = 0; bit < 8; bit++)
      sum = sum & 0x80000000 ? (sum << 1) ^ 0x04c11db7 : sum << 1;
  }
  return sum >>> 0;
}

/** Invented sounds: whole Ogg pages of Opus (RFC 7845) that say how long they are, and play nothing. */
function page(flags: number, granule: number, number: number, packet: Buffer) {
  const head = Buffer.alloc(27);
  head.write('OggS', 'latin1');
  head[5] = flags;
  head.writeBigInt64LE(BigInt(granule), 6);
  head.writeUInt32LE(1, 14);
  head.writeUInt32LE(number, 18);
  const sizes: number[] = [];
  for (let left = packet.length; ; left -= 255) {
    sizes.push(Math.min(left, 255));
    if (left < 255) break;
  }
  head[26] = sizes.length;
  const whole = Buffer.concat([head, Buffer.from(sizes), packet]);
  whole.writeUInt32LE(checksum(whole), 22);
  return whole;
}

/** Another name is another file. */
export function opus(name: string, seconds = 3): Buffer {
  const start = Buffer.alloc(19);
  start.write('OpusHead', 'latin1');
  start[8] = start[9] = 1;
  start.writeUInt32LE(48_000, 12);
  const tags = Buffer.alloc(16);
  tags.write('OpusTags', 'latin1');
  return Buffer.concat([
    page(2, 0, 0, start),
    page(0, 0, 1, tags),
    page(4, seconds * 48_000, 2, Buffer.from(`Fictional sound ${name}`)),
  ]);
}
