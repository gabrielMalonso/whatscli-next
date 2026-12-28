import { stripVTControlCharacters } from 'node:util';
import stringWidth from 'string-width';

/** Colors are 0xRRGGBB. */
export type Style = {
  fg?: number;
  bg?: number;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
};
export type Span = { text: string; style?: Style };

const segmenter = new Intl.Segmenter('pt-BR', { granularity: 'grapheme' });
const widths = new Map<string, number>();

export function graphemes(text: string): string[] {
  return /^[\x20-\x7e\n]*$/.test(text)
    ? [...text]
    : [...segmenter.segment(text)].map(({ segment }) => segment);
}

function cellWidth(grapheme: string): number {
  let width = widths.get(grapheme);
  if (width === undefined) {
    width = Math.min(2, stringWidth(grapheme));
    if (widths.size > 5000) widths.clear();
    widths.set(grapheme, width);
  }
  return width;
}

export function textWidth(text: string): number {
  let width = 0;
  for (const grapheme of graphemes(text)) width += cellWidth(grapheme);
  return width;
}

/** WhatsApp content, names included, is untrusted terminal input. */
export function safeText(value: string): string {
  return stripVTControlCharacters(value)
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
      character === '\n' || character === '\u200d' ? character : '',
    );
}

/** One line of at most `width` cells, ending in an ellipsis when cut. */
export function clip(text: string, width: number): string {
  const line = safeText(text).replace(/\s*\n\s*/g, ' ');
  if (textWidth(line) <= width) return line;
  let result = '';
  let used = 0;
  for (const grapheme of graphemes(line)) {
    const size = cellWidth(grapheme);
    if (used + size > width - 1) break;
    result += grapheme;
    used += size;
  }
  return width > 0 ? `${result.trimEnd()}…` : '';
}

/** Wraps at spaces and breaks only words longer than a whole line. */
export function wrapSpans(spans: readonly Span[], width: number): Span[][] {
  type Glyph = { text: string; width: number; style: Style | undefined };
  const rows: Glyph[][] = [];
  let row: Glyph[] = [];
  let used = 0;
  const flush = (rest: Glyph[] = []) => {
    rows.push(row);
    row = rest;
    used = rest.reduce((sum, glyph) => sum + glyph.width, 0);
  };
  for (const { text, style } of spans)
    for (const grapheme of graphemes(text)) {
      if (grapheme === '\n') {
        flush();
        continue;
      }
      const size = cellWidth(grapheme);
      if (used + size > width) {
        if (grapheme === ' ') {
          flush();
          continue;
        }
        const space = row.findLastIndex((glyph) => glyph.text === ' ');
        if (space > 0) {
          const rest = row.slice(space + 1);
          row = row.slice(0, space);
          flush(rest);
        } else flush();
      }
      row.push({ text: grapheme, width: size, style });
      used += size;
    }
  rows.push(row);
  return rows.map((glyphs) => {
    const line: Span[] = [];
    for (const { text, style } of glyphs) {
      const last = line.at(-1);
      if (last && last.style === style) last.text += text;
      else line.push(style ? { text, style } : { text });
    }
    return line;
  });
}

export function spansWidth(spans: readonly Span[]): number {
  return spans.reduce((sum, span) => sum + textWidth(span.text), 0);
}

const BOLD = 1;
const ITALIC = 2;
const STRIKE = 4;

/** The block character whose set dots (two columns, three rows) are `bits`. */
function sextant(bits: number): string {
  if (bits === 0) return ' ';
  if (bits === 21) return '▌';
  if (bits === 42) return '▐';
  if (bits === 63) return '█';
  return String.fromCodePoint(
    0x1fb00 + bits - 1 - Number(bits > 21) - Number(bits > 42),
  );
}

/**
 * A grid of cells. Each cell also has 2x3 dots, so shapes can end at a third
 * of a row and have round corners. Dots are resolved to one character with two
 * colors when the frame is written.
 */
export class Canvas {
  readonly chars: string[];
  private readonly fg: Int32Array;
  private readonly bg: Int32Array;
  private readonly attrs: Uint8Array;
  private readonly dots = new Map<number, number[]>();
  private top = 0;
  private bottom: number;

  constructor(
    readonly width: number,
    readonly height: number,
    background: number,
  ) {
    const size = width * height;
    this.chars = Array.from<string>({ length: size }).fill(' ');
    this.fg = new Int32Array(size).fill(0xffffff);
    this.bg = new Int32Array(size).fill(background);
    this.attrs = new Uint8Array(size);
    this.bottom = height;
  }

  /** Limits drawing to these rows until the callback returns. */
  clipRows(top: number, bottom: number, draw: () => void): void {
    const before = [this.top, this.bottom] as const;
    this.top = Math.max(0, top);
    this.bottom = Math.min(this.height, bottom);
    draw();
    [this.top, this.bottom] = before;
  }

  private inside(x: number, y: number): boolean {
    return x >= 0 && x < this.width && y >= this.top && y < this.bottom;
  }

  fill(x: number, y: number, w: number, h: number, color: number): void {
    this.erase(x, y, w, h);
    for (let row = y; row < y + h; row++)
      for (let column = x; column < x + w; column++) {
        if (!this.inside(column, row)) continue;
        const cell = row * this.width + column;
        this.bg[cell] = color;
        this.dots.delete(cell);
      }
  }

  /** Removes the text in these cells, with any wide character they cut in half. */
  erase(x: number, y: number, w: number, h: number): void {
    for (let row = y; row < y + h; row++)
      for (let column = x; column <= x + w; column++) {
        if (!this.inside(column, row)) continue;
        const cell = row * this.width + column;
        const half = this.chars[cell] === '';
        if (column === x && half && column > 0) this.chars[cell - 1] = ' ';
        if (column === x + w && !half) continue;
        this.chars[cell] = ' ';
        this.attrs[cell] = 0;
      }
  }

  private dot(px: number, py: number, color: number): void {
    const x = Math.floor(px / 2);
    const y = Math.floor(py / 3);
    if (!this.inside(x, y)) return;
    const cell = y * this.width + x;
    let dots = this.dots.get(cell);
    if (!dots) {
      dots = Array.from<number>({ length: 6 }).fill(this.bg[cell] ?? 0);
      this.dots.set(cell, dots);
    }
    dots[(py - y * 3) * 2 + (px - x * 2)] = color;
  }

  /** A rounded rectangle in dots: two per column, three per row. */
  roundRect(px: number, py: number, w: number, h: number, color: number): void {
    const corner = (x: number, y: number) =>
      Math.min(x - px, px + w - 1 - x) + Math.min(y - py, py + h - 1 - y) < 1;
    const firstRow = Math.ceil(py / 3);
    const lastRow = Math.floor((py + h) / 3);
    const firstColumn = Math.ceil(px / 2);
    const lastColumn = Math.floor((px + w) / 2);
    this.fill(
      firstColumn,
      firstRow,
      lastColumn - firstColumn,
      lastRow - firstRow,
      color,
    );
    for (let y = py; y < py + h; y++)
      for (let x = px; x < px + w; x++) {
        const cellX = Math.floor(x / 2);
        const cellY = Math.floor(y / 3);
        const whole =
          cellX >= firstColumn &&
          cellX < lastColumn &&
          cellY >= firstRow &&
          cellY < lastRow;
        if (!corner(x, y)) {
          if (!whole) this.dot(x, y, color);
        }
      }
  }

  /** A circle five columns wide and three rows tall. */
  circle(x: number, y: number, color: number): void {
    for (let row = 0; row < 9; row++)
      for (let column = 0; column < 10; column++) {
        // A dot is half a cell wide and two thirds of a cell width tall.
        const dx = (column - 4.5) / 2;
        const dy = ((row - 4) * 2) / 3;
        if (dx * dx + dy * dy <= 5.6)
          this.dot(x * 2 + column, y * 3 + row, color);
      }
  }

  /** Draws one line and returns the column after it. The background is kept unless given. */
  text(x: number, y: number, value: string, style: Style = {}): number {
    let column = x;
    for (const grapheme of graphemes(value)) {
      const size = cellWidth(grapheme);
      if (size === 0) continue;
      for (let offset = 0; offset < size; offset++) {
        if (!this.inside(column + offset, y)) continue;
        const cell = y * this.width + column + offset;
        const dots = this.dots.get(cell);
        if (dots) {
          this.bg[cell] = dots.toSorted(
            (a, b) =>
              dots.filter((dot) => dot === b).length -
              dots.filter((dot) => dot === a).length,
          )[0]!;
          this.dots.delete(cell);
        }
        this.chars[cell] =
          offset === 0 ? (column + size > this.width ? ' ' : grapheme) : '';
        if (style.fg !== undefined) this.fg[cell] = style.fg;
        if (style.bg !== undefined) this.bg[cell] = style.bg;
        this.attrs[cell] =
          (style.bold ? BOLD : 0) |
          (style.italic ? ITALIC : 0) |
          (style.strike ? STRIKE : 0);
      }
      column += size;
    }
    return column;
  }

  spans(
    x: number,
    y: number,
    spans: readonly Span[],
    base: Style = {},
  ): number {
    let column = x;
    for (const span of spans)
      column = this.text(column, y, span.text, { ...base, ...span.style });
    return column;
  }

  /** A one-row label with round ends. Returns the column after it. */
  pill(
    x: number,
    y: number,
    value: string,
    style: { fg: number; bg: number; bold?: boolean },
  ): number {
    this.text(x, y, '\ue0b6', { fg: style.bg });
    const end = this.text(x + 1, y, value, style);
    this.text(end, y, '\ue0b4', { fg: style.bg });
    return end + 1;
  }

  /** The visible characters, without colors. */
  plain(): string[] {
    return Array.from({ length: this.height }, (_, y) =>
      this.chars.slice(y * this.width, (y + 1) * this.width).join(''),
    );
  }

  /** Each row as terminal output, starting at its first column. */
  rows(): string[] {
    const rgb = (color: number) =>
      `${color >> 16};${(color >> 8) & 255};${color & 255}`;
    return Array.from({ length: this.height }, (_, y) => {
      let output = '';
      let fg = -1;
      let bg = -1;
      let attrs = -1;
      for (let x = 0; x < this.width; x++) {
        const cell = y * this.width + x;
        let char = this.chars[cell]!;
        if (char === '') continue;
        let foreground = this.fg[cell]!;
        let background = this.bg[cell]!;
        const dots = this.dots.get(cell);
        if (dots) {
          background = dots[0]!;
          foreground = dots.find((dot) => dot !== background) ?? background;
          char = sextant(
            dots.reduce(
              (bits, dot, index) =>
                bits | (dot === background ? 0 : 1 << index),
              0,
            ),
          );
        }
        if (this.attrs[cell] !== attrs) {
          attrs = this.attrs[cell]!;
          output += `\x1b[0${attrs & BOLD ? ';1' : ''}${attrs & ITALIC ? ';3' : ''}${attrs & STRIKE ? ';9' : ''}m`;
          fg = bg = -1;
        }
        if (background !== bg) output += `\x1b[48;2;${rgb((bg = background))}m`;
        if (foreground !== fg && char !== ' ')
          output += `\x1b[38;2;${rgb((fg = foreground))}m`;
        output += char;
        // Terminals disagree about the width of some emoji: say where the next cell is.
        if (this.chars[cell + 1] === '' && x + 1 < this.width)
          output += `\x1b[${x + 3}G`;
      }
      return output;
    });
  }
}
