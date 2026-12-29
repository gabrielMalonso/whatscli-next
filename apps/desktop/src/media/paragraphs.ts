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

/** The words that show one after the other. The rest of a long text comes with the last of them. */
const following = 60;

/**
 * When each word shows, as a part of the time that all of them take, from the place of the first
 * one of `text` in the whole. A short text takes less. Spaces stay with the word before them.
 */
export function inTurn(
  text: string,
  first: number,
  total: number,
): { text: string; at: number }[] {
  const words = text.match(/\S+\s*/g) ?? [];
  const alone = words.slice(0, Math.max(0, following - first));
  const rest = words.slice(alone.length).join('');
  const last = Math.max(24, Math.min(total, following)) - 1;
  const turns = alone.map((text, at) => ({ text, at: (first + at) / last }));
  return rest ? [...turns, { text: rest, at: 1 }] : turns;
}

/** Where the first word of each piece is, and how many there are. */
export function placesOf(pieces: readonly Piece[]) {
  let total = 0;
  const first = new Map(
    pieces.map((piece) => {
      const place = total;
      total += piece.text.match(/\S+/g)?.length ?? 0;
      return [piece, place];
    }),
  );
  return { first, total };
}

/** Which piece is said at this second, or -1 before the first. */
export const pieceAt = (
  pieces: readonly { start: number }[],
  time: number,
): number =>
  // A player can stand a little before where it was sent.
  pieces.findLastIndex(({ start }) => start <= time + 0.05);
