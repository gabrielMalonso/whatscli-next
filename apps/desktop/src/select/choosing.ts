import { kindOf } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';

/**
 * One that the runtime can name, and not a notice, which has no box. What each action takes is for
 * its button to say.
 */
export const selectable = (message: Message): boolean =>
  message.id !== null &&
  !message.stubType &&
  !['hidden', 'system'].includes(kindOf(message));

/** What a click on one, or a key that goes to it, asks for. */
export type Chosen = {
  key: string;
  /** With Shift: also what is between it and the one before, as in any list. */
  through: boolean;
};

/**
 * What is chosen after that. The ones between take what the last one becomes, so the same click
 * can also let go of many. `before` is the last one that was clicked, if it is still there.
 */
export function chooseIn(
  chosen: ReadonlySet<string>,
  messages: readonly Message[],
  { key, through }: Chosen,
  before: string | null,
): ReadonlySet<string> {
  const now = new Set(chosen);
  const to = messages.findIndex((one) => one.key === key);
  const from = through ? messages.findIndex((one) => one.key === before) : -1;
  const between =
    from < 0
      ? [key]
      : messages
          .slice(Math.min(from, to), Math.max(from, to) + 1)
          .filter(selectable)
          .map((one) => one.key);
  const takes = !chosen.has(key);
  for (const one of between)
    if (takes) now.add(one);
    else now.delete(one);
  return now;
}

/**
 * Takes the keyboard to the box above or below, from the bar as if it were on the last one chosen
 * that is drawn. Returns the boxes that it left and went to, or null with nowhere to go.
 */
export function walk(
  boxes: readonly HTMLInputElement[],
  up: boolean,
): { from: HTMLInputElement | undefined; to: HTMLInputElement } | null {
  const from =
    boxes.find((box) => box === document.activeElement) ??
    boxes.findLast((box) => box.checked);
  // With none chosen, the last one.
  const to = from ? boxes[boxes.indexOf(from) + (up ? -1 : 1)] : boxes.at(-1);
  if (!to) return null;
  // After a click WebKit would not outline it, and nothing else says where the keyboard is.
  const seen = { preventScroll: true, focusVisible: true };
  to.focus(seen);
  to.closest('.entry')!.scrollIntoView({ block: 'nearest' });
  return { from, to };
}
