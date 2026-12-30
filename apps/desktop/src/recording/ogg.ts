/** Opus always counts its time at this rate. */
export const rate = 48_000;
/** What the encoder puts before the sound, in samples: WebKit says the same on macOS and Linux. */
const lead = 312;
/** A page says the size of each packet in 255 parts at most, and each takes up to six. */
const perPage = 40;

/**
 * How many samples a packet holds, from its first byte (RFC 6716, 3.1). The encoder of WebKitGTK
 * says 100 ms for each one, whatever is inside.
 */
export function samplesOf(packet: Uint8Array): number {
  const [first = 0, second = 0] = packet;
  const kind = first >> 3;
  const milliseconds =
    kind < 12
      ? [10, 20, 40, 60][kind & 3]!
      : kind < 16
        ? [10, 20][kind & 1]!
        : [2.5, 5, 10, 20][kind & 3]!;
  const count = [1, 2, 2, second & 63][first & 3]!;
  return (count * milliseconds * rate) / 1000;
}

/** How long they play, in seconds. */
export const lengthOf = (packets: readonly Uint8Array[]): number =>
  Math.max(0, packets.reduce((sum, one) => sum + samplesOf(one), 0) - lead) /
  rate;

/**
 * 20 ms of silence, for where one encoder ends and another begins. Whoever plays the file does not
 * know of it, and the first packets of the other would be heard with what is left of the sound before
 * them, at times as loud as a file can be. This silence is of another kind (CELT only), and leaves
 * nothing to the hybrid packets that the encoders of the web views begin with. Before others of its
 * own kind, the sound would come up from it in some 60 ms.
 */
export const silence = Uint8Array.of(0xf8, 0xff, 0xfe);

const table = Uint32Array.from({ length: 256 }, (_, index) => {
  let rest = index << 24;
  for (let bit = 0; bit < 8; bit++)
    rest = rest & 0x80000000 ? (rest << 1) ^ 0x04c11db7 : rest << 1;
  return rest;
});
const checksum = (bytes: Uint8Array): number =>
  bytes.reduce(
    (sum, byte) => (sum << 8) ^ table[((sum >>> 24) ^ byte) & 255]!,
    0,
  );

const starts = 2;
const ends = 4;

function page(
  packets: readonly Uint8Array[],
  samples: number,
  number: number,
  flags: number,
): Uint8Array<ArrayBuffer> {
  const sizes = packets.flatMap(({ length }) => [
    ...Array<number>(Math.floor(length / 255)).fill(255),
    length % 255,
  ]);
  const head = 27 + sizes.length;
  const bytes = new Uint8Array(
    packets.reduce((sum, { length }) => sum + length, head),
  );
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('OggS'));
  bytes[5] = flags;
  view.setBigUint64(6, BigInt(samples), true);
  // The number of the stream: there is only one.
  view.setUint32(14, 1, true);
  view.setUint32(18, number, true);
  bytes[26] = sizes.length;
  bytes.set(sizes, 27);
  let at = head;
  for (const packet of packets) {
    bytes.set(packet, at);
    at += packet.length;
  }
  view.setInt32(22, checksum(bytes), true);
  return bytes;
}

/** Packets of Opus, of one channel, as the file of a voice message (RFC 3533 and 7845). */
export function ogg(packets: readonly Uint8Array[]): Blob {
  const words = new TextEncoder();
  const head = new Uint8Array(19);
  head.set(words.encode('OpusHead'));
  const view = new DataView(head.buffer);
  // The version, and the channels.
  head.set([1, 1], 8);
  view.setUint16(10, lead, true);
  view.setUint32(12, rate, true);
  // Without a name of who made it, nor any other word.
  const tags = new Uint8Array(16);
  tags.set(words.encode('OpusTags'));
  const pages = [page([head], 0, 0, starts), page([tags], 0, 1, 0)];
  let samples = 0;
  for (let from = 0; from < packets.length; from += perPage) {
    const some = packets.slice(from, from + perPage);
    for (const packet of some) samples += samplesOf(packet);
    const last = from + perPage >= packets.length;
    pages.push(page(some, samples, pages.length, last ? ends : 0));
  }
  return new Blob(pages, { type: 'audio/ogg; codecs=opus' });
}
