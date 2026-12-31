/** A part of a line, as PDF.js gives it: its words, and where they are on the paper. */
export type Piece = {
  str: string;
  /** The line ends after it. */
  hasEOL: boolean;
  /** Its size and its direction, and then its corner. */
  transform: readonly number[];
  width: number;
};
/** A part of the text of a page, from one character to before another. */
export type Part = { from: number; to: number };

/** In place of a hyphen that a line ends with, which can be of the word or only of the line. */
const broken = '\u0001';
/** A letter without its accent and case, a sign as it is typed, or nothing. */
function plainOf(character: string): string {
  if (character < '\u0080') return character.toLowerCase();
  return character
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cc}\p{Cf}]/gu, '')
    .replace(/[‘-‛′]/g, "'")
    .replace(/[“-‟«»″]/g, '"')
    .replace(/[‐-―−]/g, '-');
}

/** A text to compare, and which character of the real one each of its own comes from. */
function plain(text: string): { plain: string; places: Uint32Array } {
  const found: string[] = [];
  const places: number[] = [];
  const add = (characters: string, at: number) => {
    for (let index = 0; index < characters.length; index++) places.push(at);
    found.push(characters);
  };
  const breaks = /(?<=[\p{L}\p{N}])[-‐\u00ad][^\S\n]*\n\s*(?=[\p{L}\p{N}])/uy;
  for (let at = 0; at < text.length;) {
    const character = String.fromCodePoint(text.codePointAt(at)!);
    breaks.lastIndex = at;
    const [whole] = /[-‐\u00ad]/.test(character)
      ? (breaks.exec(text) ?? [])
      : [];
    if (whole) add(broken, at);
    else if (!/\s/.test(character)) add(plainOf(character), at);
    // However many there are, and also the end of a line, it is one space.
    else if (found.at(-1) !== ' ') add(' ', at);
    at += whole?.length ?? character.length;
  }
  return { plain: found.join(''), places: Uint32Array.from(places) };
}

/** What finds the same words in other letters, or null when there is nothing to look for. */
export function patternOf(typed: string): RegExp | null {
  const wanted = plain(typed).plain.trim();
  if (!wanted) return null;
  const each = Array.from(wanted, (character) =>
    character === '-'
      ? `[-${broken}]`
      : character.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&'),
  );
  return new RegExp(each.join(`${broken}?`), 'gu');
}

/** The words of one page, in the order that the PDF gives them. */
export class PageWords {
  readonly text: string;
  /** Where each piece begins in the text. */
  readonly starts: Uint32Array;
  /** Of each piece, in points of the paper: where it begins, and how far it goes. */
  private readonly lines: Float32Array;
  /** Only once it is searched. */
  private compared: ReturnType<typeof plain> | undefined;

  constructor(pieces: readonly Piece[]) {
    this.starts = new Uint32Array(pieces.length);
    this.lines = new Float32Array(4 * pieces.length);
    let text = '';
    for (const [index, piece] of pieces.entries()) {
      const { str, hasEOL, transform, width } = piece;
      const [a = 1, b = 0, , , x = 0, y = 0] = transform;
      const size = Math.hypot(a, b) || 1;
      this.starts[index] = text.length;
      this.lines.set([x, y, (a / size) * width, (b / size) * width], 4 * index);
      text += hasEOL ? `${str}\n` : str;
    }
    this.text = text;
  }

  get isBlank(): boolean {
    return !this.text.trim();
  }

  find(pattern: RegExp): Part[] {
    this.compared ??= plain(this.text);
    const { plain: compared, places } = this.compared;
    return Array.from(
      compared.matchAll(pattern),
      ({ 0: { length }, index }) => {
        const last = places[index + length - 1]!;
        return {
          from: places[index]!,
          to: last + String.fromCodePoint(this.text.codePointAt(last)!).length,
        };
      },
    );
  }

  /** The piece that has a character, and how far in it that is. */
  pieceAt(character: number): { piece: number; offset: number } {
    let from = 0;
    let to = this.starts.length - 1;
    while (from < to) {
      const middle = Math.ceil((from + to) / 2);
      if (this.starts[middle]! <= character) from = middle;
      else to = middle - 1;
    }
    return { piece: from, offset: character - this.starts[from]! };
  }

  /** Where a character is on the paper, as if all in its piece were as wide. */
  pointOf(character: number): [x: number, y: number] {
    const { piece, offset } = this.pieceAt(character);
    const next = this.starts[piece + 1] ?? this.text.length;
    const part = offset / Math.max(1, next - this.starts[piece]!);
    const line = this.lines.subarray(4 * piece);
    const [x = 0, y = 0, right = 0, up = 0] = line;
    return [x + part * right, y + part * up];
  }
}

/** Letters to keep, at most: about 32 MB, and more than a thousand full pages. */
const mostKept = 4_000_000;

/** The words of the pages that were read. Those past the limit are read again each time. */
export class Texts {
  private readonly read: (page: number) => Promise<PageWords>;
  private readonly most: number;
  private readonly kept = new Map<number, PageWords>();
  private size = 0;

  constructor(
    read: (page: number) => Promise<PageWords>,
    most: number = mostKept,
  ) {
    this.read = read;
    this.most = most;
  }

  async of(page: number): Promise<PageWords> {
    const known = this.kept.get(page);
    if (known) return known;
    const words = await this.read(page);
    if (!this.kept.has(page) && this.size + words.text.length <= this.most) {
      this.kept.set(page, words);
      this.size += words.text.length;
    }
    return words;
  }
}
