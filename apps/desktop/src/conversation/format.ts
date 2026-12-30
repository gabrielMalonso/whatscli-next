import { phonesAmong } from '../list/typed.ts';
import { bareLink, bareStart } from './bare.ts';

/** WhatsApp's text marks as a tree. It never makes HTML: React draws the tree as text. */
export type Inline =
  | string
  | { type: 'bold' | 'italic' | 'strike'; children: Inline[] }
  | { type: 'code'; text: string }
  /** `before` is what the address needs to open, when it was written without it. */
  | { type: 'link'; text: string; before?: 'https://' | 'mailto:' }
  /** A telephone number: as it was written, and whole, as it was understood. */
  | { type: 'phone'; text: string; phone: string };
export type Block =
  | { type: 'text' | 'quote'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'list'; start: number | null; items: Inline[][] };

const marks = { '*': 'bold', _: 'italic', '~': 'strike' } as const;
type Mark = keyof typeof marks;
const word = /[\p{L}\p{N}]/u;
const space = /\s/;
const isWord = (character: string | undefined): boolean =>
  character !== undefined && word.test(character);
const isSpace = (character: string | undefined): boolean =>
  character === undefined || space.test(character);

/** An address without the punctuation after it. A `)` stays when its `(` is in the address. */
function trimmed(address: string): string {
  let open = 0;
  for (const character of address)
    if (character === '(') open++;
    else if (character === ')') open--;
  let end = address.length;
  for (; /[.,;:!?)\]}'"`>”’»…]/.test(address[end - 1]!); end--)
    if (address[end - 1] === ')' && open++ >= 0) break;
  return address.slice(0, end);
}

const specials = `https?:\\/\\/|\`\`\`|[*_~\`]|${bareStart}`;

/** Plain text, with the telephone numbers in it apart. */
function withPhones(text: string): Inline[] {
  const result: Inline[] = [];
  let done = 0;
  for (const { at, text: written, phone } of phonesAmong(text)) {
    if (at > done) result.push(text.slice(done, at));
    result.push({ type: 'phone', text: written, phone });
    done = at + written.length;
  }
  if (done < text.length) result.push(text.slice(done));
  return result;
}

/** Marks inside one paragraph. Reads the text once per nesting level, at most four. */
export function parseInline(text: string, inside = ''): Inline[] {
  const result: Inline[] = [];
  const special = new RegExp(specials, 'giu');
  /** Where the search for a closing mark already failed, so it is not repeated. */
  const missing: Record<string, number> = {};
  let done = 0;
  const add = (from: number, to: number, node: Inline) => {
    result.push(...withPhones(text.slice(done, from)), node);
    done = special.lastIndex = to;
  };
  for (let found; (found = special.exec(text));) {
    const at = found.index;
    const mark = found[0];
    if (mark.includes('.')) {
      const link = bareLink(
        text.slice(Math.max(0, at - 3), at),
        mark,
        text.slice(at + mark.length),
      );
      if (link) {
        const shown = trimmed(link.text);
        add(at, at + shown.length, { ...link, type: 'link', text: shown });
      } else special.lastIndex = at + 1;
      continue;
    }
    if (mark.length > 3) {
      if (isWord(text[at - 1])) continue;
      const address = /^\S+/.exec(text.slice(at))![0];
      const link = trimmed(address);
      if (link.length > mark.length)
        add(at, at + link.length, { type: 'link', text: link });
      continue;
    }
    if (at < (missing[mark] ?? 0)) continue;
    if (mark.startsWith('`')) {
      const from = at + mark.length;
      const end = text.indexOf(mark, from);
      const inner = text.slice(from, end);
      if (end < 0) missing[mark] = text.length;
      else if (inner.trim() && (mark.length > 1 || !inner.includes('\n')))
        add(at, end + mark.length, { type: 'code', text: inner });
      continue;
    }
    if (inside.includes(mark) || isWord(text[at - 1]) || isSpace(text[at + 1]))
      continue;
    const line = text.indexOf('\n', at);
    const limit = line < 0 ? text.length : line;
    let end = text.indexOf(mark, at + 2);
    while (
      end >= 0 &&
      end < limit &&
      (isSpace(text[end - 1]) || isWord(text[end + 1]))
    )
      end = text.indexOf(mark, end + 1);
    if (end < 0 || end >= limit) missing[mark] = limit;
    else
      add(at, end + 1, {
        type: marks[mark as Mark],
        children: parseInline(text.slice(at + 1, end), inside + mark),
      });
  }
  result.push(...withPhones(text.slice(done)));
  return result;
}

/** A message's text as paragraphs, code, quotes and lists. */
export function parseText(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.split('\n');
  let plain: string[] = [];
  const flush = () => {
    if (plain.length)
      blocks.push({ type: 'text', children: parseInline(plain.join('\n')) });
    plain = [];
  };
  let open = true;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (open && line.startsWith('```')) {
      // Alone on its lines it is a block; inside a line it stays there.
      let end = index;
      while (
        end < lines.length &&
        !(end === index ? line.slice(3) : lines[end]!).includes('```')
      )
        end++;
      if (end === lines.length) open = false;
      else if (lines[end]!.trimEnd().endsWith('```')) {
        const code = lines
          .slice(index, end + 1)
          .join('\n')
          .trimEnd()
          .slice(3, -3)
          .replace(/^\n|\n$/g, '');
        if (code.trim() && !code.includes('```')) {
          flush();
          blocks.push({ type: 'code', text: code });
          index = end;
          continue;
        }
      }
    }
    const quote = /^> ?(?=\S)(.*)$/.exec(line);
    const item = /^(?:[-*]|(\d{1,3})\.) +(\S.*)$/.exec(line);
    if (quote) {
      flush();
      blocks.push({ type: 'quote', children: parseInline(quote[1]!) });
    } else if (item) {
      flush();
      const start = item[1] === undefined ? null : Number(item[1]);
      const before = blocks.at(-1);
      const content = parseInline(item[2]!);
      if (
        before?.type === 'list' &&
        (start === null
          ? before.start === null
          : before.start !== null &&
            start === before.start + before.items.length)
      )
        before.items.push(content);
      else blocks.push({ type: 'list', start, items: [content] });
    } else plain.push(line);
  }
  flush();
  return blocks;
}
