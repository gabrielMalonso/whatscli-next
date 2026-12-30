/** Those that are typed most. With no letter or one after the `:`, none of them looks for emoji. */
const faces: Readonly<Record<string, string>> = {
  ':)': '🙂',
  ':(': '🙁',
  ';)': '😉',
  ':D': '😃',
  ':P': '😛',
  ':p': '😛',
  ':O': '😮',
  ':o': '😮',
  ':*': '😘',
  ':|': '😐',
  ':/': '😕',
  ":'(": '😢',
  '<3': '❤️',
  '</3': '💔',
};

/** Whether what comes next is code, as WhatsApp writes it: between one ` in a line, or three. */
function inCode(before: string): boolean {
  const blocks = before.split('```');
  if (blocks.length % 2 === 0) return true;
  const line = blocks.at(-1)!.split('\n').at(-1)!;
  return line.split('`').length % 2 === 0;
}

export type Face = { from: number; to: number; emoji: string };

/** The face that is the whole word that ends there: so never part of an hour or of a link. */
function faceAt(text: string, to: number): Face | null {
  const [word] = /\S+$/.exec(text.slice(0, to)) ?? [];
  if (!word || /^\S/.test(text.slice(to))) return null;
  // Also with a nose.
  const face = word.replace(/^([:;])-/, '$1');
  const from = to - word.length;
  return Object.hasOwn(faces, face) && !inCode(text.slice(0, from))
    ? { from, to, emoji: faces[face]! }
    : null;
}

/** Both have the same length. */
const straight = (text: string): string => text.replaceAll('’', "'");

/** What the system calls the changes of a text that come from typing. */
const typing =
  /^(insert(Text|LineBreak|Paragraph|CompositionText|FromComposition)|delete(CompositionText|ContentBackward))$/;

/**
 * Follows a text box, to know what was typed there in one go. Only that becomes an emoji: not what
 * was pasted, nor what an undo brought back.
 */
export class Typed {
  /** With straight quotes, which macOS can bend a moment after they were typed. */
  private text = '';
  private from = 0;
  private to = 0;

  /** The text changed. The kind and what came in are those of the `input` event. */
  heard(value: string, caret: number, kind: string, came: string | null): void {
    const text = straight(value);
    const { text: before, from, to } = this;
    // Only a quote was bent. The caret goes back to where it was after this.
    if (text === before) return;
    // A name chosen from a list comes whole, with its space, and what looks like a face in it is not.
    const typed = typing.test(kind) && !/\S\s/.test(came ?? '');
    // A new line comes without saying what it is.
    const length = typed && kind.startsWith('i') ? (came ?? '\n').length : 0;
    const start = Math.max(0, caret - length);
    // The rest is as it was: the box can also have got another text meanwhile.
    const goesOn =
      typed &&
      start >= from &&
      before.startsWith(text.slice(0, start)) &&
      before.slice(to) === text.slice(caret);
    this.text = text;
    this.to = caret;
    this.from = goesOn ? from : start;
  }

  private typedFace(to: number): Face | null {
    const face = faceAt(this.text, to);
    return face && face.from >= this.from ? face : null;
  }

  /** The face whose word was just ended, with a space or a new line. */
  ended(): Face | null {
    return /\s/.test(this.text.slice(this.from, this.to).at(-1) ?? '')
      ? this.typedFace(this.to - 1)
      : null;
  }

  /** The face at the caret of a text that leaves, which is its end too. */
  leaving(): Face | null {
    return this.typedFace(this.to);
  }

  /** Whether a face found before is still there in the text of the box, and still as typed. */
  holds({ from, to }: Face, text: string): boolean {
    return straight(text) === this.text && this.typedFace(to)?.from === from;
  }
}
