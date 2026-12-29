/**
 * The JPEG without what is written in it about the photo: only what is needed to draw it, and
 * its colors, stay. A drawn photo carries nothing of the camera, but macOS writes a block of
 * its own in it, and this way nobody depends on what a system puts there.
 */
export function bare(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  for (;;) {
    const kind = bytes[at + 1];
    if (bytes[at] !== 0xff || kind === undefined || at + 4 > bytes.length)
      throw new Error('not a JPEG');
    // From here on it is the image itself.
    if (kind === 0xda) break;
    const end = at + 2 + (bytes[at + 2]! << 8) + bytes[at + 3]!;
    // APP0 is the format's own, and APP2 can hold the colors.
    const about = (kind > 0xe0 && kind <= 0xef) || kind === 0xfe;
    const colors =
      kind === 0xe2 &&
      String.fromCharCode(...bytes.subarray(at + 4, at + 15)) === 'ICC_PROFILE';
    if (!about || colors) kept.push(bytes.subarray(at, end));
    at = end;
  }
  kept.push(bytes.subarray(at));
  const result = new Uint8Array(
    kept.reduce((total, part) => total + part.length, 0),
  );
  let to = 0;
  for (const part of kept) {
    result.set(part, to);
    to += part.length;
  }
  return result;
}
