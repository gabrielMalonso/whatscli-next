/** How much of a file is drawn, in bytes: more of it would hold the app while it is laid out. */
export const mostBytes = 500_000;

/**
 * The words of a file: in UTF-8, in UTF-16 when it begins by saying so, or else in Windows-1252,
 * in which every byte is a letter. Of a longer one only the beginning, up to the end of a line.
 */
export function decode(
  file: Uint8Array,
  most = mostBytes,
): { text: string; cut: boolean } {
  const cut = file.length > most;
  const bytes = file.subarray(0, most);
  // As a stream, a letter that the end cuts is not a wrong one.
  const read = (as: string, fatal = false) =>
    new TextDecoder(as, { fatal }).decode(bytes, { stream: cut });
  const words = () => {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return read('utf-16le');
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return read('utf-16be');
    try {
      return read('utf-8', true);
    } catch {
      return read('windows-1252');
    }
  };
  const text = words().replace(/\r\n?/g, '\n');
  const end = cut ? text.lastIndexOf('\n') : -1;
  return { text: end > 0 ? text.slice(0, end) : text, cut };
}
