import { useState } from 'react';
import type { ChangeEvent, KeyboardEvent, RefObject } from 'react';
import { Typed } from '../emoji/faces.ts';
import type { Face } from '../emoji/faces.ts';
import { write } from '../emoji/write.ts';
import { usePreferences } from '../settings/context.ts';
import { mac, sends } from './typing.ts';

/** Changes the faces that are typed in one text box into emoji. */
class Smileys {
  private readonly typed = new Typed();
  /** The one to change as soon as the key that ended its word is over. */
  private next: Face | null = null;
  /** As it was before the last change, for the undo. */
  private before = { text: '', caret: 0 };

  private draw(box: HTMLTextAreaElement, face: Face | null): void {
    this.next = null;
    const { value: text, selectionStart: caret } = box;
    if (!face || !this.typed.holds(face, text)) return;
    this.before = { text, caret };
    write(box, face.emoji, [face.from, face.to]);
    const after = caret + face.emoji.length - (face.to - face.from);
    box.setSelectionRange(after, after);
  }

  /** The text of the box changed. */
  heard(box: HTMLTextAreaElement, { inputType, data }: InputEvent): void {
    const { value, selectionStart } = box;
    this.typed.heard(value, selectionStart, inputType, data);
    const { text, caret } = this.before;
    // The undo selects what it brings back, and the next key would take its place.
    if (inputType === 'historyUndo' && value === text)
      box.setSelectionRange(caret, caret);
    this.next = this.typed.ended() ?? this.next;
    if (!this.next) return;
    // Inside this event WebKit would make one step of it and of all that was typed before, and an
    // undo would take the whole text out.
    setTimeout(() => {
      // Whoever went elsewhere meanwhile keeps the keyboard there.
      if (document.activeElement === box) this.draw(box, this.next);
    });
  }

  /** The text is about to leave, which ends its last word too. */
  leaves(box: HTMLTextAreaElement): void {
    this.draw(box, this.next);
    this.draw(box, this.typed.leaving());
  }
}

/** WebKitGTK leaves Ctrl+Z, and Ctrl+Shift+Z, for the app to do. macOS has them in its menu. */
function undoes({ nativeEvent: event }: KeyboardEvent): boolean {
  const { key, ctrlKey, shiftKey, altKey, metaKey } = event;
  if (mac || !ctrlKey || altKey || metaKey || key.toLowerCase() !== 'z')
    return false;
  event.preventDefault();
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- Nothing else reaches the undo of the system.
  document.execCommand(shiftKey ? 'redo' : 'undo');
  return true;
}

/** What every box that a message is written in does as the person chose in the settings. */
export function useTextBox(
  box: RefObject<HTMLTextAreaElement | null>,
  /** The text as it leaves, which the box can have only now. */
  onSend: (text: string) => void,
) {
  const { enterSends, spelling, smileys } = usePreferences().values;
  const [faces] = useState(() => new Smileys());
  const send = (): void => {
    if (smileys && box.current) faces.leaves(box.current);
    onSend(box.current?.value ?? '');
  };
  return {
    // The system only underlines. With a correction waiting, macOS would also keep the next click
    // to itself.
    props: { spellCheck: spelling, autoCorrect: 'off' },
    /** After the new text is kept. */
    changed({ target, nativeEvent }: ChangeEvent<HTMLTextAreaElement>): void {
      if (smileys) faces.heard(target, nativeEvent as InputEvent);
    },
    send,
    /** Whether the key was for this: the one that sends, or an undo. */
    takes(event: KeyboardEvent): boolean {
      if (undoes(event)) return true;
      if (!sends(event, enterSends)) return false;
      event.preventDefault();
      // Holding the key is one press.
      if (!event.repeat) send();
      return true;
    },
  };
}
