import { graphemes } from './tui-screen.js';

/** What a text box has, and where its cursor is. */
type Box = { readonly text: string; readonly cursor: number };

function step({ text, cursor }: Box, direction: -1 | 1, word: boolean): number {
  if (word) {
    if (direction < 0)
      return Math.max(0, text.slice(0, cursor).search(/\S+\s*$/));
    const next = /^\s*\S+/.exec(text.slice(cursor));
    return next ? cursor + next[0].length : text.length;
  }
  if (direction < 0)
    return cursor - (graphemes(text.slice(0, cursor)).at(-1)?.length ?? 0);
  return cursor + (graphemes(text.slice(cursor))[0]?.length ?? 0);
}

/** The box after a key that moves or deletes; null when the key does nothing in it. */
export function edit(box: Box, name: string, word: boolean): Box | null {
  const { text, cursor } = box;
  const at = (position: number): Box => ({ text, cursor: position });
  const cut = (from: number, to: number): Box => ({
    text: text.slice(0, from) + text.slice(to),
    cursor: from,
  });
  const lineStart = text.lastIndexOf('\n', cursor - 1) + 1;
  const nextBreak = text.indexOf('\n', cursor);
  const lineEnd = nextBreak < 0 ? text.length : nextBreak;
  switch (name) {
    case 'left':
      return at(step(box, -1, word));
    case 'right':
      return at(step(box, 1, word));
    case 'home':
      return at(lineStart);
    case 'end':
      return at(lineEnd);
    case 'backspace':
      return cut(step(box, -1, word), cursor);
    case 'delete':
      return cut(cursor, step(box, 1, word));
    case 'up':
    case 'down': {
      const target =
        name === 'up'
          ? lineStart > 0
            ? text.lastIndexOf('\n', lineStart - 2) + 1
            : -1
          : nextBreak < 0
            ? -1
            : nextBreak + 1;
      if (target < 0) return null;
      const end = text.indexOf('\n', target);
      return at(
        Math.min(target + cursor - lineStart, end < 0 ? text.length : end),
      );
    }
    default:
      return null;
  }
}
