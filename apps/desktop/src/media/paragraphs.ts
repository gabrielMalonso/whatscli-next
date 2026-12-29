type Piece = { text: string };

/** Long enough for a paragraph of its own: about four lines in a bubble. */
const enough = 180;
/** Shorter than this, the end of a text stays with what comes before it. */
const little = 60;

/** The end of a sentence. A short word with a dot can be "Sr." or "R.", so it ends none. */
const ending = /(?:[!?…]|[\p{L}\d]{4}\.)["”’)]?$/u;
const between =
  /(?<=[!?…]["”’)]?|[\p{L}\d]{4}\.["”’)]?)\s+(?=["“‘(¿¡]?[\p{Lu}\d])/u;

/** For words that came without times. */
export const sentencesOf = (words: string): Piece[] =>
  words
    .split(between)
    .filter(Boolean)
    .map((text) => ({ text }));

const lengthOf = (pieces: readonly Piece[]): number =>
  pieces.reduce((sum, { text }) => sum + text.length + 1, 0);

/** The pieces in paragraphs, which break only after a sentence. No word changes, nor its place. */
export function paragraphsOf<One extends Piece>(
  pieces: readonly One[],
): One[][] {
  const found: One[][] = [];
  for (const piece of pieces) {
    const last = found.at(-1);
    if (last && (lengthOf(last) < enough || !ending.test(last.at(-1)!.text)))
      last.push(piece);
    else found.push([piece]);
  }
  if (found.length > 1 && lengthOf(found.at(-1)!) < little)
    found.at(-2)!.push(...found.pop()!);
  return found;
}

/** Which piece is said at this second, or -1 before the first. */
export const pieceAt = (
  pieces: readonly { start: number }[],
  time: number,
): number =>
  // A player can stand a little before where it was sent.
  pieces.findLastIndex(({ start }) => start <= time + 0.05);
