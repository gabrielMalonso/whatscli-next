import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lengthOf, ogg, samplesOf } from './ogg.ts';

/** From the definition, a bit at a time (RFC 3533, 6). */
function checksum(bytes: Uint8Array): number {
  let sum = 0;
  for (const byte of bytes)
    for (let bit = 7; bit >= 0; bit--) {
      const out = (sum >>> 31) ^ ((byte >> bit) & 1);
      sum = (sum << 1) ^ (out ? 0x04c11db7 : 0);
    }
  return sum >>> 0;
}

/** The pages of a file, and the packets in each. */
function read(bytes: Uint8Array) {
  const pages = [];
  for (let at = 0; at < bytes.length;) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + at);
    const count = bytes[at + 26]!;
    const sizes = [...bytes.subarray(at + 27, at + 27 + count)];
    const packets: Uint8Array[] = [];
    let from = at + 27 + count;
    let length = 0;
    for (const size of sizes) {
      length += size;
      if (size === 255) continue;
      packets.push(bytes.slice(from, (from += length)));
      length = 0;
    }
    const whole = bytes.slice(at, from);
    whole.fill(0, 22, 26);
    pages.push({
      mark: new TextDecoder().decode(bytes.subarray(at, at + 4)),
      flags: bytes[at + 5],
      samples: Number(view.getBigUint64(6, true)),
      number: view.getUint32(18, true),
      intact: view.getUint32(22, true) === checksum(whole),
      packets,
    });
    at = from;
  }
  return pages;
}

test('the length comes from each packet, not from what the encoder says', () => {
  // 20 ms, as WebKit makes them; 10 ms; 60 ms; two of 20 ms; three of 20 ms.
  for (const [packet, milliseconds] of [
    [[120], 20],
    [[248, 9], 20],
    [[112], 10],
    [[24], 60],
    [[121], 40],
    [[251, 3], 60],
  ] as const)
    assert.equal(samplesOf(Uint8Array.from(packet)), milliseconds * 48);
  const minute = Array.from({ length: 3000 }, () => Uint8Array.of(248, 1));
  assert.equal(Math.round(lengthOf(minute)), 60);
});

test('the file is Ogg with Opus and one channel, and holds every packet as it was', async () => {
  // Sizes around those where a packet needs one part more.
  const packets = [1, 80, 254, 255, 256, 510, 1275, ...Array(90).fill(70)].map(
    (length: number, at) => {
      const packet = new Uint8Array(length).fill(at);
      packet[0] = 248;
      return packet;
    },
  );
  const file = ogg(packets);
  assert.equal(file.type, 'audio/ogg; codecs=opus');
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Where the runtime looks.
  assert.equal(new TextDecoder().decode(bytes.subarray(28, 36)), 'OpusHead');
  assert.equal(bytes[37], 1);
  const pages = read(bytes);
  assert.ok(pages.every(({ mark, intact }) => mark === 'OggS' && intact));
  assert.deepEqual(
    pages.map(({ flags, number }) => [flags, number]),
    [
      [2, 0],
      [0, 1],
      [0, 2],
      [0, 3],
      [4, 4],
    ],
  );
  assert.deepEqual(
    pages.slice(2).flatMap((page) => page.packets),
    packets,
  );
  assert.equal(pages.at(-1)!.samples, packets.length * 960);
});
