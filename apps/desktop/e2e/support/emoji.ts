import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What the fonts of the app draw, from `scripts/emoji-font.py`. */
const drawn = readFileSync(join(import.meta.dirname, 'emoji.txt'), 'utf8')
  .trim()
  .split('\n');

/** With U+FE0F, which says "as an emoji", after each character that alone can be a letter. */
const styled = (sequence: string): string =>
  sequence.replace(/\p{Emoji}(?!\p{Emoji_Modifier})/gu, (one) =>
    /\p{Emoji_Presentation}/u.test(one) ? one : `${one}\ufe0f`,
  );

/** Each emoji in the two ways in which people's devices send it. */
export const emoji = [...new Set(drawn.flatMap((one) => [one, styled(one)]))];

/** Of each font, and of one character and of several. */
export const someEmoji = ['😂', '❤️', '👍🏽', '👨‍👩‍👧', '1️⃣', '©️'];

/** 1️⃣ and the like: in code the digit is a letter of the system, and takes the emoji with it. */
export const isKey = (sequence: string): boolean => /^[\d#*]/.test(sequence);

/**
 * Runs in a page with the style sheet of the app, whose fonts are there: which of these are not drawn by its fonts. Each
 * drawing of ours is a third wider than the size of the letters, and those of the systems are not. ©, ®
 * and ™ alone are letters of the app, and so are `signs`, which begin with one of them.
 */
export function foreign(
  sequences: readonly string[],
  font: '--font' | '--font-code',
  signs: readonly string[] = [],
): string[] {
  const box = document.createElement('div');
  box.style.cssText = `position: absolute; visibility: hidden; font: 90px var(${font})`;
  const add = (text: string) => {
    const one = document.createElement('span');
    one.style.cssText = 'display: inline-block; white-space: pre';
    one.textContent = text;
    box.append(one);
    return one;
  };
  const letters = ['©', '®', '™'].map(add);
  const all = sequences.map(add);
  document.body.append(box);
  const widths = letters.map((one) => one.getBoundingClientRect().width);
  const wrong = sequences.filter((sequence, index) => {
    const { width } = all[index]!.getBoundingClientRect();
    const sign = sequence.length === 1 || signs.includes(sequence);
    const letter = sign ? widths['©®™'.indexOf(sequence[0]!)] : undefined;
    return Math.abs(width - (letter ?? 120)) > 1;
  });
  box.remove();
  return wrong;
}

/**
 * Runs there too: which of these do not look the same in bold and in italics, for which the web
 * view may draw them twice, or slanted.
 */
export function changed(sequences: readonly string[]): string[] {
  const font = getComputedStyle(document.documentElement).getPropertyValue(
    '--font',
  );
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [60, 60];
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const draw = (style: string, text: string) => {
    context.clearRect(0, 0, 60, 60);
    context.font = `${style} 30px ${font}`;
    context.fillText(text, 5, 40);
    return String(context.getImageData(0, 0, 60, 60).data);
  };
  const styles = ['600', 'italic 400', 'italic 600'];
  return sequences.filter((sequence) =>
    styles.some((style) => draw(style, sequence) !== draw('400', sequence)),
  );
}
